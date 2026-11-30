# -*- coding: utf-8 -*-
"""PA-LightGBM 引擎：Al Brooks 价格行为学（Price Action）特征工程 + 模型封装。

理论底座
--------
Al Brooks 价格行为学强调「K 线本身的力学」而非指标：
  - 收盘在 K 线区间中的位置（谁掌握了当天的收盘权）
  - 实体相对 ATR 的厚度（趋势棒 Trend Bar vs 十字星 Doji）
  - 影线的拒绝与承接（Pin Bar）
  - 内包棒 / 外包吞没棒的犹豫与夺权
  - 跟随（Follow-through）与重叠（Overlap）区分顺畅通道与 Barb Wire 震荡
  - 突破后的跟随确认 vs 跌回箱体的假突破（Failed Breakout）
  - 推次递减的三推楔形（Wedge）与高潮衰竭（Climax）

本模块提供：
  1. load_price / add_pa_features —— 20 维纯价格行为特征，严格只用 <= t 当日及历史数据（零未来函数）
  2. build_panel —— 12 只个股全历史逐日面板 + 「未来 8 日多头优势标签」
  3. PALightGBM —— 模型封装：0~100 多头胜算分、历史客观胜率、AI 建议仓位、TreeSHAP 中文归因

所有指标口径与标签定义见模块 docstring，训练端与关卡预计算端共用本模块，
保证「训练看到的特征」与「实战里解释的特征」完全一致。
"""
from __future__ import annotations

import json
import math
import os
import pickle
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
WORKSPACE = os.path.dirname(HERE)
DATA_DIR = os.path.join(WORKSPACE, "data_v2")
ART_DIR = HERE

# --------------------------------------------------------------------- 标的池
STOCKS: List[Tuple[str, str]] = [
    ("600519.SH", "贵州茅台"), ("600887.SH", "伊利股份"), ("300750.SZ", "宁德时代"),
    ("002594.SZ", "比亚迪"), ("600036.SH", "招商银行"), ("601318.SH", "中国平安"),
    ("600900.SH", "长江电力"), ("300308.SZ", "中际旭创"), ("002475.SZ", "立讯精密"),
    ("688981.SH", "中芯国际"), ("300760.SZ", "迈瑞医疗"), ("601899.SH", "紫金矿业"),
]
INDEX: Tuple[str, str] = ("000300.SH", "沪深300")

# 时序切分（严格按时间，不做任何随机打散）
TRAIN_START, TRAIN_END = "2021-11-01", "2025-02-28"
TEST_START, TEST_END = "2025-03-01", "2026-11-26"

# 特征最少历史长度（45 根：足够 ATR14 / EMA20 / 45 根波次窗口）
MIN_HISTORY = 45
# 标签：未来 N 个交易日的多头优势
LABEL_HORIZON = 8
# 标签阈值（由训练脚本按基准率自动校准，见 train_pa_lgbm.py）
LABEL_THETA = 0.0
# 目标正样本基准率
TARGET_BASE_RATE = 0.47

# --------------------------------------------------------------------- 20 维特征
FEATURES: List[str] = [
    # —— 单棒微观力学（6）
    "pa_close_pos",         # 收盘位置强度 (C-L)/(H-L)
    "pa_body_atr",          # 实体占 ATR(14) 比例（趋势棒 / 十字星）
    "pa_upper_shadow",      # 上影线占比（上方拒绝 / 抛压）
    "pa_lower_shadow",      # 下影线占比（下方承接）
    "pa_inside_bar",        # 内包棒标记
    "pa_outside_engulf",    # 外包吞没棒标记
    # —— 多棒跟随与重叠（4）
    "pa_ft2_bull",          # 近 2 日多头跟随强度
    "pa_ft3_bull",          # 近 3 日多头跟随强度
    "pa_overlap5",          # 近 5 日 K 线高低重叠率（Barb Wire vs 顺畅通道）
    "pa_bull_bar_count5",   # 近 5 日强多头棒计数
    # —— 结构位置与衰竭（10）
    "pa_ema20_dev_atr",     # 相对 20 EMA 偏离（ATR 倍数）
    "pa_ema20_slope_atr",   # 20 EMA 斜率（ATR 倍数）
    "pa_box_break_state",   # 相对前 20 日箱体高低的突破状态（+1 上破 / -1 下破 / 0 箱内）
    "pa_break_fade",        # 突破后跌回箱体（Failed Breakout 假突破）
    "pa_wave_slope_decay",  # 近 20 日推次斜率衰减（负=衰竭）
    "pa_three_push_wedge",  # 三推楔形标记（+1 三推向上 / -1 三推向下 / 0）
    "pa_climax_exhaustion", # 抢购/抛售高潮衰竭度（+1 恐慌抛售高潮 / -1 抢购高潮）
    "pa_vol_ratio20",       # 成交量相对 20 日均量倍数
    "pa_vol_body_align",    # 量能与实体方向匹配度
    "pa_mkt_ema20_state",   # 沪深300 相对 20 EMA 顺逆风状态
]

FEATURE_CN: Dict[str, str] = {
    "pa_close_pos": "收盘位置强度",
    "pa_body_atr": "实体动能",
    "pa_upper_shadow": "上影线抛压",
    "pa_lower_shadow": "下影线承接",
    "pa_inside_bar": "内包棒（犹豫）",
    "pa_outside_engulf": "外包吞没棒（夺权）",
    "pa_ft2_bull": "2 日多头跟随",
    "pa_ft3_bull": "3 日多头跟随",
    "pa_overlap5": "5 日 K 线重叠率",
    "pa_bull_bar_count5": "5 日强多头棒数",
    "pa_ema20_dev_atr": "距 20EMA 偏离",
    "pa_ema20_slope_atr": "20EMA 斜率",
    "pa_box_break_state": "20 日箱体突破状态",
    "pa_break_fade": "突破失败回落",
    "pa_wave_slope_decay": "推次斜率衰减",
    "pa_three_push_wedge": "三推楔形",
    "pa_climax_exhaustion": "高潮衰竭度",
    "pa_vol_ratio20": "量能倍数",
    "pa_vol_body_align": "量价实体匹配",
    "pa_mkt_ema20_state": "大盘顺逆风",
}

FEATURE_HINT: Dict[str, str] = {
    "pa_close_pos": "收盘价在当根 K 线振幅中的位置，越靠近高点说明多方掌握收盘权",
    "pa_body_atr": "实体厚度相对 ATR 的倍数，越大越是趋势棒，越小越是十字星",
    "pa_upper_shadow": "上影线占振幅比例，越大说明上方被拒绝",
    "pa_lower_shadow": "下影线占振幅比例，越大说明下方有承接（Pin Bar）",
    "pa_inside_bar": "内包棒代表多空双方暂时势均力敌",
    "pa_outside_engulf": "外包吞没棒代表一方吞掉另一方当日的全部成果",
    "pa_ft2_bull": "近 2 日净多头实体强度，跟随越强趋势越可靠",
    "pa_ft3_bull": "近 3 日净多头实体强度，衡量趋势的持续性",
    "pa_overlap5": "相邻 K 线区间重叠率，高=窄幅震荡 Barb Wire，低=顺畅通道",
    "pa_bull_bar_count5": "近 5 日强多头棒的数量，衡量买盘密度",
    "pa_ema20_dev_atr": "收盘价距离 20 日 EMA 的 ATR 倍数，正=多头结构",
    "pa_ema20_slope_atr": "20 日 EMA 的斜率（ATR/5日），正=中期趋势向上",
    "pa_box_break_state": "价格相对前 20 日箱体的位置，+1 突破上沿",
    "pa_break_fade": "突破后 3 日内跌回箱体，假突破陷阱信号",
    "pa_wave_slope_decay": "最近一波推次相对上一波的斜率衰减，负=推动力衰竭",
    "pa_three_push_wedge": "三推楔形，+1 三推向上 / -1 三推向下",
    "pa_climax_exhaustion": "高潮衰竭度，+1 恐慌抛售高潮 / -1 抢购高潮",
    "pa_vol_ratio20": "当日成交量为前 20 日均量的倍数",
    "pa_vol_body_align": "量能与实体方向是否匹配，负=放量下跌派发",
    "pa_mkt_ema20_state": "沪深300 相对 20 日 EMA 的顺逆风状态",
}


# ============================================================== 数据装载
def load_price(code: str, name: str) -> pd.DataFrame:
    """读取单只标的的前复权日 K，标准化列名并按日期升序。"""
    files = [f for f in os.listdir(DATA_DIR) if f.startswith(code + "_") and f.endswith(".csv")]
    if not files:
        raise FileNotFoundError(f"{code} 在 {DATA_DIR} 下无 CSV")
    df = pd.read_csv(os.path.join(DATA_DIR, files[0]), encoding="utf-8-sig")
    df = df.rename(columns={
        "日期": "date", "开盘价": "open", "最高价": "high", "最低价": "low",
        "收盘价": "close", "成交量(股)": "volume", "涨跌幅(%)": "pct",
        "成交额(元)": "amount", "复权因子": "factor"})
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    df["code"], df["name"] = code, name
    return df


def _wilder_atr(df: pd.DataFrame, n: int = 14) -> pd.Series:
    prev_c = df["close"].shift(1)
    tr = pd.concat([(df["high"] - df["low"]),
                    (df["high"] - prev_c).abs(),
                    (df["low"] - prev_c).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, adjust=False).mean()


# ============================================================== 摆动点 / 波次
def detect_pivots(high: np.ndarray, low: np.ndarray, k: int = 3) -> List[Tuple[int, str]]:
    """在窗口内识别分形摆动点，返回按时间排序的 (idx, 'H'/'L') 交替序列。

    采用 Brooks 式摆动点：左右各 k 根内的最高点视为摆动高点，最低点视为摆动低点。
    同类型相邻摆动点只保留更极端者，保证序列高低交替。
    """
    n = len(high)
    ph: List[int] = []
    pl: List[int] = []
    for j in range(k, n - k):
        w_h = high[j - k:j + k + 1]
        if high[j] >= w_h.max():
            ph.append(j)
        w_l = low[j - k:j + k + 1]
        if low[j] <= w_l.min():
            pl.append(j)
    raw = sorted([(j, "H") for j in ph] + [(j, "L") for j in pl])
    out: List[Tuple[int, str]] = []
    for j, t in raw:
        if out and out[-1][1] == t:
            prev = out[-1][0]
            better = (high[j] > high[prev]) if t == "H" else (low[j] < low[prev])
            if better:
                out[-1] = (j, t)
            continue
        out.append((j, t))
    return out


def pivot_legs(piv: Sequence[Tuple[int, str]], high: np.ndarray, low: np.ndarray,
               atr: float) -> List[Tuple[int, int, float]]:
    """由摆动点构造推次（leg）：(起点 idx, 终点 idx, ATR/日 斜率)。"""
    legs: List[Tuple[int, int, float]] = []
    for (i1, t1), (i2, t2) in zip(piv[:-1], piv[1:]):
        p1 = high[i1] if t1 == "H" else low[i1]
        p2 = high[i2] if t2 == "H" else low[i2]
        nb = max(i2 - i1, 1)
        legs.append((i1, i2, (p2 - p1) / (nb * max(atr, 1e-9))))
    return legs


# ============================================================== 特征工程
def add_pa_features(df: pd.DataFrame) -> pd.DataFrame:
    """在原始 OHLCV 上追加 20 维价格行为特征。

    零未来函数保证：所有窗口只使用 <= t 当日及历史数据；EMA/ATR 为因果平滑；
    箱体高低点使用 shift(1) 排除当日。
    """
    d = df.copy()
    o = d["open"].to_numpy(dtype=float)
    h = d["high"].to_numpy(dtype=float)
    l = d["low"].to_numpy(dtype=float)
    c = d["close"].to_numpy(dtype=float)
    v = d["volume"].to_numpy(dtype=float)
    n = len(d)

    d["ema20"] = pd.Series(c).ewm(span=20, adjust=False).mean().to_numpy()
    atr = _wilder_atr(d, 14).to_numpy(dtype=float)
    d["atr14"] = atr

    rng = np.maximum(h - l, 1e-9)
    body = c - o
    body_atr = np.abs(body) / np.maximum(atr, 1e-9)

    # 1. 收盘位置强度
    d["pa_close_pos"] = np.clip((c - l) / rng, 0.0, 1.0)
    # 2. 实体占 ATR 比例
    d["pa_body_atr"] = body_atr
    # 3/4. 上下影线占比
    d["pa_upper_shadow"] = np.clip((h - np.maximum(o, c)) / rng, 0.0, 1.0)
    d["pa_lower_shadow"] = np.clip((np.minimum(o, c) - l) / rng, 0.0, 1.0)

    # 5. 内包棒
    inside = np.zeros(n, dtype=float)
    inside[1:] = ((h[1:] <= h[:-1]) & (l[1:] >= l[:-1])).astype(float)
    d["pa_inside_bar"] = inside
    # 6. 外包吞没棒（当日区间完全吞掉前一日）
    outside = np.zeros(n, dtype=float)
    outside[1:] = ((h[1:] > h[:-1]) & (l[1:] < l[:-1])).astype(float)
    d["pa_outside_engulf"] = outside

    # 7/8. 多棒跟随强度（净多头实体 / ATR，近 2 / 3 日）
    signed_body = body / np.maximum(atr, 1e-9)
    for win, col in ((2, "pa_ft2_bull"), (3, "pa_ft3_bull")):
        cs = np.convolve(signed_body, np.ones(win), mode="full")[:n]
        cs[:win] = np.nan
        d[col] = cs / win

    # 9. 近 5 日 K 线高低重叠率（相邻区间重叠占比均值）
    overlap = np.full(n, np.nan)
    for i in range(4, n):
        vals = []
        for a in range(i - 3, i + 1):
            lo = max(l[a], l[a - 1])
            hi = min(h[a], h[a - 1])
            span = max(h[a], h[a - 1]) - min(l[a], l[a - 1])
            vals.append(0.0 if span <= 0 else max(0.0, hi - lo) / span)
        overlap[i] = float(np.mean(vals))
    d["pa_overlap5"] = overlap

    # 10. 近 5 日强多头棒计数（实体/ATR>=0.4 且收阳）
    strong_bull = ((body > 0) & (body_atr >= 0.4)).astype(float)
    d["pa_bull_bar_count5"] = pd.Series(strong_bull).rolling(5).sum().to_numpy()

    # 11. 相对 20 EMA 偏离（ATR 倍数）
    d["pa_ema20_dev_atr"] = (c - d["ema20"].to_numpy()) / np.maximum(atr, 1e-9)
    # 12. 20 EMA 斜率（5 日变化 / ATR）
    ema = d["ema20"].to_numpy()
    slope5 = np.full(n, np.nan)
    slope5[5:] = (ema[5:] - ema[:-5]) / np.maximum(atr[5:], 1e-9)
    d["pa_ema20_slope_atr"] = slope5

    # 13. 前 20 日箱体（不含当日）突破状态
    box_hi = pd.Series(h).shift(1).rolling(20).max().to_numpy()
    box_lo = pd.Series(l).shift(1).rolling(20).min().to_numpy()
    d["_box_hi"] = box_hi
    d["_box_lo"] = box_lo
    state = np.zeros(n, dtype=float)
    up = np.where(np.isfinite(box_hi) & (c > box_hi), 1.0, 0.0)
    dn = np.where(np.isfinite(box_lo) & (c < box_lo), -1.0, 0.0)
    state = up + dn
    d["pa_box_break_state"] = state

    # 14. 突破后跌回箱体（假突破）：近 3 日内曾突破，今日收盘回到箱内
    fade = np.zeros(n, dtype=float)
    for i in range(1, n):
        hit = False
        for j in range(max(i - 3, 1), i):
            if not np.isfinite(box_hi[j]):
                continue
            if c[j] > box_hi[j] and c[i] < box_hi[j]:
                hit = True
                break
            if np.isfinite(box_lo[j]) and c[j] < box_lo[j] and c[i] > box_lo[j]:
                hit = True
                break
        fade[i] = 1.0 if hit else 0.0
    d["pa_break_fade"] = fade

    # 15/16. 波次斜率衰减 + 三推楔形
    wave_decay = np.zeros(n, dtype=float)
    three_push = np.zeros(n, dtype=float)
    WIN = 45
    for i in range(WIN, n):
        a_i = atr[i]
        if not np.isfinite(a_i) or a_i <= 0:
            continue
        hs = h[i - WIN + 1:i + 1]
        ls = l[i - WIN + 1:i + 1]
        piv = detect_pivots(hs, ls, k=3)
        if len(piv) < 3:
            continue
        legs = pivot_legs(piv, hs, ls, a_i)
        if len(legs) < 2:
            continue
        wave_decay[i] = abs(legs[-1][2]) - abs(legs[-2][2])
        ups = [g for g in legs if g[2] > 0]
        dns = [g for g in legs if g[2] < 0]
        if len(ups) >= 3:
            s1, s2, s3 = abs(ups[-3][2]), abs(ups[-2][2]), abs(ups[-1][2])
            if s3 < s1 and s3 < 0.65 * s1 and s3 <= s2:
                three_push[i] = 1.0
        if len(dns) >= 3:
            s1, s2, s3 = abs(dns[-3][2]), abs(dns[-2][2]), abs(dns[-1][2])
            if s3 < s1 and s3 < 0.65 * s1 and s3 <= s2:
                three_push[i] = -1.0
    d["pa_wave_slope_decay"] = wave_decay
    d["pa_three_push_wedge"] = three_push

    # 17. 高潮衰竭度：+1 恐慌抛售高潮 / -1 抢购高潮
    hi20 = pd.Series(h).rolling(20).max().to_numpy()
    lo20 = pd.Series(l).rolling(20).min().to_numpy()
    span20 = np.maximum(hi20 - lo20, 1e-9)
    pos_in_range = np.clip((c - lo20) / span20, 0.0, 1.0)
    near_low = 1.0 - pos_in_range
    near_high = pos_in_range
    up_thrust = np.maximum(body, 0.0) / np.maximum(atr, 1e-9)
    dn_thrust = np.maximum(-body, 0.0) / np.maximum(atr, 1e-9)
    vmult = np.clip(v / np.maximum(pd.Series(v).shift(1).rolling(20).mean().to_numpy(), 1e-9),
                    0.0, 3.0) / 1.5
    climax = dn_thrust * near_low * vmult - up_thrust * near_high * vmult
    climax[~np.isfinite(climax)] = 0.0
    d["pa_climax_exhaustion"] = np.clip(climax, -3.0, 3.0)

    # 18. 量比（相对前 20 日均量）
    vol_ma20_prev = pd.Series(v).shift(1).rolling(20).mean().to_numpy()
    d["pa_vol_ratio20"] = v / np.maximum(vol_ma20_prev, 1e-9)
    # 19. 量能与实体方向匹配度
    align = np.sign(body) * (d["pa_vol_ratio20"].to_numpy() - 1.0)
    d["pa_vol_body_align"] = np.clip(align, -3.0, 3.0)

    d = d.drop(columns=["_box_hi", "_box_lo"])
    return d


def market_frame() -> pd.DataFrame:
    """沪深300 的市场环境特征（大盘顺逆风）。"""
    d = load_price(*INDEX)
    d["ema20"] = d["close"].ewm(span=20, adjust=False).mean()
    atr = _wilder_atr(d, 14)
    d["pa_mkt_ema20_state"] = ((d["close"] - d["ema20"]) / atr.replace(0, np.nan)).fillna(0.0)
    d["pa_mkt_slope_atr"] = ((d["ema20"] - d["ema20"].shift(5)) / atr.replace(0, np.nan)).fillna(0.0)
    return d[["date", "pa_mkt_ema20_state", "pa_mkt_slope_atr"]].reset_index(drop=True)


# ============================================================== 标签
def attach_label(d: pd.DataFrame, horizon: int = LABEL_HORIZON) -> pd.DataFrame:
    """构造「未来 N 日多头优势标签」。

    未来 horizon 个交易日内：
      max_up = (未来最高价 - 当日收盘) / ATR(14)_t      多头上行空间
      max_dn = (当日收盘 - 未来最低价) / ATR(14)_t      空头下行风险
      edge   = max_up - max_dn                          ATR 口径的风险收益比差额
    label = 1 当且仅当 edge > theta（theta 由训练脚本按目标基准率校准）。

    标签本身使用未来数据，这是「未来优势」的定义；特征侧零未来函数。
    """
    out = d.copy()
    h = out["high"].to_numpy(dtype=float)
    l = out["low"].to_numpy(dtype=float)
    c = out["close"].to_numpy(dtype=float)
    atr = out["atr14"].to_numpy(dtype=float)
    n = len(out)
    max_up = np.full(n, np.nan)
    max_dn = np.full(n, np.nan)
    for i in range(n):
        j = i + horizon
        if j >= n:
            break
        fwd_h = h[i + 1:j + 1]
        fwd_l = l[i + 1:j + 1]
        if len(fwd_h) == 0:
            continue
        a = atr[i]
        if not np.isfinite(a) or a <= 0:
            continue
        max_up[i] = (np.max(fwd_h) - c[i]) / a
        max_dn[i] = (c[i] - np.min(fwd_l)) / a
    out["fwd_max_up_atr"] = max_up
    out["fwd_max_dn_atr"] = max_dn
    out["fwd_edge_atr"] = max_up - max_dn
    out["label"] = np.where(np.isnan(out["fwd_edge_atr"]), np.nan,
                            (out["fwd_edge_atr"] > LABEL_THETA).astype(float))
    return out


def build_panel(horizon: int = LABEL_HORIZON) -> Tuple[pd.DataFrame, Dict[str, pd.DataFrame]]:
    """构建 12 只个股全历史逐日面板（含特征与标签）。"""
    mkt = market_frame()
    frames: Dict[str, pd.DataFrame] = {}
    for code, name in STOCKS:
        d = add_pa_features(load_price(code, name))
        d = pd.merge(d, mkt, on="date", how="left")
        d["pa_mkt_ema20_state"] = d["pa_mkt_ema20_state"].fillna(0.0)
        d["pa_mkt_slope_atr"] = d["pa_mkt_slope_atr"].fillna(0.0)
        d = attach_label(d, horizon)
        frames[code] = d.reset_index(drop=True)

    rows = []
    for code, d in frames.items():
        sub = d.iloc[MIN_HISTORY:].copy()
        sub["code"] = code
        sub["name"] = d["name"].iloc[0]
        rows.append(sub)
    panel = pd.concat(rows, ignore_index=True)
    panel = panel.sort_values(["date", "code"]).reset_index(drop=True)
    panel["segment"] = np.where(panel["date"] <= pd.Timestamp(TRAIN_END), "训练段", "样本外测试段")
    return panel, frames


# ============================================================== 模型封装
def _round_step(x: float, step: float = 10.0) -> int:
    """按 step 步进取整（0/10/.../100）。"""
    if not np.isfinite(x):
        return 0
    v = math.floor(x / step + 0.5) * step
    return int(min(max(v, 0.0), 100.0))


class RankCalibrator:
    """分位校准器：把模型原始概率映射到训练段折外分布中的 0~100 相对分位。

    弱信号模型（样本外 AUC ≈ 0.52）的原始概率天然挤在基准率附近，
    直接乘 100 会让胜算分只落在 39~51 的窄带里，无法分辨强弱。
    以训练段折外预测分布为参照系，把原始概率换成「历史分布中的百分位」，
    既保证 0~100 全量程可用，又保持与原始概率严格单调。

    score = 100 × F_oof(raw)，F_oof 为训练段折外预测的经验累积分布。
    """

    def __init__(self, oof_pred: np.ndarray, n_grid: int = 400):
        self.n_grid = int(n_grid)
        self.grid = np.quantile(np.asarray(oof_pred, dtype=float),
                                np.linspace(0.0, 1.0, self.n_grid))
        self.grid = np.unique(self.grid)
        self.n = len(self.grid)

    def score(self, raw) -> np.ndarray:
        r = np.asarray(raw, dtype=float).ravel()
        idx = np.searchsorted(self.grid, r, side="right")
        out = np.clip(np.rint(idx / max(self.n, 1) * 100.0), 0, 100).astype(int)
        return out


class PALightGBM:
    """PA-LightGBM：原始概率 → 校准胜算分 → 历史客观胜率 → AI 建议仓位 + TreeSHAP 中文归因。

    - score: 0~100 的「多头胜算分」= 原始概率在训练段折外预测分布中的百分位
    - hist_win_rate: 该分数在训练段折外样本中的客观正样本胜率（单调化处理）
    - target_position_pct: AI 建议仓位（按 10% 步进），规则为
        edge = win_rate - 基准率；仓位 = round10(100 * edge / (1 - 基准率))，
      即基准率水平 → 空仓，胜率 100% → 满仓。
    """

    def __init__(self, booster, features: Sequence[str], calibration=None,
                 rank_cal: Optional["RankCalibrator"] = None,
                 score_table: Optional[Dict[int, float]] = None,
                 base_rate: float = 0.5, metadata: Optional[dict] = None):
        self.booster = booster
        self.features = list(features)
        self.calibration = calibration
        self.rank_cal = rank_cal
        self.score_table = dict(score_table or {})
        self.base_rate = float(base_rate)
        self.metadata = dict(metadata or {})
        self.conviction_threshold = self._compute_conviction_threshold()

    def _compute_conviction_threshold(self) -> int:
        """「有正期望」的最低胜算分：历史客观胜率首次超过基准率的那个分数。

        低于该分数意味着历史上该形态没有正期望，AI 建议仓位为 0%。
        """
        for s in sorted(self.score_table):
            if self.score_table[s] > self.base_rate:
                return int(s)
        return 100

    # ------------------------------------------------------------ 推理
    def _num_iter(self) -> int:
        """预测时使用的迭代轮数（无早停时用全部树）。"""
        it = int(getattr(self.booster, "best_iteration", 0) or 0)
        if it > 0:
            return it
        try:
            return int(self.booster.num_trees())
        except Exception:
            return 0

    def _align(self, X) -> pd.DataFrame:
        if isinstance(X, pd.DataFrame):
            d = X.copy()
            for c in self.features:
                if c not in d.columns:
                    d[c] = np.nan
            return d[self.features]
        arr = np.asarray(X, dtype=np.float64)
        if arr.shape[1] != len(self.features):
            raise ValueError(f"特征维度不符：期望 {len(self.features)}，实际 {arr.shape[1]}")
        return pd.DataFrame(arr, columns=self.features)

    def predict_proba(self, X) -> np.ndarray:
        d = self._align(X)
        return self.booster.predict(d, num_iteration=self._num_iter())

    def calibrate(self, raw: np.ndarray) -> np.ndarray:
        if self.calibration is None:
            return np.asarray(raw, dtype=float)
        return np.asarray(self.calibration.predict(np.asarray(raw, dtype=float)), dtype=float)

    def score(self, X) -> pd.DataFrame:
        """返回逐样本：原始概率 / 校准概率 / 胜算分(0-100) / 历史客观胜率 / AI 建议仓位。"""
        raw = self.predict_proba(X)
        cal = self.calibrate(raw)
        if self.rank_cal is not None:
            sc = self.rank_cal.score(raw)
        else:
            sc = np.clip(np.rint(cal * 100.0), 0, 100).astype(int)
        wr = np.array([self.hist_win_rate(int(s)) for s in sc], dtype=float)
        pos = np.array([self.target_position(int(s)) for s in sc], dtype=int)
        return pd.DataFrame({
            "raw_prob": raw,
            "cal_prob": cal,
            "score": sc,
            "hist_win_rate": wr,
            "target_position_pct": pos,
        })

    # ------------------------------------------------------------ 胜率与仓位
    def hist_win_rate(self, score: int) -> float:
        """该胜算分在训练段折外样本中的客观胜率（分数表缺档时按最近邻回退）。"""
        if not self.score_table:
            return self.base_rate
        s = int(min(max(score, 0), 100))
        if s in self.score_table:
            wr = float(self.score_table[s])
        else:
            keys = sorted(self.score_table)
            near = min(keys, key=lambda k: abs(k - s))
            wr = float(self.score_table[near])
        if not np.isfinite(wr):
            return self.base_rate
        return float(min(max(wr, 0.0), 1.0))

    def target_position(self, score: int) -> int:
        """AI 建议仓位（10% 步进）。

        规则：
          1) 胜算分 <= conviction_threshold（历史客观胜率尚未超过基准率）→ 0%
             （历史上无正期望，不建议开仓）
          2) 否则把 [threshold, 100] 线性映射到 0~100%，按 10% 步进取整
        胜算分是「模型多头优势在历史折外分布中的百分位」，因此分数越高，
        对应的历史客观胜率也越高（见 hist_win_rate）。
        """
        s = int(min(max(score, 0), 100))
        thr = self.conviction_threshold
        if s <= thr:
            return 0
        frac = (s - thr) / max(100.0 - thr, 1.0)
        return _round_step(frac * 100.0, 10.0)

    def position_ladder(self) -> List[dict]:
        """返回 0~100 每个分数档的胜率与建议仓位，便于前端直接渲染。"""
        return [{"score": s, "hist_win_rate": round(self.hist_win_rate(s), 4),
                 "target_position_pct": self.target_position(s)}
                for s in range(0, 101, 10)]

    # ------------------------------------------------------------ TreeSHAP 中文归因
    def shap_values(self, X) -> Tuple[np.ndarray, float]:
        d = self._align(X)
        contrib = self.booster.predict(d, num_iteration=self._num_iter(),
                                       pred_contrib=True)
        contrib = np.asarray(contrib, dtype=np.float64)
        return contrib[:, :-1], float(contrib[0, -1])

    def explain(self, X, top_k: int = 3) -> List[List[dict]]:
        """秒级 TreeSHAP 逐样本中文归因（LightGBM 原生 TreeSHAP，pred_contrib=True）。

        返回每个样本的 top_k 条：
          feature / name_cn / hint / value / shap / push / text
        push = True 表示该特征推高多头胜算，False 表示压低多头胜算。
        """
        d = self._align(X)
        contrib = np.asarray(self.booster.predict(
            d, num_iteration=self._num_iter(), pred_contrib=True), dtype=np.float64)
        shap = contrib[:, :-1]
        out: List[List[dict]] = []
        for i in range(shap.shape[0]):
            order = np.argsort(-np.abs(shap[i]))[:top_k]
            items = []
            for j in order:
                fname = self.features[j]
                val = d.iloc[i, j]
                items.append({
                    "feature": fname,
                    "name_cn": FEATURE_CN.get(fname, fname),
                    "hint": FEATURE_HINT.get(fname, ""),
                    "value": _jsonable(val),
                    "shap": round(float(shap[i, j]), 4),
                    "push": bool(shap[i, j] > 0),
                    "text": describe_feature(fname, val, float(shap[i, j])),
                })
            out.append(items)
        return out

    def feature_importance(self, importance_type: str = "gain") -> pd.DataFrame:
        imp = self.booster.feature_importance(importance_type=importance_type)
        df = pd.DataFrame({"feature": self.features, importance_type: imp})
        df["name_cn"] = df["feature"].map(lambda f: FEATURE_CN.get(f, f))
        return df.sort_values(importance_type, ascending=False).reset_index(drop=True)

    # ------------------------------------------------------------ 存取
    def save(self, path: str) -> None:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, "wb") as f:
            pickle.dump(self, f, protocol=pickle.HIGHEST_PROTOCOL)

    @staticmethod
    def load(path: str) -> "PALightGBM":
        d = os.path.dirname(os.path.abspath(path))
        if d not in __import__("sys").path:
            __import__("sys").path.insert(0, d)
        with open(path, "rb") as f:
            return pickle.load(f)


def _jsonable(v):
    if isinstance(v, (str, bool)):
        return v
    try:
        fv = float(v)
    except (TypeError, ValueError):
        return str(v)
    if not np.isfinite(fv):
        return None
    return round(fv, 4)


# ============================================================== 中文特征解读
def describe_feature(feature: str, value, shap: float = 0.0) -> str:
    """把一个特征取值渲染成一句价格行为学人话，并标明推高/压低胜算。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return f"{FEATURE_CN.get(feature, feature)}：{value}"
    direction = "推高多头胜算" if shap > 0 else "压低多头胜算"
    f = feature
    if f == "pa_close_pos":
        s = "收在当日最高附近，多方掌握收盘权" if v >= 0.67 else \
            ("收在当日中位，多空拉锯" if v >= 0.34 else "收在当日最低附近，空方掌握收盘权")
        return f"收盘位置强度 {v:.0%}（{s}）→ {direction}"
    if f == "pa_body_atr":
        s = "趋势棒，方向明确" if v >= 0.6 else ("中等实体" if v >= 0.3 else "接近十字星/纺锤线")
        return f"实体厚度 {v:.2f} 倍 ATR（{s}）→ {direction}"
    if f == "pa_upper_shadow":
        s = "上方被明显拒绝，抛压重" if v >= 0.33 else "上方压力有限"
        return f"上影线占振幅 {v:.0%}（{s}）→ {direction}"
    if f == "pa_lower_shadow":
        s = "下方承接明显，Pin Bar 特征" if v >= 0.33 else "下方承接一般"
        return f"下影线占振幅 {v:.0%}（{s}）→ {direction}"
    if f == "pa_inside_bar":
        return f"{'内包棒，多空暂时均衡' if v > 0.5 else '非内包棒'} → {direction}"
    if f == "pa_outside_engulf":
        return f"{'外包吞没棒，一方吞掉另一方成果' if v > 0.5 else '非外包吞没棒'} → {direction}"
    if f == "pa_ft2_bull":
        return f"近 2 日净多头实体 {v:+.2f} 倍 ATR（{'有跟随' if v > 0.15 else '跟随不足' if v > -0.15 else '空头主导'}）→ {direction}"
    if f == "pa_ft3_bull":
        return f"近 3 日净多头实体 {v:+.2f} 倍 ATR（{'跟随持续' if v > 0.15 else '跟随不足' if v > -0.15 else '空头主导'}）→ {direction}"
    if f == "pa_overlap5":
        s = "重叠高，属窄幅震荡 Barb Wire" if v >= 0.55 else ("重叠中等" if v >= 0.35 else "重叠低，通道顺畅")
        return f"近 5 日 K 线重叠率 {v:.0%}（{s}）→ {direction}"
    if f == "pa_bull_bar_count5":
        return f"近 5 日强多头棒 {int(round(v))} 根（{'买盘密集' if v >= 3 else '买盘一般' if v >= 1 else '几乎无强多头棒'}）→ {direction}"
    if f == "pa_ema20_dev_atr":
        s = "站在 20EMA 之上，多头结构" if v > 0 else "跌破 20EMA，空头结构"
        return f"距 20EMA {v:+.2f} 倍 ATR（{s}）→ {direction}"
    if f == "pa_ema20_slope_atr":
        s = "中期趋势向上" if v > 0 else "中期趋势走弱"
        return f"20EMA 斜率 {v:+.2f} 倍 ATR/5日（{s}）→ {direction}"
    if f == "pa_box_break_state":
        s = "站上前 20 日箱体上沿" if v > 0.5 else ("跌破箱体下沿" if v < -0.5 else "仍在箱体内部")
        return f"箱体突破状态：{s} → {direction}"
    if f == "pa_break_fade":
        return f"{'突破后跌回箱体，假突破陷阱' if v > 0.5 else '无突破回落'} → {direction}"
    if f == "pa_wave_slope_decay":
        s = "推动力衰减，楔形/衰竭前兆" if v < 0 else "推动力仍在增强"
        return f"推次斜率衰减 {v:+.3f} ATR/日（{s}）→ {direction}"
    if f == "pa_three_push_wedge":
        s = "三推向上楔形" if v > 0.5 else ("三推向下楔形" if v < -0.5 else "无三推楔形")
        return f"{s} → {direction}"
    if f == "pa_climax_exhaustion":
        s = "恐慌抛售高潮，反转倾向" if v > 0.15 else ("抢购高潮，衰竭倾向" if v < -0.15 else "无明显高潮")
        return f"高潮衰竭度 {v:+.2f}（{s}）→ {direction}"
    if f == "pa_vol_ratio20":
        s = "明显放量" if v >= 1.5 else ("缩量" if v < 0.8 else "量能平稳")
        return f"量能为前 20 日均量 {v:.2f} 倍（{s}）→ {direction}"
    if f == "pa_vol_body_align":
        s = "放量上涨，量价配合" if v > 0.3 else ("放量下跌，派发嫌疑" if v < -0.3 else "量价背离度低")
        return f"量价实体匹配 {v:+.2f}（{s}）→ {direction}"
    if f == "pa_mkt_ema20_state":
        s = "大盘顺风" if v > 0 else "大盘逆风"
        return f"沪深300 相对 20EMA {v:+.2f} 倍 ATR（{s}）→ {direction}"
    return f"{FEATURE_CN.get(f, f)} = {v:.4f} → {direction}"


if __name__ == "__main__":
    panel, frames = build_panel()
    print(f"面板 {panel.shape}，正样本基准率 {panel['label'].mean():.4f}")
    print(panel[FEATURES].describe().T[["mean", "std", "min", "max"]].round(3).to_string())
