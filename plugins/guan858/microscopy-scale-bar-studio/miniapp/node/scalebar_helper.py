# -*- coding: utf-8 -*-
"""
scalebar_helper.py - microscopy image scale-bar tool for the "Scale Bar Studio" Mini App.

Commands (all results are JSON on stdout):

  env
      Reports the interpreter and the imaging libraries that are available.

  scan --params PATH
      Lists the images in a folder and reads each file's calibration metadata.

  preview --params PATH
      Renders one image with a scale bar and writes a small JPEG.

  export --params PATH
      Renders a white, text-free scale bar onto every planned image, writes the
      processed copies into the export folder, and assembles the PPTX.

Every command except `env` reads its arguments from a JSON file, so no
user-controlled path ever reaches a command line. The helper never writes
outside the folders named in that file.
"""

import argparse
import io
import json
import os
import re
import sys
import traceback

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:  # pragma: no cover - older interpreters
    pass

IMAGE_EXTS = {".tif", ".tiff", ".png", ".jpg", ".jpeg", ".bmp"}
UM_UNITS = {"\u00b5m": 1.0, "um": 1.0, "micron": 1.0, "microns": 1.0, "\u5fae\u7c73": 1.0,
            "mm": 1000.0, "nm": 0.001, "m": 1000000.0, "cm": 10000.0, "in": 25400.0}


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.flush()


def fail(message, detail=None):
    emit({"ok": False, "error": message, "detail": detail or ""})
    sys.exit(1)


def natural_key(name):
    """Sort key that orders 图像_2 before 图像_10."""
    parts = re.split(r"(\d+)", name)
    return [int(p) if p.isdigit() else p.lower() for p in parts]


def local_name(tag):
    return tag.rsplit("}", 1)[-1]


def to_um(value, unit):
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    factor = UM_UNITS.get(str(unit or "\u00b5m").strip().lower(), 1.0)
    return number * factor


def parse_ome_xml(text):
    """Pull calibration out of an OME-XML block (Olympus XV writes it into tag 270)."""
    result = {"umPerPx": None, "magnification": None, "na": None, "workingDistanceUm": None,
              "detector": None, "detectorZoom": None, "capturedAt": None, "microscope": None}
    if not text:
        return result
    start = text.find("<OME")
    if start < 0:
        start = text.find("<ome")
    if start < 0:
        return result
    try:
        import xml.etree.ElementTree as ET

        root = ET.fromstring(text[start:])
    except Exception:
        return result

    pixels = None
    objective = None
    detector = None
    microscope = None
    acquisition = None
    for element in root.iter():
        name = local_name(element.tag)
        if name == "Pixels" and pixels is None:
            pixels = element
        elif name == "Objective" and objective is None:
            objective = element
        elif name == "Detector" and detector is None:
            detector = element
        elif name == "Microscope" and microscope is None:
            microscope = element
        elif name == "AcquisitionDate" and acquisition is None:
            acquisition = element

    if pixels is not None:
        x = to_um(pixels.get("PhysicalSizeX"), pixels.get("PhysicalSizeXUnit"))
        y = to_um(pixels.get("PhysicalSizeY"), pixels.get("PhysicalSizeYUnit"))
        if x or y:
            result["umPerPx"] = x or y
        result["sizeX"] = pixels.get("SizeX")
        result["sizeY"] = pixels.get("SizeY")
    if objective is not None:
        mag = objective.get("NominalMagnification") or objective.get("CalibratedMagnification")
        try:
            result["magnification"] = float(mag) if mag else None
        except (TypeError, ValueError):
            result["magnification"] = None
        try:
            result["na"] = float(objective.get("LensNA")) if objective.get("LensNA") else None
        except (TypeError, ValueError):
            result["na"] = None
        result["workingDistanceUm"] = to_um(objective.get("WorkingDistance"),
                                           objective.get("WorkingDistanceUnit"))
    if detector is not None:
        result["detector"] = detector.get("Model")
        try:
            result["detectorZoom"] = float(detector.get("Zoom")) if detector.get("Zoom") else None
        except (TypeError, ValueError):
            result["detectorZoom"] = None
    if microscope is not None:
        result["microscope"] = microscope.get("Manufacturer", "") + " " + (microscope.get("Model") or "")
    if acquisition is not None and acquisition.text:
        result["capturedAt"] = acquisition.text.strip()
    return result


def read_tiff_metadata(path):
    info = {}
    try:
        import tifffile

        with tifffile.TiffFile(path) as handle:
            page = handle.pages[0]
            tags = page.tags
            width = tags[256].value if 256 in tags else getattr(page, "imagewidth", None)
            height = tags[257].value if 257 in tags else getattr(page, "imagedepth", None)
            if not height:
                height = getattr(page, "imagelength", None)
            info["width"] = int(width) if width else None
            info["height"] = int(height) if height else None
            description = ""
            if 270 in tags:
                raw = tags[270].value
                if isinstance(raw, bytes):
                    description = raw.decode("utf-8", "replace")
                elif isinstance(raw, str):
                    description = raw
            info["ome"] = parse_ome_xml(description)
            if 33560 in tags:
                try:
                    sis = tags[33560].value
                except Exception:
                    sis = None
                if isinstance(sis, dict):
                    info["sis"] = {
                        "umPerPx": (float(sis.get("pixelsizex")) * 1e6)
                        if sis.get("pixelsizex") else None,
                        "magnification": sis.get("magnification"),
                        "capturedAt": str(sis.get("datetime")) if sis.get("datetime") else None,
                    }
            if 306 in tags:
                info["dateTime"] = str(tags[306].value)
            if 271 in tags:
                info["make"] = str(tags[271].value)
            if 272 in tags:
                info["model"] = str(tags[272].value)
    except Exception as error:  # fall back to Pillow below
        info["tiffError"] = str(error)
    return info


def read_raster_metadata(path):
    info = {}
    try:
        from PIL import Image

        with Image.open(path) as image:
            info["width"], info["height"] = image.size
            try:
                exif = image.getexif() or {}
            except Exception:
                exif = {}
            values = {}
            if exif:
                from PIL.ExifTags import TAGS

                for key, value in exif.items():
                    values[TAGS.get(key, str(key))] = value
            info["exif"] = {k: str(v) for k, v in values.items()
                            if k in ("XResolution", "YResolution", "ResolutionUnit",
                                     "Make", "Model", "DateTime", "Software")}
            unit = str(values.get("ResolutionUnit", "")).strip()
            per_inch = values.get("XResolution")
            if per_inch:
                try:
                    dpi = float(per_inch)
                    if unit in ("3", "cm"):
                        info["pixelsPerCm"] = dpi
                    elif unit in ("2", "inch", "2"):
                        info["pixelsPerInch"] = dpi
                except (TypeError, ValueError):
                    pass
    except Exception as error:
        info["rasterError"] = str(error)
    return info


def read_image_metadata(path):
    ext = os.path.splitext(path)[1].lower()
    info = {
        "name": os.path.basename(path),
        "path": path,
        "ext": ext,
        "bytes": os.path.getsize(path),
        "hasMetadata": False,
        "umPerPx": None,
        "magnification": None,
        "na": None,
        "workingDistanceUm": None,
        "detector": None,
        "detectorZoom": None,
        "effectiveMagnification": None,
        "capturedAt": None,
        "source": "",
        "notes": [],
    }
    if ext in (".tif", ".tiff"):
        raw = read_tiff_metadata(path)
    else:
        raw = {}
    raster = read_raster_metadata(path)
    info["width"] = raw.get("width") or raster.get("width")
    info["height"] = raw.get("height") or raster.get("height")
    if raw.get("make"):
        info["camera"] = (raw["make"] + " " + (raw.get("model") or "")).strip()

    ome = raw.get("ome") or {}
    sis = raw.get("sis") or {}
    sources = []
    if ome.get("umPerPx"):
        info["umPerPx"] = ome["umPerPx"]
        sources.append("OME PhysicalSize")
    if sis.get("umPerPx"):
        if info["umPerPx"] is None:
            info["umPerPx"] = sis["umPerPx"]
            sources.append("Olympus SIS pixelsize")
        elif abs(info["umPerPx"] - sis["umPerPx"]) > 1e-6 * max(1.0, info["umPerPx"]):
            info["notes"].append("OME 与 Olympus SIS 的像素尺寸不一致，已采用 OME")
    if ome.get("magnification") is not None:
        info["magnification"] = ome["magnification"]
        sources.append("OME NominalMagnification")
    elif sis.get("magnification") is not None:
        info["magnification"] = sis["magnification"]
        sources.append("Olympus SIS magnification")
    if ome.get("na") is not None:
        info["na"] = ome["na"]
    if ome.get("workingDistanceUm") is not None:
        info["workingDistanceUm"] = ome["workingDistanceUm"]
    if ome.get("detector"):
        info["detector"] = ome["detector"]
    if ome.get("detectorZoom") is not None:
        info["detectorZoom"] = ome["detectorZoom"]
    if info["magnification"] and info["detectorZoom"]:
        info["effectiveMagnification"] = round(info["magnification"] * info["detectorZoom"], 4)
    captured = ome.get("capturedAt") or raw.get("dateTime") or sis.get("capturedAt")
    if captured:
        info["capturedAt"] = str(captured)

    info["source"] = " + ".join(sources)
    info["hasMetadata"] = info["umPerPx"] is not None
    if not info["hasMetadata"]:
        info["notes"].append("未找到像素尺寸（µm/px）")
    if raster.get("exif"):
        info["exif"] = raster["exif"]
    return info


def cmd_env():
    info = {"python": sys.version.split()[0], "pillow": None, "numpy": None,
            "tifffile": None, "pythonPptx": None, "platform": sys.platform}
    try:
        import PIL

        info["pillow"] = PIL.__version__
    except Exception as error:
        info["pillowError"] = str(error)
    try:
        import numpy

        info["numpy"] = numpy.__version__
    except Exception as error:
        info["numpyError"] = str(error)
    try:
        import tifffile

        info["tifffile"] = tifffile.__version__
    except Exception as error:
        info["tifffileError"] = str(error)
    try:
        import pptx

        info["pythonPptx"] = pptx.__version__
    except Exception as error:
        info["pythonPptxError"] = str(error)
    info["ok"] = bool(info["pillow"]) and bool(info["tifffile"])
    return info


def collect_images(folder, recursive, exclude):
    excluded = {os.path.normcase(os.path.abspath(p)) for p in (exclude or [])}
    found = []

    def walk(directory):
        try:
            entries = sorted(os.scandir(directory), key=lambda e: natural_key(e.name))
        except OSError:
            return
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                if recursive:
                    walk(entry.path)
            elif entry.is_file(follow_symlinks=False):
                if os.path.normcase(os.path.abspath(entry.path)) in excluded:
                    continue
                if os.path.splitext(entry.name)[1].lower() in IMAGE_EXTS:
                    found.append(entry.path)

    walk(folder)
    return found


def cmd_scan(params):
    folder = os.path.abspath(params["folder"])
    if not os.path.isdir(folder):
        fail("文件夹不存在：%s" % folder)
    paths = collect_images(folder, bool(params.get("recursive")), params.get("exclude") or [])
    images = []
    for path in paths:
        try:
            images.append(read_image_metadata(path))
        except Exception as error:
            images.append({"name": os.path.basename(path), "path": path, "error": str(error),
                           "hasMetadata": False, "umPerPx": None})
    return {"ok": True, "folder": folder, "images": images, "count": len(images)}


def array_to_pil(array):
    import numpy as np
    from PIL import Image

    if array.ndim == 3 and array.shape[0] in (3, 4) and array.shape[-1] not in (3, 4):
        array = np.transpose(array, (1, 2, 0))
    if array.dtype != np.uint8:
        top = float(array.max()) if array.size else 0.0
        if top <= 0:
            array = np.zeros(array.shape, dtype=np.uint8)
        else:
            array = (array.astype("float32") / top * 255.0).astype("uint8")
    if array.ndim == 2:
        return Image.fromarray(array, mode="L").convert("RGB")
    if array.shape[-1] == 4:
        return Image.fromarray(array, mode="RGBA").convert("RGB")
    return Image.fromarray(array[:, :, :3], mode="RGB")


def load_rgb(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".tif", ".tiff"):
        try:
            import tifffile

            return array_to_pil(tifffile.imread(path))
        except Exception:
            pass
    from PIL import Image

    with Image.open(path) as image:
        return image.convert("RGB")


def sample_background(image):
    """Median colour of the top and left edges - used as the slide background."""
    import numpy as np

    width, height = image.size
    band_y = max(1, int(height * 0.03))
    band_x = max(1, int(width * 0.03))
    top = np.asarray(image.crop((0, 0, width, band_y)).convert("RGB")).reshape(-1, 3)
    left = np.asarray(image.crop((0, 0, band_x, height)).convert("RGB")).reshape(-1, 3)
    pixels = np.concatenate([top, left], axis=0)
    median = np.median(pixels, axis=0)
    return [int(v) for v in median]


def bar_geometry(width, height, bar_px, thickness_ratio, margin_ratio, corner, outline_ratio):
    thickness = max(2, int(round(width * thickness_ratio)))
    margin = max(4, int(round(width * margin_ratio)))
    outline = max(1, int(round(width * outline_ratio))) if outline_ratio else 0
    bar_px = int(bar_px)
    if bar_px <= 0:
        return None
    max_len = int(width * 0.92)
    if bar_px > max_len:
        bar_px = max_len
    if corner in ("tl", "bl"):
        x0, x1 = margin, margin + bar_px
    else:
        x0, x1 = width - margin - bar_px, width - margin
    if corner in ("tl", "tr"):
        y0, y1 = margin, margin + thickness
    else:
        y0, y1 = height - margin - thickness, height - margin
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "thickness": thickness,
            "margin": margin, "outline": outline, "length": x1 - x0}


def draw_bar(image, geometry, outline=True):
    from PIL import ImageDraw

    draw = ImageDraw.Draw(image)
    x0, y0, x1, y1 = geometry["x0"], geometry["y0"], geometry["x1"], geometry["y1"]
    if outline and geometry["outline"]:
        pad = geometry["outline"]
        draw.rectangle((x0 - pad, y0 - pad, x1 + pad, y1 + pad), fill=(0, 0, 0))
    draw.rectangle((x0, y0, x1, y1), fill=(255, 255, 255))
    return image


def fit_contain(width, height, box_width, box_height):
    if width <= 0 or height <= 0:
        return box_width, box_height
    scale = min(box_width / float(width), box_height / float(height))
    return max(1, int(round(width * scale))), max(1, int(round(height * scale)))


def apply_font(run, size, bold=False, color=(255, 255, 255), latin="Arial", ea="\u7b49\u7ebf"):
    from lxml import etree
    from pptx.dml.color import RGBColor
    from pptx.oxml.ns import qn
    from pptx.util import Pt

    font = run.font
    font.size = Pt(size)
    font.bold = bold
    font.color.rgb = RGBColor(*color)
    font.name = latin
    rpr = run._r.get_or_add_rPr()
    latin_el = rpr.find(qn("a:latin"))
    ea_el = rpr.find(qn("a:ea"))
    if ea_el is None:
        ea_el = etree.Element(qn("a:ea"))
        if latin_el is not None:
            latin_el.addnext(ea_el)
        else:
            rpr.append(ea_el)
    ea_el.set("typeface", ea)


def luminance(rgb):
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255.0


def build_pptx(plan, results, export_dir, pptx_path):
    from pptx import Presentation
    from pptx.enum.text import PP_ALIGN
    from pptx.util import Emu, Inches, Pt

    prs = Presentation()
    prs.slide_width = Inches(plan.get("slideWidthIn", 13.333))
    prs.slide_height = Inches(plan.get("slideHeightIn", 7.5))
    blank = prs.slide_layouts[6]
    width_in = prs.slide_width / 914400.0
    height_in = prs.slide_height / 914400.0
    page_number = plan.get("pageNumber", True)

    def add_text(slide, text, left, top, width, height, size, bold, align, color):
        box = slide.shapes.add_textbox(Inches(left), Inches(top), Inches(width), Inches(height))
        frame = box.text_frame
        frame.word_wrap = True
        paragraph = frame.paragraphs[0]
        paragraph.alignment = align
        run = paragraph.add_run()
        run.text = text
        apply_font(run, size, bold, color)
        return box

    def add_page_number(slide, number):
        if not page_number:
            return
        add_text(slide, str(number), width_in - 1.0, height_in - 0.52, 0.7, 0.3, 12, False,
                 PP_ALIGN.RIGHT, (200, 200, 200))

    slides = []
    if plan.get("titlePage", True):
        slide = prs.slides.add_slide(blank)
        background = (24, 26, 32)
        title_color = (255, 255, 255)
        add_text(slide, plan.get("deckTitle") or os.path.basename(plan.get("folder", "")),
                 0.8, 2.2, width_in - 1.6, 0.9, 36, True, PP_ALIGN.CENTER, title_color)
        lines = plan.get("titleLines") or []
        add_text(slide, "\n".join(lines), 1.6, 3.25, width_in - 3.2, 2.4, 16, False,
                 PP_ALIGN.CENTER, (205, 205, 210))
        add_page_number(slide, 1)
        slides.append(slide)

    title_band = 1.05
    bottom_pad = 0.42
    side_pad = 0.42
    page = len(slides) + 1
    for item in results:
        if not item.get("included") or not item.get("outPath"):
            continue
        slide = prs.slides.add_slide(blank)
        background = item.get("background") or [24, 26, 32]
        slide.background.fill.solid()
        from pptx.dml.color import RGBColor

        slide.background.fill.fore_color.rgb = RGBColor(*background)
        text_color = (255, 255, 255) if luminance(background) < 0.62 else (17, 17, 17)
        add_text(slide, item["name"], side_pad, 0.26, width_in - side_pad * 2, 0.62, 28, True,
                 PP_ALIGN.CENTER, text_color)
        box_w = width_in - side_pad * 2
        box_h = height_in - title_band - bottom_pad
        pic_w, pic_h = fit_contain(item["width"], item["height"], box_w, box_h)
        left = (width_in - pic_w) / 2.0
        top = title_band + (box_h - pic_h) / 2.0
        slide.shapes.add_picture(item["pptxImagePath"], Inches(left), Inches(top),
                                 Inches(pic_w), Inches(pic_h))
        add_page_number(slide, page)
        page += 1
        slides.append(slide)

    save_atomic(lambda temp: prs.save(temp), pptx_path)
    return len(slides)


def save_atomic(save_callable, path):
    """Write through a temporary file in the same directory, then rename."""
    directory = os.path.dirname(os.path.abspath(path))
    temp = os.path.join(directory, "." + os.path.basename(path) + ".part")
    try:
        save_callable(temp)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            try:
                os.remove(temp)
            except OSError:
                pass


def cmd_preview(params):
    image = load_rgb(params["path"])
    width, height = image.size
    background = sample_background(image)
    geometry = bar_geometry(width, height, int(params.get("barPx") or 0),
                            float(params.get("thicknessRatio", 0.0035)),
                            float(params.get("marginRatio", 0.03)),
                            params.get("corner", "br"),
                            float(params.get("outlineRatio", 0.0008)))
    if geometry is not None:
        draw_bar(image, geometry, outline=bool(params.get("outline", True)))
    max_width = int(params.get("maxWidth") or 0)
    if max_width and image.size[0] > max_width:
        ratio = max_width / float(image.size[0])
        image = image.resize((max_width, max(1, int(round(image.size[1] * ratio)))), 1)
    out_path = params["out"]
    save_atomic(lambda temp: image.convert("RGB").save(temp, "JPEG", quality=88), out_path)
    return {"ok": True, "outPath": out_path, "bytes": os.path.getsize(out_path),
            "width": image.size[0], "height": image.size[1], "background": background}


def cmd_export(plan):
    export_dir = os.path.abspath(plan["exportDir"])
    os.makedirs(export_dir, exist_ok=True)
    bar = plan.get("bar", {})
    output = plan.get("output", {})
    pptx_plan = plan.get("pptx", {})
    image_format = (output.get("format") or "png").lower()
    quality = int(output.get("quality", 92))
    results = []

    for item in plan.get("images", []):
        record = {"name": item["name"], "path": item.get("path"), "included": False,
                  "outPath": None, "pptxImagePath": None, "reason": ""}
        if not item.get("include"):
            record["reason"] = item.get("reason") or "\u672a\u9009\u4e2d"
            results.append(record)
            continue
        try:
            source = item["path"]
            image = load_rgb(source)
            width, height = image.size
            background = sample_background(image)
            bar_px = int(item.get("barPx") or 0)
            geometry = bar_geometry(width, height, bar_px,
                                    float(bar.get("thicknessRatio", 0.0035)),
                                    float(bar.get("marginRatio", 0.03)),
                                    bar.get("corner", "br"),
                                    float(bar.get("outlineRatio", 0.0008)))
            if geometry is None:
                record["reason"] = "\u6807\u5c3a\u957f\u5ea6\u65e0\u6548"
                results.append(record)
                continue
            draw_bar(image, geometry, outline=bar.get("outline", True))
            stem = os.path.splitext(item["name"])[0]
            suffix = ".jpg" if image_format == "jpg" else ".png"
            out_path = os.path.join(export_dir, stem + suffix)
            if image_format == "jpg":
                save_atomic(
                    lambda temp: image.convert("RGB").save(temp, "JPEG", quality=quality,
                                                           subsampling=0),
                    out_path,
                )
            else:
                save_atomic(lambda temp: image.save(temp, "PNG", compress_level=6), out_path)
            record.update({
                "included": True,
                "outPath": out_path,
                "width": width,
                "height": height,
                "barPx": geometry["length"],
                "barUm": round(geometry["length"] * float(item.get("umPerPx") or 0), 4),
                "thicknessPx": geometry["thickness"],
                "marginPx": geometry["margin"],
                "background": background,
                "bytes": os.path.getsize(out_path),
            })
            if pptx_plan.get("enabled", True):
                if (pptx_plan.get("imageFormat") or "jpeg").lower() == "jpeg":
                    jpeg_dir = os.path.join(export_dir, "pptx_jpeg")
                    os.makedirs(jpeg_dir, exist_ok=True)
                    jpeg_path = os.path.join(jpeg_dir, stem + ".jpg")
                    save_atomic(
                        lambda temp: image.convert("RGB").save(temp, "JPEG", quality=quality,
                                                               subsampling=0),
                        jpeg_path,
                    )
                    record["pptxImagePath"] = jpeg_path
                else:
                    record["pptxImagePath"] = out_path
        except Exception as error:
            record["reason"] = "\u5904\u7406\u5931\u8d25\uff1a%s" % error
        results.append(record)

    summary = {"ok": True, "exportDir": export_dir, "results": results, "pptxPath": None,
               "pptxError": "", "slideCount": 0}

    if pptx_plan.get("enabled", True):
        try:
            pptx_name = pptx_plan.get("fileName") or "\u5fae\u89c6\u56fe\u50cf\u96c6.pptx"
            pptx_path = os.path.join(export_dir, pptx_name)
            summary["slideCount"] = build_pptx(plan, results, export_dir, pptx_path)
            summary["pptxPath"] = pptx_path
        except Exception as error:
            summary["pptxError"] = "%s" % error
    return summary


def load_params(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def main():
    parser = argparse.ArgumentParser(description="Scale bar helper")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("env")

    scan = sub.add_parser("scan")
    scan.add_argument("--params", required=True)

    export = sub.add_parser("export")
    export.add_argument("--params", required=True)

    preview = sub.add_parser("preview")
    preview.add_argument("--params", required=True)

    args = parser.parse_args()
    try:
        if args.command == "env":
            emit(cmd_env())
        elif args.command == "scan":
            emit(cmd_scan(load_params(args.params)))
        elif args.command == "export":
            emit(cmd_export(load_params(args.params)))
        elif args.command == "preview":
            emit(cmd_preview(load_params(args.params)))
        else:
            fail("unknown command")
    except SystemExit:
        raise
    except Exception as error:
        emit({"ok": False, "error": "%s" % error, "detail": traceback.format_exc(limit=4)})
        sys.exit(1)


if __name__ == "__main__":
    main()
