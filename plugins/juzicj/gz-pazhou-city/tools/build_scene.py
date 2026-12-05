"""只用标准库，将离线 OSM XML 转为米制场景。"""

import argparse
import hashlib
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path


BBOX = [113.312, 23.097, 113.372, 23.124]
ORIGIN = [113.342, 23.1105]
PHI = math.radians(ORIGIN[1])
METERS_LAT = 111132.92 - 559.82 * math.cos(2 * PHI) + 1.175 * math.cos(4 * PHI)
METERS_LON = 111412.84 * math.cos(PHI) - 93.5 * math.cos(3 * PHI)
LAYERS = ("buildings", "roads", "water", "green", "rail", "landmarks")
WIDTHS = {"motorway": 22, "trunk": 22, "primary": 18, "secondary": 14,
          "tertiary": 11, "residential": 7, "service": 4.5, "footway": 2.5,
          "pedestrian": 2.5, "steps": 2.5, "cycleway": 2.5}


def project(lon, lat):
    return [round((lon - ORIGIN[0]) * METERS_LON, 1),
            round(-(lat - ORIGIN[1]) * METERS_LAT, 1)]


def stable_hash(identifier):
    return int(hashlib.md5(identifier.encode("utf-8")).hexdigest(), 16)


def signed_area(ring):
    return sum(a[0] * b[1] - b[0] * a[1]
               for a, b in zip(ring, ring[1:] + ring[:1])) / 2


def clean_points(points):
    result = []
    for p in points:
        if not result or p != result[-1]:
            result.append(p)
    return result


def orient(points, positive=True):
    ring = clean_points(points)
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    if len(ring) < 3 or signed_area(ring) == 0:
        return None
    if (signed_area(ring) > 0) != positive:
        ring.reverse()
    return ring


def bounds(ring):
    return (min(p[0] for p in ring), min(p[1] for p in ring),
            max(p[0] for p in ring), max(p[1] for p in ring))


def overlaps(a, b):
    return a[0] <= b[2] and a[2] >= b[0] and a[1] <= b[3] and a[3] >= b[1]


def inside(point, ring):
    x, z = point
    hit = False
    for a, b in zip(ring, ring[1:] + ring[:1]):
        if (a[1] > z) != (b[1] > z):
            if x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]:
                hit = not hit
    return hit


def in_polygon(point, polygon):
    return inside(point, polygon["ring"]) and not any(
        inside(point, hole) for hole in polygon["holes"])


def centroid(ring):
    cross = [(a[0] * b[1] - b[0] * a[1], a, b)
             for a, b in zip(ring, ring[1:] + ring[:1])]
    denominator = 6 * signed_area(ring)
    return [round(sum((a[i] + b[i]) * c for c, a, b in cross) / denominator, 1)
            for i in (0, 1)]


def number(value, feet=False):
    if not value:
        return None
    match = re.fullmatch(r"\s*([+-]?\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?\s*",
                         value, re.IGNORECASE)
    if not match:
        return None
    result = float(match[1])
    if feet and (match[2] or "").lower() in ("ft", "feet", "'"):
        result *= 0.3048
    return result if math.isfinite(result) else None


def polygon_categories(tags):
    categories = []
    if tags.get("building") not in (None, "no") and "building:part" not in tags:
        categories.append("buildings")
    if (tags.get("natural") == "water" or tags.get("waterway") == "riverbank"
            or tags.get("landuse") in ("reservoir", "basin")):
        categories.append("water")
    if (tags.get("leisure") in ("park", "pitch")
            or tags.get("landuse") in ("grass", "forest", "meadow", "recreation_ground")
            or tags.get("natural") in ("wood", "scrub", "grassland")):
        categories.append("green")
    return categories


def building_kind(tags):
    if tags.get("man_made") == "tower":
        return "tower"
    for kind, values in {
        "residential": ("apartments", "residential", "house", "detached", "dormitory"),
        "office": ("office", "commercial"), "retail": ("retail", "supermarket", "mall"),
        "public": ("public", "civic", "school", "university", "hospital", "train_station",
                   "stadium", "church", "temple"),
        "industrial": ("industrial", "warehouse", "factory"),
    }.items():
        if tags.get("building") in values:
            return kind
    return "unknown"


def building(identifier, tags, ring, holes):
    if (number(tags.get("layer")) or 0) < 0 or tags.get("location") == "underground":
        return None
    area = signed_area(ring) + sum(signed_area(h) for h in holes)
    if area < 12:
        return None
    kind = building_kind(tags)
    name = tags.get("name") or None
    height = number(tags.get("height"), feet=True)
    source = "osm_height"
    if height is None or height <= 0:
        levels = number(tags.get("building:levels"))
        height = levels * 3.3 if levels and levels > 0 else None
        source = "osm_levels"
    if height is None:
        height = {
            "office": min(120, 30 + area / 1000 * 2),
            "residential": min(100, 18 + area / 1500 * 3),
            "retail": min(40, 12 + area / 800),
            "public": min(60, 15 + area / 1200),
            "industrial": min(30, 10 + area / 2000),
        }.get(kind, min(60, 15 + area / 1500))
        height *= 0.75 + stable_hash(identifier) % 50 / 100
        source = "fallback"
    if ("广州塔" in (name or "")
            and (tags.get("man_made") == "tower" or "tower:type" in tags)):
        height, source = 600, "landmark_override"
        kind = "tower"
    if "广州周大福金融中心" in (name or ""):
        height, source = 530, "landmark_override"
    return {"id": identifier, "src": "osm", "name": name, "kind": kind,
            "h": round(height, 3), "hSrc": source,
            "minH": number(tags.get("min_height"), feet=True) or 0,
            "ring": ring, "holes": holes}


def read_osm(raw):
    nodes, ways, relations = {}, {}, {}
    timestamps = []
    files = sorted((raw / "osm").glob("tile_r*_c*.osm")) + sorted((raw / "osm").glob("rel-*.osm"))
    if not files:
        raise ValueError("没有找到离线 OSM 文件")
    for path in files:
        for _, element in ET.iterparse(path, events=("end",)):
            kind = element.tag
            if kind not in ("node", "way", "relation", "meta"):
                continue
            timestamp = element.get("timestamp") or element.get("osm_base")
            if timestamp:
                timestamps.append(timestamp)
            identifier = element.get("id")
            tags = {t.get("k"): t.get("v") for t in element.findall("tag")}
            if kind == "node":
                nodes[identifier] = (float(element.get("lon")), float(element.get("lat")))
            elif kind == "way":
                ways[identifier] = ([nd.get("ref") for nd in element.findall("nd")], tags)
            elif kind == "relation":
                relations[identifier] = ([(m.get("ref"), m.get("role") or "outer")
                                         for m in element.findall("member")
                                         if m.get("type") == "way"], tags)
            element.clear()
    # 使用源数据时间，避免相同输入重复转换时仅 generatedAt 变化。
    return nodes, ways, relations, max(timestamps) if timestamps else "2026-12-04T00:00:00Z"


def stitch(members, ways, role):
    fragments = []
    for ref, member_role in members:
        if member_role != role:
            continue
        if ref not in ways:
            raise ValueError(f"缺少成员 way {ref}")
        refs = ways[ref][0]
        if len(refs) < 2:
            raise ValueError(f"成员 way {ref} 不足两个节点")
        fragments.append(refs[:])
    rings = []
    while fragments:
        chain = fragments.pop(0)
        while chain[0] != chain[-1]:
            for i, fragment in enumerate(fragments):
                if chain[-1] == fragment[0]:
                    chain.extend(fragment[1:])
                elif chain[-1] == fragment[-1]:
                    chain.extend(fragment[-2::-1])
                else:
                    continue
                fragments.pop(i)
                break
            else:
                raise ValueError(f"{role} 无法闭合，端点 {chain[0]} / {chain[-1]}")
        rings.append(chain)
    return rings


def add_infill(scene, scene_box):
    step = 48
    west, north, east, south = scene_box
    anchors = [project(lon, lat) for lon, lat in
               ((113.3245, 23.1180), (113.3600, 23.1030), (113.3350, 23.1030))]

    def buckets(box):
        left, top = max(west, box[0]), max(north, box[1])
        right, bottom = min(east, box[2]), min(south, box[3])
        if left > right or top > bottom:
            return
        for row in range(math.floor((top - north) / step),
                         math.floor((bottom - north) / step) + 1):
            for col in range(math.floor((left - west) / step),
                             math.floor((right - west) / step) + 1):
                yield row, col

    def index(items):
        result = defaultdict(list)
        for box, item in items:
            for key in buckets(box):
                result[key].append(item)
        return result

    water = index(((b[0] - 10, b[1] - 10, b[2] + 10, b[3] + 10), polygon)
                  for polygon in scene["water"] for b in [bounds(polygon["ring"])])
    green = index((bounds(polygon["ring"]), polygon) for polygon in scene["green"])
    buildings = index((b, b) for item in scene["buildings"] for b in [bounds(item["ring"])])
    road_segments = []
    for road in scene["roads"]:
        clearance = road["w"] / 2 + 6
        for a, b in zip(road["pts"], road["pts"][1:]):
            box = (min(a[0], b[0]) - clearance, min(a[1], b[1]) - clearance,
                   max(a[0], b[0]) + clearance, max(a[1], b[1]) + clearance)
            road_segments.append((box, (a, b, clearance)))
    roads = index(road_segments)

    def near_road(point, segment):
        a, b, clearance = segment
        dx, dz = b[0] - a[0], b[1] - a[1]
        length_squared = dx * dx + dz * dz
        t = max(0, min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz)
                       / length_squared)) if length_squared else 0
        return math.hypot(point[0] - a[0] - t * dx,
                          point[1] - a[1] - t * dz) < clearance

    candidates = []
    for row in range(math.ceil((south - north) / step)):
        z = north + (row + 0.5) * step
        if z > south:
            continue
        for col in range(math.ceil((east - west) / step)):
            x = west + (col + 0.5) * step
            if x > east:
                continue
            key, center = (row, col), (x, z)
            if any(in_polygon(center, polygon)
                   or any(math.hypot(x - p[0], z - p[1]) < 10 for p in polygon["ring"])
                   for polygon in water[key]):
                continue
            if any(near_road(center, segment) for segment in roads[key]):
                continue
            cell = (x - step / 2, z - step / 2, x + step / 2, z + step / 2)
            if any(overlaps(cell, b) for bucket in buckets(cell) for b in buildings[bucket]):
                continue
            if any(in_polygon(center, polygon) for polygon in green[key]):
                continue
            identifier = f"infill-{row}-{col}"
            hashed = stable_hash(identifier)
            half = (16 + hashed % 17) / 2
            angle = math.radians((hashed % 4) * 15)
            cosine, sine = math.cos(angle), math.sin(angle)
            ring = [[round(x + dx * cosine - dz * sine, 1),
                     round(z + dx * sine + dz * cosine, 1)]
                    for dx, dz in ((-half, -half), (half, -half),
                                   (half, half), (-half, half))]
            distance = min(math.hypot(x - a[0], z - a[1]) for a in anchors)
            height = 12 + (hashed % 20) * 2 + max(0, 90 - distance / 12)
            item = {"id": identifier, "src": "infill", "name": None,
                    "kind": "office" if distance <= 400 else "residential",
                    "h": round(height, 3), "hSrc": "infill", "minH": 0,
                    "ring": ring, "holes": []}
            candidates.append((distance, item))
    if len(candidates) > 6000:
        candidates = sorted(candidates, key=lambda pair: (pair[0], pair[1]["id"]))[:6000]
    scene["buildings"].extend(item for _, item in candidates)


def build(raw, infill=False):
    nodes, ways, relations, generated = read_osm(raw)
    scene = {layer: [] for layer in LAYERS}
    covered = defaultdict(set)
    scene_box = bounds([project(BBOX[0], BBOX[1]), project(BBOX[2], BBOX[3])])

    def points(refs):
        return [project(*nodes[ref]) for ref in refs]

    def add_polygon(layer, identifier, tags, ring, holes):
        if layer == "buildings":
            item = building(identifier, tags, ring, holes)
            if item:
                scene[layer].append(item)
            return
        if layer == "water":
            kind = ("river" if tags.get("water") == "river" else
                    "pond" if tags.get("water") == "pond" else
                    "canal" if tags.get("waterway") == "canal" else "lake")
        else:
            kind = (tags["leisure"] if tags.get("leisure") in ("park", "pitch") else
                    "wood" if tags.get("landuse") == "forest"
                    or tags.get("natural") in ("wood", "scrub") else "grass")
        scene[layer].append({"id": identifier, "kind": kind, "ring": ring, "holes": holes})

    river_areas = []
    for ref, (members, tags) in sorted(relations.items(), key=lambda pair: int(pair[0])):
        categories = polygon_categories(tags)
        if tags.get("type") != "multipolygon" or not categories:
            continue
        try:
            outers = [orient(points(r)) for r in stitch(members, ways, "outer")]
            inners = [orient(points(r), False) for r in stitch(members, ways, "inner")]
            if not outers or any(r is None for r in outers + inners):
                raise ValueError("退化或缺少外环")
            assigned = [[] for _ in outers]
            for hole in inners:
                containers = [i for i, ring in enumerate(outers) if inside(hole[0], ring)]
                if not containers:
                    raise ValueError("洞不在任一外环内")
                assigned[min(containers, key=lambda i: signed_area(outers[i]))].append(hole)
            for i, (ring, holes) in enumerate(zip(outers, assigned)):
                if not overlaps(bounds(ring), scene_box):
                    continue
                identifier = f"osm-relation-{ref}" + (f"-{i}" if len(outers) > 1 else "")
                for layer in categories:
                    add_polygon(layer, identifier, tags, ring, holes)
                if ref == "254018":
                    river_areas.append(signed_area(ring) + sum(signed_area(h) for h in holes))
            for layer in categories:
                covered[layer].update(member for member, _ in members)
        except (KeyError, ValueError) as error:
            if ref == "254018":
                raise ValueError(f"珠江主水体组装失败：{error}") from error
            print(f"跳过不完整 multipolygon {ref}: {error}")
    if not river_areas or max(river_areas) <= 200000:
        raise ValueError("珠江 relation 254018 未组装出面积 > 200000 m² 的多边形，停止输出")
    print(f"珠江 relation 254018 最大净面积: {max(river_areas):.2f} m²")

    for ref, (refs, tags) in sorted(ways.items(), key=lambda pair: int(pair[0])):
        if not refs or any(node not in nodes for node in refs):
            continue
        pts = clean_points(points(refs))
        if len(pts) < 2:
            continue
        identifier = f"osm-way-{ref}"
        if refs[0] == refs[-1]:
            ring = orient(pts)
            if ring and overlaps(bounds(ring), scene_box):
                for layer in polygon_categories(tags):
                    if ref not in covered[layer]:
                        add_polygon(layer, identifier, tags, ring, [])
        if not any(BBOX[0] <= nodes[n][0] <= BBOX[2]
                   and BBOX[1] <= nodes[n][1] <= BBOX[3] for n in refs):
            continue
        if tags.get("railway") in ("rail", "subway"):
            scene["rail"].append({"id": identifier, "pts": pts})
        cls = tags.get("highway", "").removesuffix("_link")
        cls = {"unclassified": "residential", "living_street": "residential",
               "path": "footway"}.get(cls, cls)
        if cls not in WIDTHS:
            continue
        width = WIDTHS[cls]
        lanes = number(tags.get("lanes"))
        if lanes is None or lanes <= 0:
            lanes = 4 if width >= 18 else 2 if width >= 11 else 1
        scene["roads"].append({"id": identifier, "cls": cls, "name": tags.get("name") or None,
                               "w": width, "lanes": lanes, "bridge": tags.get("bridge") == "yes",
                               "tunnel": tags.get("tunnel") == "yes",
                               "oneway": tags.get("oneway") == "yes", "pts": pts})
    if infill:
        add_infill(scene, scene_box)
    for item in scene["buildings"]:
        if item["name"] and (item["h"] >= 150 or item["kind"] == "tower"):
            x, z = centroid(item["ring"])
            scene["landmarks"].append({"name": item["name"], "x": x, "z": z,
                                       "h": item["h"], "kind": item["kind"]})
    scene["meta"] = {"bbox": BBOX, "origin": ORIGIN, "metersPerDegLat": METERS_LAT,
                     "metersPerDegLon": METERS_LON, "size": [6000, 3000], "units": "meter",
                     "axes": "x=east, z=south, y=up",
                     "sources": ["osm", "infill"] if any(b["src"] == "infill" for b in scene["buildings"]) else ["osm"],
                     "generatedAt": generated, "counts": {k: len(scene[k]) for k in LAYERS}}
    return scene


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--infill", action="store_true", help="生成程序推测的补充建筑")
    args = parser.parse_args()
    try:
        scene = build(args.raw, infill=args.infill)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(scene, ensure_ascii=False, allow_nan=False,
                                       separators=(",", ":")) + "\n", encoding="utf-8")
        print("counts: " + json.dumps(scene["meta"]["counts"], ensure_ascii=False, sort_keys=True))
        print(f"输出: {args.out} ({args.out.stat().st_size} bytes)")
    except (OSError, ValueError, ET.ParseError) as error:
        print(f"BUILD FAILED: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
