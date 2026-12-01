# -*- coding: utf-8 -*-
"""Mini App 自定义标的关卡助手：转发到 pa_scan.py 生成价格行为关卡。

用法（旧版命令行参数名保持不变，Node 侧无需改动）：
  python levels_helper.py --csv <新标的CSV> --index-csv <沪深300CSV> \
      --code 002415.SZ --name 海康威视 --out <输出JSON> --py-dir <py 目录> \
      [--library <内置关卡 json 路径>] [--max-levels 12]

行为：
  - 调用 pa_scan.py（同一 py 目录）完成扫描与关卡装配，输出为「关卡数组」；
  - --library 仅用于去重参考：若内置关卡库里已有同 id（代码|日期|母题）的关卡，
    则从本次结果中剔除，避免 Node 侧关卡池出现重复条目；
  - pa_scan.py 失败时，把可读报错写到 stderr 并以非 0 退出码结束。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys


def _load_library_ids(path: str) -> set:
    """读取内置关卡库里的关卡 id（兼容 {levels:[...]} 与裸数组两种结构）。"""
    if not path or not os.path.exists(path):
        return set()
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return set()
    if isinstance(data, dict):
        items = data.get("levels", [])
    elif isinstance(data, list):
        items = data
    else:
        items = []
    return {x.get("id") for x in items if isinstance(x, dict) and x.get("id")}


def main() -> int:
    ap = argparse.ArgumentParser(description="自定义标的关卡助手（转发 pa_scan.py）")
    ap.add_argument("--csv", required=True)
    ap.add_argument("--index-csv", required=False, default="")
    ap.add_argument("--code", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--py-dir", required=True)
    ap.add_argument("--library", default="")
    ap.add_argument("--max-levels", type=int, default=12)
    # 旧版遗留参数：pa_scan 的前置/推演 K 线根数固定为 60/15，此处仅兼容接收
    ap.add_argument("--past-bars", type=int, default=60)
    ap.add_argument("--future-bars", type=int, default=15)
    args = ap.parse_args()

    py_dir = os.path.abspath(args.py_dir)
    scan_py = os.path.join(py_dir, "pa_scan.py")
    if not os.path.exists(scan_py):
        print(f"[levels_helper] 找不到 pa_scan.py：{scan_py}", file=sys.stderr)
        return 2

    cmd = [
        sys.executable, scan_py,
        "--csv", args.csv,
        "--code", args.code,
        "--name", args.name,
        "--out", args.out,
        "--max-levels", str(args.max_levels),
    ]
    if args.index_csv:
        cmd += ["--index-csv", args.index_csv]

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True,
                              encoding="utf-8", errors="replace")
    except Exception as exc:  # 启动失败
        print(f"[levels_helper] 调用 pa_scan.py 失败：{exc}", file=sys.stderr)
        return 3

    if proc.stdout:
        print(proc.stdout.rstrip())
    if proc.returncode != 0:
        err = (proc.stderr or "").strip()
        print(f"[levels_helper] pa_scan.py 退出码 {proc.returncode}", file=sys.stderr)
        if err:
            print(err, file=sys.stderr)
        return proc.returncode or 4

    # 读取结果并按内置关卡库去重（--library 仅作去重参考）
    try:
        with open(args.out, encoding="utf-8") as f:
            levels = json.load(f)
    except Exception as exc:
        print(f"[levels_helper] 读取输出关卡失败：{exc}", file=sys.stderr)
        return 5
    if not isinstance(levels, list):
        print("[levels_helper] 输出格式错误：应为关卡数组", file=sys.stderr)
        return 5

    dropped = 0
    lib_ids = _load_library_ids(args.library)
    if lib_ids:
        kept = []
        for lv in levels:
            if isinstance(lv, dict) and lv.get("id") in lib_ids:
                dropped += 1
                continue
            kept.append(lv)
        if dropped:
            with open(args.out, "w", encoding="utf-8") as f:
                json.dump(kept, f, ensure_ascii=False, separators=(",", ":"))
            levels = kept

    by_motif = {}
    for lv in levels:
        key = lv.get("motif", "?")
        by_motif[key] = by_motif.get(key, 0) + 1
    print(json.dumps({
        "code": args.code, "name": args.name, "levels": len(levels),
        "byMotif": by_motif, "deduped": dropped,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
