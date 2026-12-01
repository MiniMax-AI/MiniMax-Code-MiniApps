# -*- coding: utf-8 -*-
"""实时价格行为关卡扫描器：任意 A 股代码 → 关卡 JSON（Mini App Python 侧）。"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import pa_engine  # noqa: E402
from pa_engine import PALightGBM  # noqa: E402
from pa_curator_core import MOTIFS, assemble_level, scan_candidates_for_stock  # noqa: E402

MODEL_PATH = os.path.join(HERE, "pa_lgbm_model.pkl")
DEFAULT_INDEX_DIR = os.path.join(os.path.dirname(HERE), "data_v2")
INDEX_CODE, INDEX_NAME = "000300.SH", "沪深300"


def _find_index_csv(explicit: str) -> str:
    if explicit and os.path.exists(explicit):
        return explicit
    if os.path.isdir(DEFAULT_INDEX_DIR):
        for fn in os.listdir(DEFAULT_INDEX_DIR):
            if fn.startswith(INDEX_CODE) and fn.endswith(".csv"):
                return os.path.join(DEFAULT_INDEX_DIR, fn)
    fallback = os.path.join(os.path.dirname(HERE), "data", "hs300.csv")
    if os.path.exists(fallback):
        return fallback
    raise FileNotFoundError("未找到沪深300基准 CSV 文件")


def main() -> int:
    ap = argparse.ArgumentParser(description="自定义 A 股价格行为关卡生成")
    ap.add_argument("--csv", required=True)
    ap.add_argument("--index-csv", default="")
    ap.add_argument("--code", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-levels", type=int, default=12)
    args = ap.parse_args()

    idx_csv = _find_index_csv(args.index_csv)
    tmp_dir = tempfile.mkdtemp(prefix="pa_scan_")
    try:
        shutil.copyfile(args.csv, os.path.join(tmp_dir, f"{args.code}_{args.name}_前复权日K.csv"))
        shutil.copyfile(idx_csv, os.path.join(tmp_dir, f"{INDEX_CODE}_{INDEX_NAME}_前复权日K.csv"))
        pa_engine.DATA_DIR = tmp_dir
        mkt = pa_engine.market_frame()
        d = pa_engine.add_pa_features(pa_engine.load_price(args.code, args.name))
        d = d.merge(mkt, on="date", how="left")
        d["pa_mkt_ema20_state"] = d["pa_mkt_ema20_state"].fillna(0.0)
        d["pa_mkt_slope_atr"] = d["pa_mkt_slope_atr"].fillna(0.0)
        d = d.reset_index(drop=True)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    model = PALightGBM.load(MODEL_PATH)
    cands = scan_candidates_for_stock(d, args.code, args.name, strict=False)
    cands.sort(key=lambda c: -c["quality"])

    picked = []
    used_bars = []
    per_pair = {}
    for c in cands:
        if len(picked) >= args.max_levels:
            break
        if any(abs(c["bar_index"] - b) < 20 for b in used_bars):
            continue
        pair = (c["motif"], c["outcome"])
        if per_pair.get(pair, 0) >= 2:
            continue
        picked.append(c)
        used_bars.append(c["bar_index"])
        per_pair[pair] = per_pair.get(pair, 0) + 1

    levels = [assemble_level(c, d, model) for c in picked]
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(levels, f, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
