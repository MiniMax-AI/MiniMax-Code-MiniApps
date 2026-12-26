# -*- coding: utf-8 -*-
"""抖音无水印取件服务 —— Mini App Node 后端调用的本地 CLI。

用法:
    python douyin_service.py parse <url> --session-dir <dir>
    python douyin_service.py download <token> <qualityId> --session-dir <dir> --out <dir>
    python douyin_service.py download-images <token> --session-dir <dir> --out <dir>
    python douyin_service.py download-all <token> [qualityId] --session-dir <dir> --out <dir>

parse          输出一行 JSON: 作品元信息 + 类型 + 对应条目
download       逐行输出 NDJSON: {"type":"progress"|"done"|"error", ...}
download-images 图文作品: 全部原图 + 实况照片动态段
download-all   按作品类型自动分发 (video / images / mixed)

作品类型判定 (parse 会一并返回 kind):
    video   纯视频作品       video.bit_rate 里有可播放条目
    images  图文作品         images[] 有原图地址, video.bit_rate 为空
    mixed   视频 + 图片混合  两者都有
    unknown 判定不了         返回字段快照与建议, 不再报笼统的"找不到视频地址"

落盘规则:
    成品文件名带作品 ID, 不同作品即使标题相同也不会互相覆盖;
    传输先写 <成品名>.part 分片, 校验通过才转正;
    只续传同一作品同一档位的分片;
    已完成的成品保持原样, 不重下、不覆盖;
    每次取件另写一份 <标题>_<作品ID>_manifest.txt 清单 (同名不覆盖)。

可用环境变量:
    CURL       指定 curl 可执行文件; 设为空字符串则强制走 urllib 回退
    FFPROBE    指定 ffprobe 可执行文件; 设为空字符串则跳过媒体校验

外部依赖 (本机已具备, 换机器需自行安装):
    - Python 3.10+ 且已安装 playwright 与 chromium
    - curl (Windows 自带 curl.exe); 缺失时回退到 urllib
    - ffprobe (可选); 用于校验 MP4 是否完整
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36")
MOBILE_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) "
             "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1")
REFERER = "https://www.douyin.com/"

URL_RE = re.compile(r"https?://[^\s\u4e00-\u9fff]+")
AWEME_RE = re.compile(r"/(?:video|note|slides)/(\d{15,25})")
MODAL_RE = re.compile(r"[?&]modal_id=(\d{15,25})")
ALLOWED = ("douyin.com", "iesdouyin.com")

CHUNK = 256 * 1024

KIND_VIDEO = "video"
KIND_IMAGES = "images"
KIND_MIXED = "mixed"
KIND_UNKNOWN = "unknown"

KIND_LABEL = {
    KIND_VIDEO: "视频作品",
    KIND_IMAGES: "图文作品（图片集 / 实况照片）",
    KIND_MIXED: "视频 + 图片混合作品",
    KIND_UNKNOWN: "无法识别的作品类型",
}

# 抖音图片模板: aweme-images 是无水印原图, water-v2 是烧了"抖音号"水印的版本
IMAGE_TEMPLATE = "tplv-dy-aweme-images"
WATERMARK_TEMPLATE = "tplv-dy-water"

DETAIL_ATTEMPTS = 4
IMAGE_ATTEMPTS = 4


def fail(message, code=1, extra=None):
    payload = {"ok": False, "error": message}
    if extra:
        payload.update(extra)
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def find_curl():
    """CURL 环境变量: 指定 curl 路径; 设为空字符串则强制走 urllib 回退"""
    override = os.environ.get("CURL")
    if override is not None:
        return override or None
    return shutil.which("curl.exe") or shutil.which("curl")


def find_ffprobe():
    """FFPROBE 环境变量: 指定 ffprobe 路径; 设为空字符串则跳过 MP4 校验"""
    override = os.environ.get("FFPROBE")
    if override is not None:
        return override or None
    return shutil.which("ffprobe.exe") or shutil.which("ffprobe")


def pick_url(text):
    """从整段分享文案里取第一个受支持的抖音链接"""
    for raw in URL_RE.findall(text or ""):
        clean = raw.rstrip(".,;!?)]}'\"")
        low = clean.lower()
        if any(host in low for host in ALLOWED):
            return clean
    return None


def resolve_short(url):
    if "v.douyin.com" not in url:
        return url
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            return resp.geturl()
    except Exception:
        return url


def extract_id(url):
    m = AWEME_RE.search(url) or MODAL_RE.search(url)
    return m.group(1) if m else None


def fetch_detail(aweme_id):
    """用无头 Chromium 打开作品页，拦截网页端带签名的 aweme/detail 响应"""
    from playwright.sync_api import sync_playwright

    cap = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled",
                  "--no-sandbox", "--disable-gpu"],
        )
        ctx = browser.new_context(
            user_agent=UA, viewport={"width": 1920, "height": 1080},
            locale="zh-CN")
        ctx.add_init_script(
            "Object.defineProperty(navigator,'webdriver',{get:()=>undefined});")
        page = ctx.new_page()

        def on_response(resp):
            try:
                if ("aweme/detail" in resp.url or "aweme/post" in resp.url) \
                        and resp.status == 200:
                    data = json.loads(resp.text())
                    if data.get("aweme_detail"):
                        cap["d"] = data["aweme_detail"]
            except Exception:
                pass

        page.on("response", on_response)
        page.goto(f"https://www.douyin.com/video/{aweme_id}",
                  wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(6000)

        if not cap.get("d"):
            try:
                embedded = page.evaluate(
                    "() => { const d = window.__UNIVERSAL_DATA_FOR_REHYDRATION__;"
                    " return d ? JSON.stringify(d) : null; }")
                if embedded:
                    scope = (json.loads(embedded).get("__DEFAULT_SCOPE__") or {})
                    for key in ("aweme_detail", "awemeInfo"):
                        node = scope.get(key)
                        if isinstance(node, dict) and node:
                            cap["d"] = node
                            break
                        if isinstance(node, list) and node:
                            cap["d"] = node[0]
                            break
            except Exception:
                pass
        browser.close()
    return cap.get("d")


# ------------------------------------------------------- 作品类型判定（核心）

def classify(info):
    """判定作品类型, 返回 (kind, snapshot)。

    判定依据只有两件事: video.bit_rate 里有没有可播放条目, images[] 里有没有
    原图地址。aweme_type / media_type / is_slides 只作为快照记录, 不直接参与
    判定 —— 字段口径会变, 而"有没有视频流 / 有没有图"不会。

    实测（2026-12-26, 作品 7718459858815118705）:
        图文作品  aweme_type=68  media_type=42  is_slides=true  is_multi_content=1
                  video.bit_rate 为空数组, video.play_addr 指向首图静态地址
                  （拿它当视频地址探测必然失败 —— 旧版那种笼统的
                   "找不到视频地址"提示的根因就是这个）
        实况照片  images[i].clip_type=4, images[i].video 内含真实视频流
        静态图片  images[i].clip_type=2
    """
    info = info or {}
    video = info.get("video") or {}
    bit_rate = video.get("bit_rate") or []
    streams = [r for r in bit_rate
               if ((r.get("play_addr") or {}).get("url_list") or [])]
    images = info.get("images") or []
    usable = [im for im in images if (im.get("url_list") or [])]

    has_video = bool(streams)
    has_images = bool(usable)
    if has_video and has_images:
        kind = KIND_MIXED
    elif has_video:
        kind = KIND_VIDEO
    elif has_images:
        kind = KIND_IMAGES
    else:
        kind = KIND_UNKNOWN

    clip_types = []
    live_count = 0
    for im in images:
        clip_types.append(im.get("clip_type"))
        if im.get("video"):
            live_count += 1

    reason = ""
    if kind == KIND_UNKNOWN:
        if images:
            reason = ("images[] 存在但没有任何可用的 url_list 原图地址, "
                      "video.bit_rate 也没有可播放条目")
        else:
            reason = ("video.bit_rate 为空且 images[] 为空, "
                      "接口没有给出可取件的内容")

    snapshot = {
        "aweme_id": info.get("aweme_id") or "",
        "aweme_type": info.get("aweme_type"),
        "media_type": info.get("media_type"),
        "is_slides": info.get("is_slides"),
        "is_multi_content": info.get("is_multi_content"),
        "duration": info.get("duration"),
        "video": {
            "has_bit_rate": bool(bit_rate),
            "bit_rate_count": len(bit_rate),
            "usable_streams": len(streams),
            "play_addr_uri": (video.get("play_addr") or {}).get("uri") or "",
            "play_addr_url_count": len((video.get("play_addr") or {}).get("url_list") or []),
            "width": video.get("width") or 0,
            "height": video.get("height") or 0,
        },
        "images": {
            "count": len(images),
            "usable_count": len(usable),
            "clip_types": clip_types,
            "live_count": live_count,
            "with_download_url_list": sum(
                1 for im in images if im.get("download_url_list")),
        },
        "kind": kind,
    }
    if reason:
        snapshot["reason"] = reason
    return kind, snapshot


def fetch_detail_best(aweme_id, attempts=DETAIL_ATTEMPTS):
    """取作品详情, 尽量拿到原始分辨率的图。

    实测: 图文作品的图片模板 tplv-dy-aweme-images:q75 由服务端下发,
    有时给原图 (3840x2160), 有时给降采样版 (2560x1440), 两者 url 都合法,
    但只有原图带 resolution_log_param 里记的 source 尺寸。
    所以这里重试几次, 直到每张图的实际尺寸都等于 source 尺寸。
    """
    info = None
    for i in range(attempts):
        info = fetch_detail(aweme_id)
        if not info:
            continue
        kind, _snap = classify(info)
        if kind == KIND_VIDEO:
            return info
        rows = collect_images(info)
        if not rows:
            return info
        if all(image_is_full_res(r) for r in rows):
            return info
    return info


def image_is_full_res(row):
    """页面下发的尺寸是否已达原图下限"""
    if not row.get("src_w") or not row.get("src_h"):
        return True
    return row["w"] >= row["src_w"] and row["h"] >= row["src_h"]


def image_original_url(im):
    """取图的无水印原图地址。

    images[].url_list 是无水印原图 (tplv-dy-aweme-images 模板), 同一张图还有
    download_url_list (tplv-dy-water-v2 模板) —— 那是烧了"抖音号"水印的版本,
    不能用。这里只读 url_list, 并显式挡掉任何水印模板。
    """
    urls = list(im.get("url_list") or [])
    cand = [u for u in urls if WATERMARK_TEMPLATE not in u]
    if not cand:
        return None
    for u in cand:
        base = u.split("?")[0].lower()
        if base.endswith(".jpeg") or base.endswith(".jpg"):
            return u
    return cand[0]


def collect_images(info):
    """按页面顺序收集图文作品的原图与实况动态段。"""
    rows = []
    for idx, im in enumerate(info.get("images") or [], 1):
        url = image_original_url(im)
        if not url:
            continue
        ext = "webp" if url.split("?")[0].lower().endswith(".webp") else "jpg"
        live = None
        v = im.get("video") or {}
        if v:
            fallback = ""
            fsize = 0
            for r in (v.get("bit_rate") or []):
                u2 = (r.get("play_addr") or {}).get("url_list") or []
                if u2:
                    fallback = u2[0].replace("playwm", "play")
                    fsize = (r.get("play_addr") or {}).get("data_size") or 0
                    break
            live = {
                "uri": (v.get("play_addr") or {}).get("uri") or "",
                "url": fallback,
                "size": fsize,
                "w": v.get("width") or 0,
                "h": v.get("height") or 0,
                "duration": round((v.get("duration") or 0) / 1000, 2),
            }
        rlp = im.get("resolution_log_param") or {}
        # 实况照片记 video_source_*, 静态图记 image_source_*
        src_w = (rlp.get("video_source_width") or rlp.get("image_source_width") or 0)
        src_h = (rlp.get("video_source_height") or rlp.get("image_source_height") or 0)
        rows.append({"index": idx, "w": im.get("width") or 0,
                     "h": im.get("height") or 0, "url": url, "ext": ext,
                     "size": 0, "live": live, "clip_type": im.get("clip_type"),
                     "src_w": src_w, "src_h": src_h})
    return rows


def build_qualities(info, with_ultra=True):
    """按真实分辨率排序的清晰度列表（仅在作品确实有视频流时才探测超清）"""
    rows = []
    video = info.get("video") or {}
    for rate in (video.get("bit_rate") or []):
        addr = rate.get("play_addr") or {}
        urls = addr.get("url_list") or []
        if not urls:
            continue
        url = urls[0]
        if "playwm" in url:
            url = url.replace("playwm", "play")
        rows.append({
            "tag": rate.get("gear_name") or "?",
            "br": rate.get("bit_rate") or 0,
            "size": addr.get("data_size") or 0,
            "url": url,
            "w": addr.get("width") or 0,
            "h": addr.get("height") or 0,
            "fps": rate.get("FPS") or 0,
        })
    rows.sort(key=lambda x: ((x.get("w") or 0) * (x.get("h") or 0), x.get("br") or 0),
                 reverse=True)

    uri = (video.get("play_addr") or {}).get("uri") or ""
    probed = probe_ultra(uri) if (with_ultra and uri and rows) else None
    if probed:
        rows.insert(0, {
            "tag": "UltraHD", "br": 10 ** 9, "size": probed[1], "url": probed[0],
            "w": video.get("width") or 0, "h": video.get("height") or 0,
            "fps": video.get("FPS") or 0,
        })
    for i, row in enumerate(rows):
        row["id"] = f"q{i}"
        wh = f"{row['w']}x{row['h']}" if row.get("w") else "未知"
        row["label"] = wh
        row["sizeText"] = (f"{row['size']/1024/1024:.1f}MB"
                           if row.get("size") else "-")
    return rows


def probe_ultra(uri):
    """探测 ratio=default 超高清流，返回 (url, bytes)"""
    if not uri:
        return None
    api = (f"https://aweme.snssdk.com/aweme/v1/play/"
           f"?video_id={uri}&ratio=default&line=0")
    req = urllib.request.Request(api, headers={
        "User-Agent": MOBILE_UA, "Referer": REFERER})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            size = int(resp.headers.get("Content-Length") or 0)
            final = resp.geturl()
        if size > 0:
            return final, size
    except Exception:
        pass
    return None


def parse_args(argv):
    """拆分位置参数与 --flag value 形式的标志"""
    flags = {}
    rest = []
    i = 0
    while i < len(argv):
        token = argv[i]
        if token.startswith("--"):
            key = token[2:]
            if i + 1 < len(argv) and not argv[i + 1].startswith("--"):
                flags[key] = argv[i + 1]
                i += 2
            else:
                flags[key] = True
                i += 1
        else:
            rest.append(token)
            i += 1
    return rest, flags


def cmd_parse(argv):
    rest, flags = parse_args(argv)
    if not rest:
        fail("缺少链接参数")
    raw = rest[0]
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    url = pick_url(raw)
    if not url:
        fail("没有识别到抖音链接")
    url = resolve_short(url)
    aweme_id = extract_id(url)
    if not aweme_id:
        fail("无法从链接中解析作品 ID")

    info = fetch_detail_best(aweme_id)
    if not info:
        fail("获取作品数据失败（链接失效或被风控）")

    video = info.get("video") or {}
    kind, snapshot = classify(info)
    if kind == KIND_UNKNOWN:
        fail("无法识别的作品类型：" + (snapshot.get("reason") or "接口未给出可取件内容"),
             code=3, extra={"kind": KIND_UNKNOWN, "snapshot": snapshot,
                            "kindLabel": KIND_LABEL[KIND_UNKNOWN]})

    qualities = build_qualities(info, with_ultra=True) if kind in (
        KIND_VIDEO, KIND_MIXED) else []
    images = collect_images(info) if kind in (KIND_IMAGES, KIND_MIXED) else []

    token = os.urandom(8).hex()
    os.makedirs(session_dir, exist_ok=True)
    payload = {
        "awemeId": aweme_id,
        "title": (info.get("desc") or "").strip(),
        "author": ((info.get("author") or {}).get("nickname") or "").strip(),
        "duration": round((video.get("duration") or 0) / 1000, 2),
        "width": video.get("width") or 0,
        "height": video.get("height") or 0,
        "qualities": qualities,
        "kind": kind,
        "kindLabel": KIND_LABEL[kind],
        "snapshot": snapshot,
        "images": images,
    }
    path = os.path.join(session_dir, f"{token}.json")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    os.replace(tmp, path)

    public = dict(payload)
    public["qualities"] = [
        {k: v for k, v in q.items() if k != "url"} for q in qualities]
    public["images"] = [
        {k: v for k, v in im.items() if k != "url"} for im in images]
    # 连实况视频的直链也不外泄 (与 qualities 同样处理)
    for item in public["images"]:
        if isinstance(item.get("live"), dict):
            item["live"] = {k: v for k, v in item["live"].items()
                             if k not in ("url", "uri")}
    if isinstance(public.get("snapshot"), dict):
        snap = dict(public["snapshot"])
        snap["video"] = dict(snap.get("video") or {})
        snap["video"]["play_addr_uri"] = ""
        public["snapshot"] = snap
    public["token"] = token
    public["ok"] = True
    emit(public)


def output_image_paths(out_dir, payload, index, ext):
    """图文作品图片成品名: 带作品 ID + 顺序号, 不会互相覆盖"""
    aweme_id = str(payload.get("awemeId") or "unknown")
    title = str(payload.get("title") or "").strip()
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", title or aweme_id)[:60].strip()
    if not safe:
        safe = aweme_id
    ext = str(ext or "jpg").lstrip(".")
    name = f"{safe}_{aweme_id}_img{int(index):02d}.{ext}"
    return os.path.join(out_dir, name), os.path.join(out_dir, name + ".part")


def verify_image(path, expect_w=0, expect_h=0, min_w=0, min_h=0):
    """校验图片: 存在、非空, 且 ffprobe 解出的尺寸达标。

    expect_* 是页面本次下发的尺寸; min_* 是原始分辨率下限
    (resolution_log_param 里 video_source_* / image_source_*),
    用来识别被降采样的版本。
    """
    if not os.path.exists(path):
        return False
    if os.path.getsize(path) <= 0:
        return False
    exe = find_ffprobe()
    if not exe:
        return True
    try:
        out = subprocess.run(
            [exe, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=60)
        dims = out.stdout.strip()
    except Exception:
        return False
    if not dims:
        return False
    try:
        w, h = (int(x) for x in dims.split(",")[:2])
    except Exception:
        return False
    if expect_w and expect_h and (w != expect_w or h != expect_h):
        return False
    if min_w and min_h and (w < min_w or h < min_h):
        return False
    return True


def manifest_target(out_dir, payload):
    """清单路径: 同名清单不覆盖, 依次退 _2 / _3"""
    aweme_id = str(payload.get("awemeId") or "unknown")
    title = str(payload.get("title") or "").strip()
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", title or aweme_id)[:60].strip()
    if not safe:
        safe = aweme_id
    base = f"{safe}_{aweme_id}"
    path = os.path.join(out_dir, f"{base}_manifest.txt")
    if not os.path.exists(path):
        return path
    n = 2
    while True:
        path = os.path.join(out_dir, f"{base}_manifest_{n}.txt")
        if not os.path.exists(path):
            return path
        n += 1


def write_manifest(out_dir, payload, entries):
    """写产物清单: 每条产物的类型、尺寸、时长、路径、大小"""
    path = manifest_target(out_dir, payload)
    lines = []
    lines.append(f"作品 ID : {payload.get('awemeId') or '-'}")
    lines.append(f"标题    : {payload.get('title') or '-'}")
    lines.append(f"作者    : {payload.get('author') or '-'}")
    lines.append(f"类型    : {payload.get('kindLabel') or payload.get('kind') or '-'}")
    lines.append(f"生成时间: {time.strftime('%Y-%m-%d %H:%M:%S')}")
    lines.append(f"条目数  : {len(entries)}")
    lines.append("")
    for i, e in enumerate(entries, 1):
        size = e.get("size") or 0
        size_txt = f"{size/1024:.0f}KB" if size < 1024 * 1024 \
            else f"{size/1024/1024:.1f}MB"
        dims = e.get("dims") or "-"
        dur = e.get("duration") or 0
        dur_txt = f"{dur:.2f}s" if dur else "-"
        lines.append(f"[{i}] {e.get('type')}  {dims}  {dur_txt}  "
                     f"{size_txt}  {os.path.basename(e.get('path') or '')}")
        lines.append(f"     路径: {e.get('path')}")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    return path


def cmd_download_images(argv):
    """下载图文作品的全部原图 (按页面顺序), 实况照片附带动态视频"""
    rest, flags = parse_args(argv)
    if not rest:
        fail("缺少解析结果 token")
    token = rest[0]
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    out_dir = flags.get("out") or os.getcwd()
    path = os.path.join(session_dir, f"{token}.json")
    if not os.path.exists(path):
        fail("解析结果已过期，请重新解析")
    with open(path, encoding="utf-8") as fh:
        payload = json.load(fh)
    images = payload.get("images") or []
    if not images:
        kind = payload.get("kind") or KIND_VIDEO
        fail(f"该作品没有可下载的图片（作品类型: {kind}）", code=3,
             extra={"kind": kind, "snapshot": payload.get("snapshot")})

    os.makedirs(out_dir, exist_ok=True)
    saved = []
    entries = []
    total = len(images)
    for pos, item in enumerate(images, 1):
        index = int(item.get("index") or pos)
        ext = item.get("ext") or "jpg"
        out_path, part_path = output_image_paths(out_dir, payload, index, ext)
        url = item.get("url")
        if not url:
            continue

        if os.path.exists(out_path) and verify_image(
                out_path, item.get("w"), item.get("h"),
                item.get("src_w"), item.get("src_h")):
            # 已完成的成品保持原样: 不重下、不覆盖
            emit({"type": "progress", "unit": "items", "got": pos,
                  "total": total, "path": out_path, "reused": True})
            saved.append(out_path)
            entries.append({"type": "原图", "path": out_path,
                            "size": os.path.getsize(out_path),
                            "dims": f"{item.get('w')}x{item.get('h')}",
                            "duration": 0})
            ok_live = download_live_clip(item, out_dir, out_path, saved, entries)
            if not ok_live:
                emit({"type": "error",
                      "message": f"图片 {index} 已存在, 但实况动态段校验未通过"})
                return
            continue

        curl = find_curl()
        ok = False
        if curl:
            ok, _err = download_with_curl(curl, url, part_path, 0, report=False)
        else:
            ok = download_with_urllib(url, part_path, 0, report=False)
        if not ok:
            emit({"type": "error", "message": f"图片 {index} 下载中断，可重试续传"})
            return
        if not verify_image(part_path, item.get("w"), item.get("h"),
                            item.get("src_w"), item.get("src_h")):
            emit({"type": "error",
                  "message": f"图片 {index} 校验未通过（可能是缩略图或截断文件）"})
            return
        os.replace(part_path, out_path)
        saved.append(out_path)
        entries.append({"type": "原图", "path": out_path,
                        "size": os.path.getsize(out_path),
                        "dims": f"{item.get('w')}x{item.get('h')}",
                        "duration": 0})
        emit({"type": "progress", "unit": "items", "got": pos,
              "total": total, "path": out_path})

        ok_live = download_live_clip(item, out_dir, out_path, saved, entries)
        if not ok_live:
            emit({"type": "error",
                  "message": f"图片 {index} 的实况动态段校验未通过"})
            return

    manifest = write_manifest(out_dir, payload, entries)
    emit({"type": "done", "paths": saved, "count": len(saved),
          "total": total, "label": f"{len(saved)} 个文件",
          "manifest": manifest})


def download_live_clip(item, out_dir, out_path, saved, entries):
    """实况照片的动态段: 下载 + 校验, 返回是否成功"""
    live = item.get("live")
    if not live:
        return True
    url_live = live.get("url") or ""
    if live.get("uri"):
        probed = probe_ultra(live["uri"])
        if probed:
            url_live = probed[0]
    if not url_live:
        emit({"type": "error",
              "message": f"实况照片 {item.get('index')} 没有可用的动态视频流"})
        return False
    lname = os.path.splitext(out_path)[0] + "_live.mp4"
    lpart = lname + ".part"
    if not (os.path.exists(lname) and verify(lname)):
        curl = find_curl()
        if curl:
            ok_l, _e = download_with_curl(curl, url_live, lpart, 0, report=False)
        else:
            ok_l = download_with_urllib(url_live, lpart, 0, report=False)
        if ok_l and verify(lpart):
            os.replace(lpart, lname)
        else:
            if os.path.exists(lpart):
                os.remove(lpart)
            return False
    saved.append(lname)
    entries.append({"type": "实况动态", "path": lname,
                    "size": os.path.getsize(lname) if os.path.exists(lname) else 0,
                    "dims": f"{live.get('w')}x{live.get('h')}"
                    if live.get("w") else "-",
                    "duration": live.get("duration") or 0})
    return True


def output_paths(out_dir, payload, target):
    """成品名带作品 ID: 不同作品即使标题相同也不会互相覆盖。

    返回 (成品路径, 分片路径)。分片名由成品名派生, 因此它只可能属于
    同一作品的同一档位, 续传不会串到别的作品上。
    """
    aweme_id = str(payload.get("awemeId") or "unknown")
    title = str(payload.get("title") or "").strip()
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", title or aweme_id)[:60].strip()
    if not safe:
        safe = aweme_id
    tag = re.sub(r"[^\w\-]", "", str(target.get("tag") or "")) or "v"
    out_path = os.path.join(out_dir, f"{safe}_{aweme_id}_{tag}.mp4")
    return out_path, out_path + ".part"


def run_video_download(payload, out_dir, quality_id, report=True):
    """下载视频档位。返回 (成功, 成品路径, 字节数, 事件字典)"""
    qualities = payload.get("qualities") or []
    target = next((q for q in qualities if q["id"] == quality_id), None)
    if target is None and qualities:
        target = qualities[0]
    if target is None:
        emit({"type": "error", "message": "该作品没有可下载的视频流"})
        return False, "", 0, {"type": "error"}

    os.makedirs(out_dir, exist_ok=True)
    out_path, part_path = output_paths(out_dir, payload, target)
    total = int(target.get("size") or 0)
    url = target["url"]

    # 已完成的成品保持原样: 不重下、不覆盖
    if os.path.exists(out_path):
        existing = os.path.getsize(out_path)
        complete = (existing == total and verify(out_path)) if total \
            else verify(out_path)
        if complete:
            event = {"type": "done", "path": out_path, "bytes": existing,
                     "width": target.get("w"), "height": target.get("h"),
                     "label": target.get("label"),
                     "duration": payload.get("duration"), "reused": True}
            emit(event)
            return True, out_path, existing, event
        # 未完成的旧成品: 降级为同作品同档位的续传分片
        if total and existing > total:
            os.remove(out_path)              # 偏大的陈旧文件, 重新下载
        elif not os.path.exists(part_path):
            os.replace(out_path, part_path)
        else:
            os.remove(out_path)

    curl = find_curl()
    if curl:
        ok, error = download_with_curl(curl, url, part_path, total, report=report)
        if not ok:
            emit({"type": "error",
                  "message": f"下载中断（{error[:120]}），可重试续传"})
            return False, out_path, 0, {"type": "error"}
    else:
        if not download_with_urllib(url, part_path, total, report=report):
            return False, out_path, 0, {"type": "error"}

    got = os.path.getsize(part_path) if os.path.exists(part_path) else 0
    if total and got < total:
        emit({"type": "error",
              "message": f"文件不完整 {got}/{total} 字节，请重试（分片已保留）"})
        return False, out_path, got, {"type": "error"}
    if not verify(part_path):
        emit({"type": "error", "message": "文件校验未通过（可能是截断文件）"})
        return False, out_path, got, {"type": "error"}

    # 校验通过才把分片转正
    os.replace(part_path, out_path)
    event = {"type": "done", "path": out_path, "bytes": got,
             "width": target.get("w"), "height": target.get("h"),
             "label": target.get("label"), "duration": payload.get("duration")}
    emit(event)
    return True, out_path, got, event


def cmd_download(argv):
    rest, flags = parse_args(argv)
    if len(rest) < 2:
        fail("参数不足")
    token, quality_id = rest[0], rest[1]
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    out_dir = flags.get("out") or os.getcwd()
    path = os.path.join(session_dir, f"{token}.json")
    if not os.path.exists(path):
        fail("解析结果已过期，请重新解析")
    with open(path, encoding="utf-8") as fh:
        payload = json.load(fh)
    ok, _p, _b, _e = run_video_download(payload, out_dir, quality_id)
    if not ok:
        return


def cmd_download_all(argv):
    """按作品类型自动分发: video 下载视频 / images 下载原图 / mixed 两者都要"""
    rest, flags = parse_args(argv)
    if not rest:
        fail("缺少解析结果 token")
    token = rest[0]
    quality_id = rest[1] if len(rest) > 1 else None
    session_dir = flags.get("session-dir") or os.path.join(os.getcwd(), "_sessions")
    out_dir = flags.get("out") or os.getcwd()
    path = os.path.join(session_dir, f"{token}.json")
    if not os.path.exists(path):
        fail("解析结果已过期，请重新解析")
    with open(path, encoding="utf-8") as fh:
        payload = json.load(fh)
    kind = payload.get("kind") or KIND_VIDEO

    if kind in (KIND_VIDEO, KIND_MIXED):
        qualities = payload.get("qualities") or []
        qid = quality_id or (qualities[0]["id"] if qualities else None)
        if qid:
            ok, _p, _b, _e = run_video_download(payload, out_dir, qid)
            if not ok:
                return
    if kind in (KIND_IMAGES, KIND_MIXED):
        cmd_download_images([token, "--session-dir", session_dir,
                             "--out", out_dir])


def download_with_curl(curl, url, part_path, total, report=True):
    """用 curl 下载到分片文件, 支持续传。返回 (成功, 错误信息)"""
    error = ""
    code = 0
    for attempt in range(2):
        resume = attempt == 0
        cmd = [curl, "-L", "--fail", "--silent", "--show-error",
               "--retry", "20", "--retry-all-errors", "--retry-delay", "2",
               "--speed-time", "20", "--speed-limit", "1024"]
        if resume:
            cmd += ["-C", "-"]
        cmd += ["-o", part_path, "--referer", REFERER, "-A", UA, url]
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, text=True,
                                encoding="utf-8", errors="replace")
        last = -1
        while proc.poll() is None:
            size = os.path.getsize(part_path) if os.path.exists(part_path) else 0
            if size != last:
                if report:
                    emit({"type": "progress", "unit": "bytes",
                          "got": size, "total": total})
                last = size
            time.sleep(0.25)
        code = proc.poll()
        if code in (0, None):
            return True, ""
        error = (proc.stderr.read() or "").strip() if proc.stderr else ""
        if code == 33 and resume:
            # 服务器不支持 Range 续传: 丢掉分片从头再来
            if os.path.exists(part_path):
                os.remove(part_path)
            continue
        break
    return False, error or f"curl exited with {code}"


def download_with_urllib(url, part_path, total, report=True):
    """没有 curl 时的回退: 带 Range 续传, 只写分片文件, 不直接动成品"""
    offset = os.path.getsize(part_path) if os.path.exists(part_path) else 0
    headers = {"User-Agent": UA, "Referer": REFERER}
    if offset:
        headers["Range"] = f"bytes={offset}-"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            status = getattr(resp, "status", 200) or 200
            mode = "ab" if (offset and status == 206) else "wb"
            if mode == "wb":
                offset = 0
            with open(part_path, mode) as fh:
                while True:
                    chunk = resp.read(CHUNK)
                    if not chunk:
                        break
                    fh.write(chunk)
                    offset += len(chunk)
                    if report:
                        emit({"type": "progress", "unit": "bytes",
                              "got": offset, "total": total})
        return True
    except Exception:
        emit({"type": "error", "message": "下载失败"})
        return False


def verify(path):
    """ffprobe 校验 mp4 是否完整"""
    exe = find_ffprobe()
    if not exe:
        return True
    try:
        out = subprocess.run(
            [exe, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height",
             "-of", "csv=p=0", path],
            capture_output=True, text=True, timeout=60)
        return out.returncode == 0 and out.stdout.strip() != ""
    except Exception:
        return False


def main(argv):
    if len(argv) < 1:
        fail("参数不足")
    cmd = argv[0]
    if cmd == "parse":
        cmd_parse(argv[1:])
        return 0
    if cmd == "download":
        cmd_download(argv[1:])
        return 0
    if cmd == "download-images":
        cmd_download_images(argv[1:])
        return 0
    if cmd == "download-all":
        cmd_download_all(argv[1:])
        return 0
    fail(f"未知命令 {cmd}")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except Exception as exc:
        fail(f"{type(exc).__name__}: {exc}")
