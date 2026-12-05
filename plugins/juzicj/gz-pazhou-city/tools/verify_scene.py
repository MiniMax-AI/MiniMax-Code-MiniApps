"""校验 scene.json 固定结构，并打印可复核的统计。"""

import argparse
import json
import math
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path


LAYERS = ("buildings", "roads", "water", "green", "rail", "landmarks")


def area(ring):
    return sum(ring[i][0] * ring[(i + 1) % len(ring)][1]
               - ring[(i + 1) % len(ring)][0] * ring[i][1]
               for i in range(len(ring))) / 2


def verify(path):
    scene = json.loads(path.read_text(encoding="utf-8"))
    failures, coordinates = [], []

    def check(condition, message):
        if not condition:
            failures.append(message)

    def finite(value):
        return type(value) in (int, float) and math.isfinite(value)

    def point(value, label):
        valid = isinstance(value, list) and len(value) == 2 and all(finite(v) for v in value)
        check(valid, f"{label}: 坐标必须是两个有限数")
        if valid:
            coordinates.append(value)
            check(all(abs(v * 10 - round(v * 10)) < 1e-6 for v in value),
                  f"{label}: 坐标未取到 0.1 米")
        return valid

    def ring(value, label, positive):
        if not isinstance(value, list):
            check(False, f"{label}: 不是数组")
            return False
        valid = all([point(p, label) for p in value])
        check(len(value) >= 3, f"{label}: 少于三个点")
        check(not value or value[0] != value[-1], f"{label}: 首尾点重复")
        valid = valid and len(value) >= 3
        if valid:
            check(area(value) > 0 if positive else area(value) < 0,
                  f"{label}: 外环须正面积，洞须负面积")
        return valid

    check(isinstance(scene, dict), "根节点必须是对象")
    if not isinstance(scene, dict):
        print("FAIL: 根节点必须是对象")
        return 1
    meta = scene.get("meta", {})
    check(isinstance(meta, dict), "meta 必须是对象")
    if not isinstance(meta, dict):
        meta = {}
    for key in ("bbox", "origin", "metersPerDegLat", "metersPerDegLon", "size", "units",
                "axes", "sources", "generatedAt", "counts"):
        check(key in meta, f"meta 缺少 {key}")
    check(meta.get("bbox") == [113.312, 23.097, 113.372, 23.124], "meta.bbox 不符")
    check(meta.get("origin") == [113.342, 23.1105], "meta.origin 不符")
    check(meta.get("size") == [6000, 3000], "meta.size 不符")
    check(meta.get("units") == "meter", "meta.units 不符")
    check(meta.get("axes") == "x=east, z=south, y=up", "meta.axes 不符")
    phi = math.radians(23.1105)
    expected = {"metersPerDegLat": 111132.92 - 559.82 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi),
                "metersPerDegLon": 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi)}
    for key, value in expected.items():
        check(finite(meta.get(key)) and abs(meta[key] - value) < 1e-6, f"meta.{key} 不符")
    try:
        datetime.fromisoformat(meta.get("generatedAt", "").replace("Z", "+00:00"))
    except (ValueError, TypeError, AttributeError):
        check(False, "meta.generatedAt 不是 ISO8601 字符串")
    counts = meta.get("counts", {})
    if not isinstance(counts, dict):
        check(False, "meta.counts 必须是对象")
        counts = {}
    for layer in LAYERS:
        check(isinstance(scene.get(layer), list), f"{layer} 必须是数组")
        if not isinstance(scene.get(layer), list):
            scene[layer] = []
        check(type(counts.get(layer)) is int and counts[layer] == len(scene[layer]),
              f"meta.counts.{layer} 与数组长度不符")
        identifiers = set()
        for i, item in enumerate(scene[layer]):
            label = f"{layer}[{i}]"
            if not isinstance(item, dict):
                check(False, f"{label}: 必须是对象")
                continue
            if layer != "landmarks":
                identifier = item.get("id")
                check(isinstance(identifier, str) and bool(identifier), f"{label}: 缺少 id")
                check(identifier not in identifiers, f"{label}: id 重复")
                identifiers.add(identifier)
            if layer in ("buildings", "water", "green"):
                ring(item.get("ring"), label + ".ring", True)
                check(isinstance(item.get("holes"), list), f"{label}: 缺少 holes 数组")
                for hole in item.get("holes", []):
                    ring(hole, label + ".holes", False)
            if layer in ("roads", "rail"):
                pts = item.get("pts", [])
                check(isinstance(pts, list) and len(pts) >= 2, f"{label}: pts 至少两个点")
                for p in pts:
                    point(p, label + ".pts")
                check(all(a != b for a, b in zip(pts, pts[1:])), f"{label}: 连续重复点")
            if layer in ("buildings", "landmarks"):
                check(finite(item.get("h")) and 0 < item["h"] <= 700, f"{label}: h 须在 (0,700]")
                check(item.get("kind") in ("tower", "office", "residential", "retail", "public",
                                            "industrial", "unknown"), f"{label}: kind 无效")
                check("name" in item and (item["name"] is None or isinstance(item["name"], str)),
                      f"{label}: name 无效")
            if layer == "buildings":
                check(item.get("src") in ("osm", "infill"), f"{label}: src 无效")
                check(item.get("hSrc") in ("osm_height", "osm_levels", "landmark_override", "fallback", "infill"),
                      f"{label}: hSrc 无效")
                check((item.get("src") == "infill") == (item.get("hSrc") == "infill"),
                      f"{label}: infill 来源不一致")
                check(finite(item.get("minH")), f"{label}: minH 无效")
            elif layer == "landmarks":
                point([item.get("x"), item.get("z")], label)
            elif layer == "roads":
                check(item.get("cls") in ("motorway", "trunk", "primary", "secondary", "tertiary",
                                           "residential", "service", "footway", "pedestrian", "steps", "cycleway"),
                      f"{label}: cls 无效")
                for key in ("w", "lanes"):
                    check(finite(item.get(key)) and item[key] > 0, f"{label}: {key} 无效")
                for key in ("bridge", "tunnel", "oneway"):
                    check(type(item.get(key)) is bool, f"{label}: {key} 必须是布尔值")
                check("name" in item and (item["name"] is None or isinstance(item["name"], str)),
                      f"{label}: name 无效")
            elif layer == "water":
                check(item.get("kind") in ("river", "pond", "canal", "lake"), f"{label}: kind 无效")
            elif layer == "green":
                check(item.get("kind") in ("park", "grass", "wood", "pitch"), f"{label}: kind 无效")
    check(len(scene["buildings"]) >= 500, "建筑数 < 500")
    check(len(scene["roads"]) >= 1500, "道路数 < 1500")
    check(len(scene["water"]) >= 1, "水体数 < 1")
    check(any("广州塔" in (b.get("name") or "") for b in scene["landmarks"]), "landmarks 缺少广州塔")
    tower_landmarks = sum("广州塔" in (b.get("name") or "") for b in scene["landmarks"])
    tower_buildings = sum("广州塔" in (b.get("name") or "") and b.get("kind") == "tower"
                          for b in scene["buildings"])
    check(tower_landmarks == 1, "landmarks 里广州塔数量必须等于 1")
    check(tower_buildings == 1, "buildings 里 name 含广州塔且 kind=tower 的数量必须等于 1")
    east_towers = [b for b in scene["buildings"]
                   if "广州周大福金融中心" in (b.get("name") or "")]
    check(len(east_towers) == 1 and east_towers[0].get("h") == 530,
          "buildings 里广州周大福金融中心必须有一栋且 h == 530")
    check(all(any(landmark.get("name") == b.get("name") and landmark.get("h") == 530
                  for landmark in scene["landmarks"]) for b in east_towers),
          "landmarks 缺少高度为 530 的广州周大福金融中心")
    actual_sources = sorted({b.get("src") for b in scene["buildings"]})
    check(meta.get("sources") == (["osm", "infill"] if "infill" in actual_sources else ["osm"]),
          "meta.sources 与数据来源不符")
    if failures:
        for failure in failures:
            print("FAIL: " + failure)
        return 1
    water_areas = [area(b["ring"]) + sum(area(h) for h in b["holes"]) for b in scene["water"]]
    largest = max(water_areas, default=0)
    print("counts: " + json.dumps({k: len(scene[k]) for k in LAYERS}, sort_keys=True))
    for key in ("src", "hSrc", "kind"):
        print(f"buildings by {key}: " + json.dumps(dict(sorted(Counter(b[key] for b in scene["buildings"]).items())), ensure_ascii=False))
    print(f"infill: {sum(b['src'] == 'infill' for b in scene['buildings'])}")
    print(f"广州塔 landmarks: {tower_landmarks}; buildings kind=tower: {tower_buildings}")
    print("roads by cls: " + json.dumps(dict(sorted(Counter(r["cls"] for r in scene["roads"]).items()))))
    print(f"water: {len(scene['water'])}; green: {len(scene['green'])}")
    print(f"最大水体净面积: {largest:.2f} m²")
    print(f"文件大小: {path.stat().st_size} bytes")
    if coordinates:
        print(f"x 范围: {min(p[0] for p in coordinates):.1f} .. {max(p[0] for p in coordinates):.1f}")
        print(f"z 范围: {min(p[1] for p in coordinates):.1f} .. {max(p[1] for p in coordinates):.1f}")
    print("landmarks: " + json.dumps(scene["landmarks"], ensure_ascii=False))
    print("最高 10 栋楼:")
    for b in sorted(scene["buildings"], key=lambda b: (-b["h"], b["id"]))[:10]:
        print(f"  {b['name'] or '(无名)'}: {b['h']} m ({b['id']})")
    river = [a for b, a in zip(scene["water"], water_areas) if b["id"].startswith("osm-relation-254018")]
    if not river or max(river) <= 200000:
        print("FAIL: 珠江 relation 254018 面积未达到 > 200000 m²")
        return 1
    print("VERIFY OK")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path)
    args = parser.parse_args()
    try:
        return verify(args.scene)
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError) as error:
        print(f"FAIL: 无法完成结构校验：{error}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
