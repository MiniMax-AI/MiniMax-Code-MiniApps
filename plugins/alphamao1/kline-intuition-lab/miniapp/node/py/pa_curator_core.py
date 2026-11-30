# -*- coding: utf-8 -*-
"""价格行为学（Al Brooks Price Action）精品关卡筛选、几何画线坐标与 4 帧带教生成器。

核心原则：
1. 4 大实战课题 × 每课题 6 关（3 正 + 3 反）= 24 个 100% 名副其实、结局干净利落的教科书关卡：
   - breakout_follow  箱体突破：真主升 vs 假突破杀猪盘
   - ema20_pullback   强趋势通道：回踩 20EMA 二次上车 vs 破位转势
   - wedge_climax_low 急跌衰竭：三推楔形底反转 vs 盲目抄底接飞刀
   - climax_wedge_top 高位加速：抢购高潮逃顶 vs 强势旗形洗盘（开局默认持仓 70%）
2. 严禁“指鹿为马”：正例必须走出扎实顺向主浪且回撤受控；反例必须走出真实反向杀跌/逼空且不反转创新高。
3. 为赛后「4 帧动态画线回放带教」预生成精确到 barIndex(0..74) 的几何辅助线（drawings）与四层理论讲稿（walkthrough）。
"""
from __future__ import annotations

from typing import Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

from pa_engine import FEATURES, TRAIN_END, PALightGBM, detect_pivots, pivot_legs

PAST_BARS = 60        # 索引 0..59，其中 59 为 T0
FUTURE_BARS = 15      # 索引 60..74，对应 T+1..T+15
T0_IDX = PAST_BARS - 1

MOTIFS: List[dict] = [
    {
        "key": "breakout_follow",
        "cn": "箱体突破 · 真主升 vs 假突破陷阱",
        "short_cn": "箱体突破真伪",
        "cycle": "交易区间突破尝试",
        "skill": "invalid_cut",
        "bullets": ["突破首日仅作假设，次日跟随定真伪", "跌回箱体上沿即触发 80% 区间陷阱法则"],
    },
    {
        "key": "ema20_pullback",
        "cn": "强趋势通道 · 回踩 20EMA vs 破位转势",
        "short_cn": "趋势回踩 20EMA",
        "cycle": "上升趋势通道",
        "skill": "follow_add",
        "bullets": ["上升通道不追高，等回踩 20EMA 二次入场(H2)", "放量阴线击穿均线且反抽受阻则通道终结"],
    },
    {
        "key": "wedge_climax_low",
        "cn": "急跌衰竭 · 楔形底反转 vs 抄底接飞刀",
        "short_cn": "急跌楔形反转",
        "cycle": "抛售高潮 / 三推楔形底",
        "skill": "cycle_read",
        "bullets": ["三推斜率衰减或长下影承接仅可轻仓试探", "跌穿 T0 反转棒最低点说明是下跌中继"],
    },
    {
        "key": "climax_wedge_top",
        "cn": "高位加速 · 抢购高潮逃顶 vs 旗形洗盘",
        "short_cn": "高位高潮逃顶",
        "cycle": "抢购高潮 / 高位分歧",
        "skill": "climax_protect",
        "bullets": ["开局持 70% 获利老仓，练高位分批锁利", "区分放量破低派发与缩量窄旗形空中加油"],
    },
]
MOTIF_MAP = {m["key"]: m for m in MOTIFS}
MOTIF_CN = {m["key"]: m["cn"] for m in MOTIFS}


def r3(x) -> float:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return 0.0
    return round(v, 3) if np.isfinite(v) else 0.0


def candle_sentence(o: float, h: float, l: float, c: float, atr: float) -> str:
    rng = max(h - l, 1e-9)
    body = c - o
    body_atr = abs(body) / max(atr, 1e-9)
    close_pos = (c - l) / rng
    up_sh = (h - max(o, c)) / rng
    low_sh = (min(o, c) - l) / rng

    if body >= 0:
        base = "大阳趋势棒" if body_atr >= 0.85 else ("中阳棒" if body_atr >= 0.40 else "小阳十字星")
    else:
        base = "大阴趋势棒" if body_atr >= 0.85 else ("中阴棒" if body_atr >= 0.40 else "小阴十字星")

    if body_atr < 0.55 and up_sh >= 0.42:
        base = "长上影拒绝棒（流星线）"
    elif body_atr < 0.55 and low_sh >= 0.42:
        base = "长下影承接棒（Pin Bar）"

    pos = (
        "收在最高点附近" if close_pos >= 0.80 else
        "收在上半区" if close_pos >= 0.58 else
        "收在中位犹豫" if close_pos >= 0.42 else
        "收在下半区" if close_pos >= 0.20 else "收在最低点附近"
    )
    extra = []
    if up_sh >= 0.28:
        extra.append(f"上影 {up_sh:.0%}")
    if low_sh >= 0.28:
        extra.append(f"下影 {low_sh:.0%}")
    tail = ("，" + "、".join(extra)) if extra else ""
    return f"{base}（实体 {body_atr:.1f}×ATR，{pos}{tail}）"


def clean_shap_item(t: dict) -> dict:
    """将 SHAP 条目清理为直白易懂的因果短句，去除生硬术语。"""
    raw_text = str(t.get("text", ""))
    clean_desc = raw_text.split("→")[0].strip()
    impact = min(18, max(2, int(round(abs(float(t.get("shap", 0.0))) * 45))))
    return {
        "name_cn": t["name_cn"],
        "feature": t["feature"],
        "shap": round(float(t["shap"]), 4),
        "push": bool(t["push"]),
        "impact_pts": impact if t["push"] else -impact,
        "text": clean_desc,
    }


def fwd_metrics(d: pd.DataFrame, i: int) -> Optional[Dict]:
    if i < PAST_BARS or i + FUTURE_BARS >= len(d):
        return None
    c = d["close"].to_numpy(float)
    h = d["high"].to_numpy(float)
    l = d["low"].to_numpy(float)
    atr = float(d["atr14"].iloc[i])
    if not np.isfinite(atr) or atr <= 0:
        return None
    c0 = float(c[i])
    fut_c = c[i + 1:i + 1 + FUTURE_BARS]
    fut_h = h[i + 1:i + 1 + FUTURE_BARS]
    fut_l = l[i + 1:i + 1 + FUTURE_BARS]
    hi = float(fut_h.max())
    lo = float(fut_l.min())
    return {
        "close0": c0,
        "atr": atr,
        "ret15": float(fut_c[-1] / c0 - 1.0),
        "max_up_pct": float(hi / c0 - 1.0),
        "max_dn_pct": float(lo / c0 - 1.0),  # <= 0 typically
        "max_up_atr": round((hi - c0) / atr, 3),
        "max_dn_atr": round((c0 - lo) / atr, 3),
        "fwd_range_atr": round((hi - lo) / atr, 3),
        "fwd_range_pct": round((hi - lo) / c0, 4),
        "close_chg_15d": round(float(fut_c[-1] / c0 - 1.0), 4),
        "max_high": r3(hi),
        "min_low": r3(lo),
    }


# ============================================================== 四大课题严选扫描
def scan_candidates_for_stock(d: pd.DataFrame, code: str, name: str,
                              strict: bool = True) -> List[dict]:
    cands: List[dict] = []
    n = len(d)
    o = d["open"].to_numpy(float)
    h = d["high"].to_numpy(float)
    l = d["low"].to_numpy(float)
    c = d["close"].to_numpy(float)
    ema = d["ema20"].to_numpy(float)
    atr = d["atr14"].to_numpy(float)
    vol_r = d["pa_vol_ratio20"].to_numpy(float)
    ov5 = d["pa_overlap5"].to_numpy(float)

    for i in range(PAST_BARS, n - FUTURE_BARS):
        fm = fwd_metrics(d, i)
        if not fm:
            continue
        a = fm["atr"]
        c0 = fm["close0"]
        ret15 = fm["ret15"]
        max_up = fm["max_up_pct"]
        max_dn = fm["max_dn_pct"]
        fut_c = c[i + 1:i + 1 + FUTURE_BARS]
        fut_h = h[i + 1:i + 1 + FUTURE_BARS]
        fut_l = l[i + 1:i + 1 + FUTURE_BARS]

        rng = max(h[i] - l[i], 1e-9)
        cpos = (c[i] - l[i]) / rng
        body_a = abs(c[i] - o[i]) / a
        up_sh = (h[i] - max(o[i], c[i])) / rng
        lo_sh = (min(o[i], c[i]) - l[i]) / rng
        vr = float(vol_r[i]) if np.isfinite(vol_r[i]) else 1.0

        # ---------------- 1. 箱体突破真伪 (breakout_follow)
        box_win = 22
        box_hi = float(h[i - box_win:i].max())
        box_lo = float(l[i - box_win:i].min())
        box_h_a = (box_hi - box_lo) / a
        touches = int(np.sum((h[i - box_win:i] >= box_hi - 0.38 * a) | (l[i - box_win:i] <= box_lo + 0.38 * a)))
        if (2.0 <= box_h_a <= 11.0 and c0 > box_hi and c[i] > o[i]
                and body_a >= 0.42 and cpos >= 0.55 and touches >= 3
                and np.isfinite(ov5[i - 1]) and ov5[i - 1] >= 0.28):
            up_min = 0.09 if strict else 0.05
            dn_Lim = -0.065 if strict else -0.04
            if ret15 >= up_min and max_up >= (0.13 if strict else 0.08) and max_dn >= -0.045 and fut_c[:3].min() >= box_hi * 0.988:
                # 找确认棒：T+1~T+4 收盘创新高阳棒
                trig = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] > h[i] and fut_c[k] > o[i + 1 + k]), 1)
                q = 0.5 * min(1.0, body_a / 1.5) + 0.25 * min(1.0, vr / 2.2) + 0.25 * min(1.0, ret15 / 0.22)
                cands.append(_pack(code, name, d, i, "breakout_follow", "success", trig, q, fm, {
                    "box_hi": box_hi, "box_lo": box_lo, "box_win": box_win, "vol_ratio": vr,
                    "body_atr": body_a, "close_pos": cpos,
                }))
            elif ret15 <= dn_Lim and max_dn <= (-0.085 if strict else -0.06) and max_up <= 0.032:
                inval = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] < box_hi), None)
                if inval is not None:
                    q = 0.45 * min(1.0, body_a / 1.4) + 0.25 * min(1.0, vr / 2.0) + 0.30 * min(1.0, abs(ret15) / 0.15)
                    cands.append(_pack(code, name, d, i, "breakout_follow", "failure", inval, q, fm, {
                        "box_hi": box_hi, "box_lo": box_lo, "box_win": box_win, "vol_ratio": vr,
                        "body_atr": body_a, "close_pos": cpos,
                    }))

        # ---------------- 2. 强趋势通道回踩 20EMA (ema20_pullback)
        slope10 = (ema[i] - ema[i - 10]) / a if np.isfinite(ema[i - 10]) else -9.0
        swing_seg_h = h[i - 18:i]
        swing_rel = int(np.argmax(swing_seg_h))
        swing_abs = i - 18 + swing_rel
        swing_hi = float(h[swing_abs])
        if (slope10 > 0.22 and c[i - 8] > ema[i - 8] and swing_abs <= i - 2
                and swing_hi > c0 * 1.015 and -0.35 <= (c0 - ema[i]) / a <= 0.72
                and l[max(i - 2, 0):i + 1].min() <= ema[i] * 1.008
                and cpos >= 0.46 and (c[i] >= o[i] or lo_sh >= 0.28)):
            if ret15 >= (0.095 if strict else 0.055) and max_up >= (0.13 if strict else 0.08) and max_dn >= -0.042 and fut_c[:2].min() >= ema[i] * 0.985:
                trig = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] > max(h[i], h[i - 1])), 1)
                q = 0.45 * min(1.0, slope10 / 1.4) + 0.25 * cpos + 0.30 * min(1.0, ret15 / 0.24)
                cands.append(_pack(code, name, d, i, "ema20_pullback", "success", trig, q, fm, {
                    "box_hi": swing_hi, "box_lo": float(l[i - 20:i + 1].min()),
                    "swing_hi_bar": T0_IDX - (i - swing_abs), "swing_hi": swing_hi,
                    "slope10": slope10, "low_sh": lo_sh, "close_pos": cpos,
                }))
            elif ret15 <= (-0.075 if strict else -0.05) and max_dn <= (-0.095 if strict else -0.07) and max_up <= 0.035:
                inval = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] < min(l[i], ema[i + 1 + k]) and fut_c[k] < o[i + 1 + k]), None)
                if inval is not None:
                    q = 0.40 * min(1.0, slope10 / 1.4) + 0.25 * cpos + 0.35 * min(1.0, abs(ret15) / 0.18)
                    cands.append(_pack(code, name, d, i, "ema20_pullback", "failure", inval, q, fm, {
                        "box_hi": swing_hi, "box_lo": float(l[i - 20:i + 1].min()),
                        "swing_hi_bar": T0_IDX - (i - swing_abs), "swing_hi": swing_hi,
                        "slope10": slope10, "low_sh": lo_sh, "close_pos": cpos,
                    }))

        # ---------------- 3. 急跌衰竭：楔形底/抛售高潮反转 (wedge_climax_low)
        peak25_rel = int(np.argmax(h[i - 25:i]))
        peak25_abs = i - 25 + peak25_rel
        peak25 = float(h[peak25_abs])
        drop25 = c0 / max(peak25, 1e-9) - 1.0
        low20 = float(l[i - 19:i + 1].min())
        rev_bar = (c[i] > o[i] and cpos >= 0.58 and body_a >= 0.42) or (lo_sh >= 0.36 and cpos >= 0.48)
        if drop25 <= -0.10 and l[i] <= low20 + 0.40 * a and rev_bar:
            if ret15 >= (0.070 if strict else 0.045) and max_up >= (0.10 if strict else 0.07) and fut_l.min() >= l[i] * 0.985:
                trig = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] > h[i]), 1)
                q = 0.35 * min(1.0, abs(drop25) / 0.22) + 0.30 * cpos + 0.35 * min(1.0, ret15 / 0.16)
                cands.append(_pack(code, name, d, i, "wedge_climax_low", "success", trig, q, fm, {
                    "box_hi": peak25, "box_lo": float(l[i]),
                    "peak_bar": T0_IDX - (i - peak25_abs), "peak_price": peak25,
                    "drop25": drop25, "low_sh": lo_sh, "body_atr": body_a, "vol_ratio": vr,
                }))
            elif ret15 <= (-0.075 if strict else -0.05) and max_dn <= (-0.10 if strict else -0.07) and max_up <= 0.032:
                inval = next((k + 1 for k in range(min(6, FUTURE_BARS)) if fut_c[k] < l[i]), None)
                if inval is not None:
                    q = 0.35 * min(1.0, abs(drop25) / 0.22) + 0.30 * cpos + 0.35 * min(1.0, abs(ret15) / 0.16)
                    cands.append(_pack(code, name, d, i, "wedge_climax_low", "failure", inval, q, fm, {
                        "box_hi": peak25, "box_lo": float(l[i]),
                        "peak_bar": T0_IDX - (i - peak25_abs), "peak_price": peak25,
                        "drop25": drop25, "low_sh": lo_sh, "body_atr": body_a, "vol_ratio": vr,
                    }))

        # ---------------- 4. 高位加速：抢购高潮逃顶 vs 强势旗形洗盘 (climax_wedge_top)
        base25_rel = int(np.argmin(l[i - 28:i - 3]))
        base25_abs = i - 28 + base25_rel
        base25 = float(l[base25_abs])
        gain25 = c0 / max(base25, 1e-9) - 1.0
        hi20 = float(h[i - 19:i + 1].max())
        top_signal = h[i] >= hi20 * 0.98 and (up_sh >= 0.24 or (c[i] < o[i] and body_a >= 0.4) or vr >= 1.45)
        if gain25 >= 0.15 and top_signal:
            # 正例（success）：见顶派发成立，股价真大跌，应当逃顶锁利
            if ret15 <= (-0.075 if strict else -0.05) and max_dn <= (-0.105 if strict else -0.075) and max_up <= 0.035:
                trig = next((k + 1 for k in range(min(5, FUTURE_BARS)) if fut_c[k] < l[i] and fut_c[k] < o[i + 1 + k]), None)
                if trig is not None:
                    q = 0.35 * min(1.0, gain25 / 0.35) + 0.25 * min(1.0, vr / 2.2) + 0.40 * min(1.0, abs(ret15) / 0.18)
                    cands.append(_pack(code, name, d, i, "climax_wedge_top", "success", trig, q, fm, {
                        "box_hi": float(h[i]), "box_lo": base25,
                        "base_bar": T0_IDX - (i - base25_abs), "base_price": base25,
                        "gain25": gain25, "up_sh": up_sh, "vol_ratio": vr,
                    }))
            # 反例（failure）：高位分歧实为强势窄幅洗盘，随后二次突破大涨
            elif ret15 >= (0.10 if strict else 0.06) and max_up >= (0.145 if strict else 0.09) and max_dn >= -0.048:
                inval = next((k + 1 for k in range(min(6, FUTURE_BARS)) if fut_c[k] > h[i]), 2)
                q = 0.35 * min(1.0, gain25 / 0.35) + 0.25 * min(1.0, vr / 2.2) + 0.40 * min(1.0, ret15 / 0.22)
                cands.append(_pack(code, name, d, i, "climax_wedge_top", "failure", inval, q, fm, {
                    "box_hi": float(h[i]), "box_lo": base25,
                    "base_bar": T0_IDX - (i - base25_abs), "base_price": base25,
                    "gain25": gain25, "up_sh": up_sh, "vol_ratio": vr,
                }))

    return cands


def _pack(code: str, name: str, d: pd.DataFrame, i: int, motif: str, outcome: str,
          trig_offset: int, quality: float, fm: dict, extra: dict) -> dict:
    return {
        "code": code,
        "name": name,
        "bar_index": int(i),
        "date": d["date"].iloc[i].strftime("%Y-%m-%d"),
        "motif": motif,
        "outcome": outcome,
        "trig_offset": int(trig_offset),
        "quality": round(float(quality), 4),
        "fwd": fm,
        "extra": extra,
    }


# ============================================================== 几何画线与 4 帧带教剧本生成
def build_drawings_and_walkthrough(c: dict, past: pd.DataFrame, daily: List[dict]) -> Tuple[dict, dict, dict, str, str]:
    motif = c["motif"]
    outcome = c["outcome"]
    trig = c["trig_offset"]
    ex = c["extra"]
    fm = c["fwd"]
    c0 = fm["close0"]
    ret15_pct = fm["ret15"] * 100.0
    trig_bar = T0_IDX + trig
    trig_d = daily[trig]
    t0_d = daily[0]

    past_h = past["high"].to_numpy(float)
    past_l = past["low"].to_numpy(float)

    lines: List[dict] = []
    markers: List[dict] = []

    if motif == "breakout_follow":
        box_hi = r3(ex["box_hi"])
        box_lo = r3(ex["box_lo"])
        lines.append({
            "id": "box_top", "label": f"箱体上沿阻力 {box_hi:.2f}",
            "color": "#D9383A", "style": "dashed", "width": 2, "step": 1,
            "points": [{"barIndex": 37, "price": box_hi}, {"barIndex": 74, "price": box_hi}],
        })
        lines.append({
            "id": "box_bot", "label": f"箱体下沿支撑 {box_lo:.2f}",
            "color": "#0FA070", "style": "dashed", "width": 1, "step": 1,
            "points": [{"barIndex": 37, "price": box_lo}, {"barIndex": 74, "price": box_lo}],
        })
        markers.append({"barIndex": T0_IDX, "pos": "belowBar", "color": "#B08125", "shape": "circle", "text": "① T0 突破尝试", "step": 1})
        if outcome == "success":
            markers.append({"barIndex": trig_bar, "pos": "belowBar", "color": "#2C48CE", "shape": "arrowUp", "text": f"② T+{trig} 跟随确认", "step": 2})
            setup_text = f"前 22 日形成 {box_lo:.2f}~{box_hi:.2f} 横盘交易区间，T0 放量 {ex['vol_ratio']:.1f} 倍收大阳棒站上箱体上沿 {box_hi:.2f}。"
            confirm_rule = f"T+1~T+3 收盘守稳箱体上沿 {box_hi:.2f} 之上并突破 T0 高点（有效多头跟随）"
            invalidate_rule = f"收盘重新跌回箱体上沿 {box_hi:.2f} 下方（80% 区间假突破陷阱）"
            f1_title = "战场定性：横盘交易区间上沿的突破尝试"
            f1_body = (
                f"前 20 多个交易日股价在 {box_lo:.2f}～{box_hi:.2f} 之间反复拉锯，属于典型的【交易区间（Trading Range）】。"
                f"Al Brooks 核心铁律：区间内大多数突破尝试容易失败，因此 T0 虽然放量 {ex['vol_ratio']:.1f} 倍收在区间上方，此时它只代表“多头提出突破假设”，绝不能一把梭哈，必须看接下来两天的跟随反馈。"
            )
            f2_title = f"胜负手定格：T+{trig} 走出强力多头跟随棒，真突破成立"
            f2_body = (
                f"关键验证出现在 T+1～T+{trig}：空头未能把价格砸回箱体红线（{box_hi:.2f}）下方，反而在 T+{trig} 收出 {trig_d['candle']} 继续向上推高！"
                f"这说明箱体上方的追买盘真实有效，市场周期正式从【交易区间】切换为【多头突破主升段】（15 日最终大涨 {ret15_pct:+.1f}%），T+{trig} 正是从试探仓顺势加到重仓的标准右侧节点。"
            )
            takeaway = "遇到箱体突破：T0 先下 30%~40% 底仓试探，一旦 T+1/T+2 守稳前高红线并走出阳线跟随，果断顺势推高仓位吃满主升段。"
        else:
            markers.append({"barIndex": trig_bar, "pos": "aboveBar", "color": "#D9383A", "shape": "arrowDown", "text": f"② T+{trig} 跌回箱体·证伪", "step": 2})
            setup_text = f"前 22 日在 {box_lo:.2f}~{box_hi:.2f} 区间横盘，T0 放量 {ex['vol_ratio']:.1f} 倍突破上沿 {box_hi:.2f}，表面气势极强。"
            confirm_rule = f"突破后站稳箱体上沿 {box_hi:.2f} 且继续收阳创新高"
            invalidate_rule = f"收盘跌回箱体上沿 {box_hi:.2f} 内部（确认假突破多头陷阱）"
            f1_title = "战场定性：宽幅交易区间上沿 · 警惕 80% 突破失败法则"
            f1_body = (
                f"裸看 T0 那根放量 {ex['vol_ratio']:.1f} 倍的大阳线极易让人热血上头满仓追涨；但拉宽视角看前 60 根结构，股价一直困在 {box_lo:.2f}～{box_hi:.2f} 的震荡箱体里。"
                f"Al Brooks 反复强调【交易区间 80% 突破失败法则】：主力常在区间上沿拉大阳诱多，没有次日跟随棒验证前，这根阳线随时可能变成多头坟墓。"
            )
            f2_title = f"胜负手定格：T+{trig} 阴棒跌回箱体红线下方，杀猪盘实锤"
            f2_body = (
                f"生死转折就在 T+{trig}：市场完全没有给出多头跟随，反而收出 {trig_d['candle']}，收盘价一举砸穿箱体上沿 {box_hi:.2f} 重新跌回箱体内部！"
                f"在价格行为学里这叫【突破失败（Failed Breakout）】——T0 追进去的多头全线被套，其止损盘随后引发连环下跌（15 日累计杀跌 {ret15_pct:+.1f}%）。T+{trig} 收盘必须无条件砍仓离场！"
            )
            takeaway = "专治假突破被套：永远不要在突破首日满仓赌命；一旦次日或第三日实体阴线收回到箱体上沿下方，证明看多前提彻底破灭，当天立刻清仓保命。"

    elif motif == "ema20_pullback":
        sw_bar = max(25, min(56, int(ex["swing_hi_bar"])))
        sw_hi = r3(ex["swing_hi"])
        low0 = r3(t0_d["low"])
        base_bar = max(15, sw_bar - 16)
        base_lo = r3(float(past_l[base_bar]))
        lines.append({
            "id": "up_leg", "label": "前段多头主升脉冲",
            "color": "#2C48CE", "style": "solid", "width": 2, "step": 1,
            "points": [{"barIndex": base_bar, "price": base_lo}, {"barIndex": sw_bar, "price": sw_hi}],
        })
        lines.append({
            "id": "pb_leg", "label": "回踩 20EMA 均线",
            "color": "#B08125", "style": "dashed", "width": 2, "step": 1,
            "points": [{"barIndex": sw_bar, "price": sw_hi}, {"barIndex": T0_IDX, "price": low0}],
        })
        lines.append({
            "id": "def_low", "label": f"回踩防守底 {low0:.2f}",
            "color": "#D9383A", "style": "dashed", "width": 1, "step": 2,
            "points": [{"barIndex": T0_IDX - 2, "price": low0}, {"barIndex": 74, "price": low0}],
        })
        markers.append({"barIndex": T0_IDX, "pos": "belowBar", "color": "#B08125", "shape": "circle", "text": "① T0 回踩20EMA", "step": 1})
        if outcome == "success":
            markers.append({"barIndex": trig_bar, "pos": "belowBar", "color": "#2C48CE", "shape": "arrowUp", "text": f"② T+{trig} H2顺势确认", "step": 2})
            setup_text = f"20EMA 稳健向上倾斜，股价自前高 {sw_hi:.2f} 缩量回踩至 20EMA 附近企稳收出承接信号。"
            confirm_rule = "站稳 20EMA 且阳线向上突破前棒高点（High 2 二次顺势入场确认）"
            invalidate_rule = f"放量阴线收盘跌穿 20EMA 与 T0 防守底 {low0:.2f}"
            f1_title = "战场定性：清晰上升通道中的 20EMA 动态支撑测试"
            f1_body = (
                f"前段走势高低点依次抬高，蓝色 20EMA 均线持续向上倾斜，属于高胜率的【多头趋势通道（Bull Channel）】。"
                f"在上升通道里追涨前高（{sw_hi:.2f}）极易挨洗盘，而耐心等价格回落触碰 20EMA 价值中枢（T0 出现企稳承接），正是交易员方程里胜率与盈亏比双优的顺势狙击位。"
            )
            f2_title = f"胜负手定格：T+{trig} 向上突破前棒高点（High 2），主升浪重启"
            f2_body = (
                f"T+{trig} 收出 {trig_d['candle']}，干净利落地站稳 20EMA 并向上吞掉回调高点——空头打压彻底宣告失败（Al Brooks 经典的 High 2 顺势买点）！"
                f"随后趋势恢复主升惯性，一路攻破前高直奔 {fm['max_high']:.2f}（15 日大涨 {ret15_pct:+.1f}%）。在此结构下最忌涨一点就早早卖飞。"
            )
            takeaway = "上升趋势通道黄金纪律：不在远离均线处追高，专等回踩 20EMA 企稳试仓；一旦走出突破前棒高点的确认阳棒（H2），大胆重仓顺势拿住波段。"
        else:
            markers.append({"barIndex": trig_bar, "pos": "aboveBar", "color": "#D9383A", "shape": "arrowDown", "text": f"② T+{trig} 击穿均线·转空", "step": 2})
            setup_text = f"前期处于 20EMA 上升通道，自 {sw_hi:.2f} 回调至 20EMA 附近看似企稳，实则多头承接暗中衰竭。"
            confirm_rule = "在 20EMA 处迅速收阳突破前一日高点恢复升势"
            invalidate_rule = f"实体阴线收盘跌穿 20EMA 与 T0 低点 {low0:.2f}（通道失守转势）"
            f1_title = "战场定性：上升通道回踩测试 · 20EMA 是多头最后防线"
            f1_body = (
                f"虽然前期 20EMA 向上倾斜看似多头通道完好，但任何上升趋势终有终结的一天。"
                f"在 20EMA 附近做多，本质是在赌“机构买盘仍会在均线处护盘”；因此必须把 T0 信号棒低点（{low0:.2f}）和 20EMA 设为铁血止损线，绝不能无底线死扛。"
            )
            f2_title = f"胜负手定格：T+{trig} 实体阴棒击穿 20EMA 与防守底，趋势反转"
            f2_body = (
                f"危险信号在 T+{trig} 爆发：股价非但没有向上走出 High 2 确认，反而以 {trig_d['candle']} 直接砸穿 20EMA 与 {low0:.2f} 防守红线！"
                f"均线从支撑变成头顶压力，上升通道正式瓦解并演变为多杀多单边下跌（15 日重挫 {ret15_pct:+.1f}%）。认出破位棒果断离场才能躲过深渊。"
            )
            takeaway = "均线回踩不是免死金牌：回踩 20EMA 买入后若迟迟不创新高，反而出现放量阴线收盘跌穿均线与信号棒低点，说明通道已坏，必须第一时间止损。"

    elif motif == "wedge_climax_low":
        pk_bar = max(18, min(52, int(ex["peak_bar"])))
        pk_price = r3(ex["peak_price"])
        low0 = r3(t0_d["low"])
        hi0 = r3(t0_d["high"])
        lines.append({
            "id": "dn_slope", "label": f"前期急跌斜线 ({ex['drop25']*100:.0f}%)",
            "color": "#0FA070", "style": "dashed", "width": 2, "step": 1,
            "points": [{"barIndex": pk_bar, "price": pk_price}, {"barIndex": T0_IDX, "price": low0}],
        })
        lines.append({
            "id": "life_low", "label": f"T0 反转生死底 {low0:.2f}",
            "color": "#D9383A", "style": "solid", "width": 2, "step": 2,
            "points": [{"barIndex": T0_IDX - 2, "price": low0}, {"barIndex": 74, "price": low0}],
        })
        markers.append({"barIndex": T0_IDX, "pos": "belowBar", "color": "#B08125", "shape": "circle", "text": "① T0 衰竭止跌棒", "step": 1})
        if outcome == "success":
            markers.append({"barIndex": trig_bar, "pos": "belowBar", "color": "#2C48CE", "shape": "arrowUp", "text": f"② T+{trig} 站上高点确认", "step": 2})
            setup_text = f"自阶段高点 {pk_price:.2f} 连续急跌 {abs(ex['drop25'])*100:.1f}% 后，T0 在低位收出强力下影/阳线承接棒。"
            confirm_rule = f"后续 K 线守住 T0 最低点 {low0:.2f} 且阳线向上站上 T0 高点 {hi0:.2f}"
            invalidate_rule = f"收盘跌破 T0 最低点 {low0:.2f}（抄底失败，沦为下跌中继）"
            f1_title = "战场定性：恐慌抛售高潮 / 楔形衰竭末端的左侧反转信号"
            f1_body = (
                f"股价在过去二十多天累计重挫 {abs(ex['drop25'])*100:.1f}%，远离 20EMA 均线，属于典型的【抛售高潮（Sell Climax）/ 空头动能透支】。"
                f"T0 出现底部承接棒，意味着空头集中回补、抄底资金进场；但逆势摸底初始胜率不高，标准动作是先用 20%～30% 轻仓试探，把 T0 最低点 {low0:.2f} 作为绝对防守线。"
            )
            f2_title = f"胜负手定格：T+{trig} 站上反转棒高点，空头回补推动波段反转"
            f2_body = (
                f"随后走势稳稳守住 {low0:.2f} 铁底未破，并在 T+{trig} 以 {trig_d['candle']} 向上突破 T0 高点确认买盘延续，向 20EMA 均线磁力位发起均值回归反攻（15 日反弹 {ret15_pct:+.1f}%）。"
                f"在 T+{trig} 右侧确认后再补足仓位，既避开了盲目重仓接飞刀的风险，又稳稳吃到了反转波段。"
            )
            takeaway = "底部反转右侧法则：急跌后的第一根止跌阳线只下轻仓试探，必须等后续阳线站上该信号棒高点、且低点不破时，再分批加仓吃均值回归。"
        else:
            markers.append({"barIndex": trig_bar, "pos": "aboveBar", "color": "#D9383A", "shape": "arrowDown", "text": f"② T+{trig} 破底·下跌中继", "step": 2})
            setup_text = f"连续急跌 {abs(ex['drop25'])*100:.1f}% 后 T0 出现低位阳线/下影反弹，极易诱使散户误判“见底”而重仓抄底。"
            confirm_rule = f"守住 T0 低点 {low0:.2f} 并持续收阳重返 20EMA"
            invalidate_rule = f"收盘跌穿 T0 反转棒最低点 {low0:.2f}（确认为下跌中继飞刀）"
            f1_title = "战场定性：空头强趋势中的单棒反弹 · 散户最容易阵亡的“猜底陷阱”"
            f1_body = (
                f"面对连续暴跌 {abs(ex['drop25'])*100:.1f}% 后的第一根好看阳线/下影线，人性本能总想“抄在最低点一把翻身”。"
                f"但 Al Brooks 警告：在陡峭空头通道里，80% 的首次企稳信号只是空头获利平仓造成的技术性反抽（Bear Flag 下跌旗形），绝非真正见底！"
            )
            f2_title = f"胜负手定格：T+{trig} 阴线直接砸穿 T0 生死底 {low0:.2f}，新一轮杀跌开启"
            f2_body = (
                f"仅仅到了 T+{trig}，空头再度发力收出 {trig_d['candle']}，收盘直接击穿 T0 最低点红线（{low0:.2f}）！"
                f"抄底盘瞬间全军覆没，行情确认为残酷的【下跌中继】，随后继续深跌至 {fm['min_low']:.2f}（15 日再跌 {ret15_pct:+.1f}%）。破底那一刻不砍仓就会深套。"
            )
            takeaway = "保命铁律：永远敬畏空头趋势！逆势试探抄底时，T0 信号棒最低点就是唯一生命线——一旦收盘跌破该低点，说明底是假的，无条件清仓走人。"

    else:  # climax_wedge_top
        bs_bar = max(18, min(50, int(ex["base_bar"])))
        bs_price = r3(ex["base_price"])
        hi0 = r3(t0_d["high"])
        low0 = r3(t0_d["low"])
        lines.append({
            "id": "climax_run", "label": f"前期急涨波段 (+{ex['gain25']*100:.0f}%)",
            "color": "#D9383A", "style": "dashed", "width": 2, "step": 1,
            "points": [{"barIndex": bs_bar, "price": bs_price}, {"barIndex": T0_IDX, "price": hi0}],
        })
        lines.append({
            "id": "top_hi", "label": f"T0 高点（续涨突破位 {hi0:.2f}）",
            "color": "#2C48CE", "style": "dashed", "width": 1, "step": 2,
            "points": [{"barIndex": T0_IDX - 2, "price": hi0}, {"barIndex": 74, "price": hi0}],
        })
        lines.append({
            "id": "top_lo", "label": f"T0 低点（派发破位线 {low0:.2f}）",
            "color": "#0FA070", "style": "solid", "width": 2, "step": 2,
            "points": [{"barIndex": T0_IDX - 2, "price": low0}, {"barIndex": 74, "price": low0}],
        })
        markers.append({"barIndex": T0_IDX, "pos": "aboveBar", "color": "#B08125", "shape": "circle", "text": "① T0 高位巨震分歧", "step": 1})
        if outcome == "success":
            markers.append({"barIndex": trig_bar, "pos": "aboveBar", "color": "#0FA070", "shape": "arrowDown", "text": f"② T+{trig} 破颈线·派发确认", "step": 2})
            setup_text = f"近 25 日暴涨 +{ex['gain25']*100:.1f}% 极度远离 20EMA，T0 在高位爆出 {ex['vol_ratio']:.1f} 倍量能与分歧影线（开局持有 70% 获利老仓）。"
            confirm_rule = f"阴线收盘跌破 T0 高潮棒低点 {low0:.2f}（见顶派发确认，应果断逃顶清仓）"
            invalidate_rule = f"缩量守住 {low0:.2f} 并放量向上突破 T0 高点 {hi0:.2f}（强势洗盘续涨）"
            f1_title = "战场定性：多头抢购高潮（Buy Climax）· 获利盘随时踩踏兑现"
            f1_body = (
                f"本关开局你手握 70% 丰厚获利老仓。股价短期狂飙 +{ex['gain25']*100:.1f}% 后远远甩开蓝色 20EMA，T0 出现巨量上影/高位滞涨——在 Al Brooks 体系中这叫【抢购高潮衰竭】。"
                f"此时最后一批散户正在疯狂追高，而机构主力开始借流动性分批派发。最佳策略是先减仓锁住部分利润，紧盯 T0 低点 {low0:.2f} 得失。"
            )
            f2_title = f"胜负手定格：T+{trig} 阴棒击穿 T0 低点 {low0:.2f}，顶部派发瀑布开启"
            f2_body = (
                f"T+{trig} 收出 {trig_d['candle']}，直接跌穿高潮棒低点防线（{low0:.2f}），宣告高位买盘枯竭、空头正式接管！"
                f"随后股价一路回撤至 {fm['min_low']:.2f}（15 日下跌 {ret15_pct:+.1f}%）。在 T0～T+{trig} 及时分批减至空仓，就能完美保住前期胜利果实，拒绝满仓坐电梯。"
            )
            takeaway = "高位持仓锁利铁律：大涨远离 20EMA 后出现放量长上影或高位巨震，先减仓 30%~40% 落袋；一旦次日跌破该分歧棒最低点，清掉剩余仓位果断逃顶。"
        else:
            markers.append({"barIndex": trig_bar, "pos": "belowBar", "color": "#2C48CE", "shape": "arrowUp", "text": f"② T+{trig} 突破高点·空中加油", "step": 2})
            setup_text = f"前期大涨 +{ex['gain25']*100:.1f}% 后 T0 出现高位放量震荡，看似见顶吓人，实则主力换手洗盘（开局持有 70% 老仓）。"
            confirm_rule = f"跌破 T0 低点 {low0:.2f} 且连续收阴走弱（真见顶）"
            invalidate_rule = f"回调守住防守位并向上收阳突破 T0 高点 {hi0:.2f}（强势旗形二波主升）"
            f1_title = "战场定性：高位巨震分歧 · 是真见顶还是“强势窄旗形”洗盘？"
            f1_body = (
                f"很多交易者一看到高位上影线或阴线就吓得一键清仓，结果卖完就踏空翻倍二波主升！"
                f"价格行为学区分“真见顶”与“空中加油”的唯一客观标准：看空头能不能打出连续阴线跌穿关键低点（{low0:.2f}）！只要低点不破且窄幅横住，就属于多头极强势的【高位旗形（High Tight Flag）】。"
            )
            f2_title = f"胜负手定格：低点稳守不破，T+{trig} 反包突破 {hi0:.2f} 开启二波暴涨"
            f2_body = (
                f"看盘中演化：T0 分歧后空头根本砸不动价格，紧接着在 T+{trig} 收出 {trig_d['candle']} 一举突破 T0 高点（{hi0:.2f}）！"
                f"洗盘结束，二波主升浪直接拉爆至 {fm['max_high']:.2f}（15 日再涨 {ret15_pct:+.1f}%）！即便 T0 谨慎减了小半仓，看到 T+{trig} 反包突破也应果断拿稳或接回仓位。"
            )
            takeaway = "防卖飞大牛股精髓：高位出现首根分歧棒最多减部分仓位观察，只要未跌破分歧棒低点就不算见顶；若随后阳线反包突破该棒最高点，正是二波主升启动信号！"

    drawings = {"lines": lines, "markers": markers}
    setup_obj = {
        "text": setup_text,
        "confirm_rule": confirm_rule,
        "invalidate_rule": invalidate_rule,
    }
    walkthrough = {
        "cycle_tag": MOTIF_MAP[motif]["cycle"],
        "skill_key": MOTIF_MAP[motif]["skill"],
        "frame1": {
            "title": f1_title,
            "body": f1_body,
            "focus_range": [18, 60],
            "theory_key": "cycle" if motif in ("breakout_follow", "ema20_pullback") else "bars",
        },
        "frame2": {
            "title": f2_title,
            "body": f2_body,
            "focus_range": [36, 74],
            "key_day_index": trig,
            "key_bar_index": trig_bar,
            "confirm_rule": confirm_rule,
            "invalidate_rule": invalidate_rule,
            "theory_key": "follow",
        },
        "frame4": {
            "skill_key": MOTIF_MAP[motif]["skill"],
            "takeaway": takeaway,
            "theory_key": "equation",
        },
    }

    # 兼容 key_bars 字段（供问 Agent 文本组装与旧接口无缝使用）
    verdict = "原假设确认成立" if outcome == "success" else (
        "反例：强势洗盘后突破续涨" if motif == "climax_wedge_top" else "原假设被证伪失效"
    )
    key_bars = {
        "setup": {
            "day": "T0",
            "date": t0_d["date"],
            "candle": t0_d["candle"],
            "signal": setup_text,
            "hypothesis": f1_title,
            "verdict": "T0 提出初始交易假设，等待后续 K 线确认或证伪",
            "bullish_edge_score": t0_d["bullish_edge_score"],
            "ai_position_pct": t0_d["ai_position_pct"],
        },
        "pivots": [
            {
                "day": f"T+{trig}",
                "date": trig_d["date"],
                "candle": trig_d["candle"],
                "signal": f2_title,
                "verdict": verdict,
                "change_from_t0_pct": trig_d["change_from_t0_pct"],
                "bullish_edge_score": trig_d["bullish_edge_score"],
                "ai_position_pct": trig_d["ai_position_pct"],
            }
        ],
        "summary": f"15 个交易日收盘累计 {ret15_pct:+.1f}%（期间最高 {fm['max_up_pct']*100:+.1f}% / 最低 {fm['max_dn_pct']*100:+.1f}%）。",
        "confirm_rule": confirm_rule,
        "invalidate_rule": invalidate_rule,
    }
    return drawings, walkthrough, setup_obj, key_bars, takeaway


OUTCOME_CN = {
    ("breakout_follow", "success"): "真突破主升：站稳箱体上沿持续跟随",
    ("breakout_follow", "failure"): "假突破陷阱：无跟随大阴跌回箱体",
    ("ema20_pullback", "success"): "顺势起飞：回踩 20EMA 走出 H2 确认",
    ("ema20_pullback", "failure"): "通道失守：放量阴棒击穿 20EMA 转空",
    ("wedge_climax_low", "success"): "底部反转成立：守住 T0 低点反攻",
    ("wedge_climax_low", "failure"): "抄底接飞刀：跌穿 T0 低点沦为下跌中继",
    ("climax_wedge_top", "success"): "见顶派发成立：跌破高潮棒低点大回撤",
    ("climax_wedge_top", "failure"): "强势旗形洗盘：守稳低点突破开启二波主升",
}

THESIS = {
    ("breakout_follow", "success"): "箱体突破首日试探，确认跟随棒后顺势重仓吃主升。",
    ("breakout_follow", "failure"): "识破区间突破无跟随的多头陷阱，跌回箱体果断清仓躲大跌。",
    ("ema20_pullback", "success"): "上升趋势通道回踩 20EMA 企稳，借 High 2 确认棒顺势做多。",
    ("ema20_pullback", "failure"): "回踩 20EMA 未能企稳反遭放量击穿，及时止损规避趋势反转。",
    ("wedge_climax_low", "success"): "急跌抛售衰竭后低位承接，确认突破 T0 高点吃均值回归。",
    ("wedge_climax_low", "failure"): "急跌反抽后跌破 T0 生死低点，识破下跌中继拒绝死扛。",
    ("climax_wedge_top", "success"): "高位抢购高潮后跌破分歧棒低点，果断清掉 70% 老仓锁住利润。",
    ("climax_wedge_top", "failure"): "高位分歧未破防守底反包创新高，识别强势旗形避免过早卖飞。",
}


def assemble_level(c: dict, d: pd.DataFrame, model: PALightGBM) -> dict:
    i = c["bar_index"]
    code, name = c["code"], c["name"]
    fm = c["fwd"]
    atr = fm["atr"]
    close0 = fm["close0"]
    motif = c["motif"]
    outcome = c["outcome"]

    past = d.iloc[i - PAST_BARS + 1:i + 1]
    future = d.iloc[i + 1:i + 1 + FUTURE_BARS]
    span = d.iloc[i:i + 1 + FUTURE_BARS]

    X = span[FEATURES].astype(float).reset_index(drop=True)
    sc = model.score(X)
    ex = model.explain(X, top_k=4)

    daily = []
    for k in range(len(span)):
        r = span.iloc[k]
        day = "T0" if k == 0 else f"T+{k}"
        clean_top = [clean_shap_item(t) for t in ex[k][:3]]
        daily.append({
            "day": day,
            "date": r["date"].strftime("%Y-%m-%d"),
            "open": r3(r["open"]), "high": r3(r["high"]),
            "low": r3(r["low"]), "close": r3(r["close"]),
            "volume": int(r["volume"]),
            "ema20": r3(r["ema20"]),
            "change_from_t0_pct": round(float(r["close"]) / close0 - 1, 4),
            "bullish_edge_score": int(sc["score"].iloc[k]),
            "hist_win_rate": round(float(sc["hist_win_rate"].iloc[k]), 4),
            "base_win_rate": round(float(model.base_rate), 4),
            "ai_position_pct": int(sc["target_position_pct"].iloc[k]),
            "candle": candle_sentence(r["open"], r["high"], r["low"], r["close"], atr),
            "top3_shap": clean_top,
        })

    drawings, walkthrough, setup_obj, key_bars, takeaway = build_drawings_and_walkthrough(c, past, daily)
    seg = "训练段" if d["date"].iloc[i] <= pd.Timestamp(TRAIN_END) else "样本外测试段"
    init_pos = 70 if motif == "climax_wedge_top" else 0

    return {
        "id": f"{code}|{c['date']}|{motif}",
        "code": code,
        "name": name,
        "date": c["date"],
        "year": int(d["date"].iloc[i].year),
        "segment": seg,
        "motif": motif,
        "motif_cn": MOTIF_CN[motif],
        "outcome": outcome,
        "outcome_cn": OUTCOME_CN[(motif, outcome)],
        "thesis": THESIS[(motif, outcome)],
        "initial_position_pct": init_pos,
        "initial_position_note": (
            "高位逃顶特训局：开局默认持有 70% 获利老仓（T0 当日即可减仓或清仓）"
            if motif == "climax_wedge_top"
            else "开局 0% 空仓起步，由你在 T0 信号棒处自主决定建仓比例"
        ),
        "teaching_note": takeaway,
        "atr": r3(atr),
        "close0": r3(close0),
        "levels": {
            "box_high": r3(c["extra"].get("box_hi")),
            "box_low": r3(c["extra"].get("box_lo")),
            "ema20_t0": r3(d["ema20"].iloc[i]),
            "support_20d": r3(d["low"].iloc[i - 19:i + 1].min()),
            "resistance_20d": r3(d["high"].iloc[i - 19:i + 1].max()),
            "support_60d": r3(d["low"].iloc[i - 59:i + 1].min()),
            "resistance_60d": r3(d["high"].iloc[i - 59:i + 1].max()),
        },
        "forward": fm,
        "quality": {
            "score": c["quality"],
            "structure_score": c["quality"],
            "range_atr": fm["fwd_range_atr"],
            "range_pct": fm["fwd_range_pct"],
        },
        "setup": setup_obj,
        "drawings": drawings,
        "walkthrough": walkthrough,
        "past": {
            "dates": [x.strftime("%Y-%m-%d") for x in past["date"]],
            "o": [r3(v) for v in past["open"]],
            "h": [r3(v) for v in past["high"]],
            "l": [r3(v) for v in past["low"]],
            "c": [r3(v) for v in past["close"]],
            "v": [int(v) for v in past["volume"]],
            "ema20": [r3(v) for v in past["ema20"]],
        },
        "future": {
            "dates": [x.strftime("%Y-%m-%d") for x in future["date"]],
            "o": [r3(v) for v in future["open"]],
            "h": [r3(v) for v in future["high"]],
            "l": [r3(v) for v in future["low"]],
            "c": [r3(v) for v in future["close"]],
            "v": [int(v) for v in future["volume"]],
            "ema20": [r3(v) for v in future["ema20"]],
        },
        "daily": daily,
        "key_bars": key_bars,
    }
