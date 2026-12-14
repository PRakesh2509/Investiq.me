from __future__ import annotations

from datetime import datetime
import math
from typing import Any, Optional
from zoneinfo import ZoneInfo

from app.models.schemas import BsmGreeksResult, OptionContractQuote, OptionType

IST = ZoneInfo("Asia/Kolkata")
GEEK_SCORE_VERSION = "GEEK_SCORE_v1.0"

DEFAULT_GEEK_SCORE_WEIGHTS: dict[str, float] = {
    "market_trend": 0.20,
    "options_chain": 0.20,
    "greeks_exposure": 0.20,
    "implied_volatility": 0.15,
    "technical_confirmation": 0.15,
    "liquidity_execution": 0.10,
}


def _clamp(val: float, lo: float = 0.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, float(val)))


def classify_geek_score(score: Optional[float]) -> str:
    if score is None or not math.isfinite(score):
        return "NOT ASSESSED – INSUFFICIENT DATA"
    if score >= 90.0:
        return "Exceptional Setup"
    if score >= 80.0:
        return "Very Strong"
    if score >= 70.0:
        return "Strong"
    if score >= 60.0:
        return "Moderate"
    if score >= 50.0:
        return "Weak"
    if score >= 30.0:
        return "Very Weak"
    return "Poor Setup"


def normalize_geek_weights(custom: Optional[dict[str, float]] = None) -> dict[str, float]:
    merged = {
        k: float((custom or {}).get(k, DEFAULT_GEEK_SCORE_WEIGHTS[k]))
        for k in DEFAULT_GEEK_SCORE_WEIGHTS
    }
    pos_sum = sum(max(0.0, v) for v in merged.values())
    if pos_sum <= 0:
        return dict(DEFAULT_GEEK_SCORE_WEIGHTS)
    return {k: round(max(0.0, v) / pos_sum, 4) for k, v in merged.items()}


def _classify_market_regime(
    *,
    spot_price: float,
    tf_report: dict[str, Any],
    atm_iv: Optional[float],
    hv_20: Optional[float],
    iv_trend: Optional[str],
    high_impact_events: int = 0,
    momentum_pct: Optional[float] = None,
) -> tuple[str, list[str]]:
    evidence: list[str] = []
    if spot_price <= 0 or not tf_report.get("available"):
        evidence.append("Missing valid spot price or insufficient completed candle bars (<15).")
        return "INSUFFICIENT_DATA", evidence

    adx_v = float(tf_report.get("adx_14") or 20.0)
    atr_v = tf_report.get("atr_14")
    atr_pct = (float(atr_v) / spot_price) * 100.0 if atr_v and spot_price > 0 else 0.25

    if (momentum_pct is not None and abs(momentum_pct) >= 2.2) or (atm_iv is not None and atm_iv >= 32.0):
        evidence.append(
            f"Rapid displacement ({momentum_pct:.2f}% if available) / extreme IV ({atm_iv}%) signals dislocated volatility."
        )
        return "ABNORMAL_DISLOCATED_MARKET", evidence

    if high_impact_events >= 2 or (high_impact_events > 0 and atm_iv is not None and atm_iv >= 22.0):
        evidence.append(f"{high_impact_events} high-impact event(s) active with ATM IV {atm_iv}%.")
        return "EVENT_DRIVEN_UNCERTAIN", evidence

    if iv_trend == "IV_EXPANSION" and atm_iv is not None and (hv_20 is None or atm_iv > hv_20 + 2.5):
        evidence.append(f"IV expanding ({atm_iv:.1f}% vs HV20 {hv_20 or 'N/A'}%).")
        return "VOLATILITY_EXPANSION", evidence

    if iv_trend == "IV_CONTRACTION" and atm_iv is not None and atm_iv < 14.0:
        evidence.append(f"IV contracting ({atm_iv:.1f}%) — buyer vega drag risk.")
        return "VOLATILITY_CONTRACTION", evidence

    if atm_iv is not None and atm_iv >= 22.0:
        evidence.append(f"Elevated ATM IV ({atm_iv:.1f}%) places market in HIGH_VOLATILITY.")
        return "HIGH_VOLATILITY", evidence

    if atm_iv is not None and atm_iv <= 11.2 and atr_pct < 0.16 and adx_v < 18.0:
        evidence.append(f"Compressed IV ({atm_iv:.1f}%), narrow ATR ({atr_pct:.2f}%), weak ADX ({adx_v:.1f}).")
        return "LOW_VOLATILITY", evidence

    px = float(tf_report.get("candle_close") or spot_price)
    e9 = tf_report.get("ema_9")
    e20 = tf_report.get("ema_20") or tf_report.get("ema_21")
    vwap_v = tf_report.get("vwap")
    rsi_v = float(tf_report.get("rsi_14") or 50.0)
    hh_hl = bool(tf_report.get("hh_hl_structure"))
    lh_ll = bool(tf_report.get("lh_ll_structure"))

    ema_bull = e9 is not None and e20 is not None and float(e9) > float(e20)
    ema_bear = e9 is not None and e20 is not None and float(e9) < float(e20)
    above_ema20 = e20 is not None and px > float(e20)
    below_ema20 = e20 is not None and px < float(e20)
    above_vwap = vwap_v is None or px >= float(vwap_v)
    below_vwap = vwap_v is None or px <= float(vwap_v)

    if adx_v >= 24.0 and ema_bull and above_ema20 and above_vwap and rsi_v >= 56.0 and hh_hl:
        evidence.append(f"ADX {adx_v:.1f} + EMA9>EMA20 + HH/HL structure + RSI {rsi_v:.1f}.")
        return "STRONG_BULLISH", evidence
    if adx_v >= 24.0 and ema_bear and below_ema20 and below_vwap and rsi_v <= 44.0 and lh_ll:
        evidence.append(f"ADX {adx_v:.1f} + EMA9<EMA20 + LH/LL structure + RSI {rsi_v:.1f}.")
        return "STRONG_BEARISH", evidence
    if ema_bull and above_ema20 and rsi_v >= 52.0 and adx_v >= 15.0:
        evidence.append(f"Moderate bullish drift (EMA9>EMA20, RSI {rsi_v:.1f}, ADX {adx_v:.1f}).")
        return "WEAK_BULLISH", evidence
    if ema_bear and below_ema20 and rsi_v <= 48.0 and adx_v >= 15.0:
        evidence.append(f"Moderate bearish drift (EMA9<EMA20, RSI {rsi_v:.1f}, ADX {adx_v:.1f}).")
        return "WEAK_BEARISH", evidence

    evidence.append(f"Range-bound / sideways chop (ADX {adx_v:.1f}, RSI {rsi_v:.1f}).")
    return "SIDEWAYS_RANGE_BOUND", evidence


def _regime_compatibility(direction: str, regime: str) -> str:
    if regime in {"INSUFFICIENT_DATA", "ABNORMAL_DISLOCATED_MARKET"}:
        return "UNFAVORABLE"
    if direction == "CE":
        if regime == "STRONG_BULLISH":
            return "OPTIMAL"
        if regime in {"WEAK_BULLISH", "VOLATILITY_EXPANSION", "LOW_VOLATILITY"}:
            return "MODERATE"
        return "UNFAVORABLE"
    if regime == "STRONG_BEARISH":
        return "OPTIMAL"
    if regime in {"WEAK_BEARISH", "VOLATILITY_EXPANSION", "HIGH_VOLATILITY"}:
        return "MODERATE"
    return "UNFAVORABLE"


def _select_target_contract(
    direction: str,
    contracts: list[OptionContractQuote],
    greeks: list[BsmGreeksResult],
    spot_price: float,
) -> tuple[Optional[OptionContractQuote], Optional[BsmGreeksResult]]:
    if spot_price <= 0:
        return None, None
    opt_type = OptionType.CE if direction == "CE" else OptionType.PE
    g_map = {(g.strike_price, g.option_type): g for g in greeks}

    candidates = [
        c
        for c in contracts
        if c.option_type == opt_type and c.ltp > 0 and abs(c.strike_price - spot_price) / spot_price <= 0.025
    ]
    if not candidates:
        candidates = [c for c in contracts if c.option_type == opt_type and c.ltp > 0]
    if not candidates:
        return None, None

    best_c: Optional[OptionContractQuote] = None
    best_g: Optional[BsmGreeksResult] = None
    best_rank = -1e9
    for c in candidates:
        g = g_map.get((c.strike_price, opt_type))
        abs_d = abs(g.delta) if g and g.delta is not None else 0.5
        spread_pct = (
            ((c.ask - c.bid) / c.ltp) * 100.0
            if (c.bid and c.ask and c.ask >= c.bid and c.ltp > 0)
            else 0.8
        )
        liq_bonus = min(25.0, math.log10(1.0 + max(0, c.oi) + max(0, c.volume)) * 3.5)
        rank = 100.0 - abs(abs_d - 0.52) * 55.0 - spread_pct * 12.0 + liq_bonus
        if rank > best_rank:
            best_rank = rank
            best_c = c
            best_g = g
    return best_c, best_g


def _evaluate_direction(
    direction: str,
    *,
    spot_price: float,
    lot_size: int,
    days_to_expiry: float,
    contracts: list[OptionContractQuote],
    greeks: list[BsmGreeksResult],
    positioning: dict[str, Any],
    gex: dict[str, Any],
    vol: dict[str, Any],
    tf_report: dict[str, Any],
    fut: dict[str, Any],
    regime: str,
    weights: dict[str, float],
    is_stale: bool,
    data_ts: str,
    momentum_pct: Optional[float],
) -> dict[str, Any]:
    is_ce = direction == "CE"
    c_target, g_target = _select_target_contract(direction, contracts, greeks, spot_price)

    # A. Market Trend & Direction (20%)
    if not tf_report.get("available"):
        trend_comp = {
            "component_id": "market_trend",
            "label": "Market Trend & Direction",
            "weight": weights["market_trend"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "EMA(9/20/50/200) + VWAP + RSI(14) + MACD + ADX(14) + HH/HL structure",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": ["Insufficient completed candle bars for trend evaluation"],
            "data_timestamp": data_ts,
        }
    else:
        px = float(tf_report.get("candle_close") or spot_price)
        e9 = float(tf_report.get("ema_9") or px)
        e20 = float(tf_report.get("ema_20") or tf_report.get("ema_21") or px)
        e50 = tf_report.get("ema_50")
        e200 = tf_report.get("ema_200")
        rsi_v = float(tf_report.get("rsi_14") or 50.0)
        macd_h = tf_report.get("macd_hist")
        vwap_v = tf_report.get("vwap")
        adx_v = float(tf_report.get("adx_14") or 20.0)
        hh_hl = bool(tf_report.get("hh_hl_structure"))
        lh_ll = bool(tf_report.get("lh_ll_structure"))

        score = 50.0
        sup: list[str] = []
        opp: list[str] = []

        if vwap_v is not None:
            if (is_ce and px > float(vwap_v)) or ((not is_ce) and px < float(vwap_v)):
                score += 12.0
                sup.append(f"Price {px:.1f} {'above' if is_ce else 'below'} VWAP ({float(vwap_v):.1f})")
            else:
                score -= 12.0
                opp.append(f"Price {px:.1f} opposes VWAP ({float(vwap_v):.1f})")

        ema_fav = e9 > e20 if is_ce else e9 < e20
        ema50_fav = (e20 > float(e50) if is_ce else e20 < float(e50)) if e50 is not None else True
        if ema_fav and ema50_fav:
            score += 14.0
            sup.append(f"EMA9 ({e9:.1f}) & EMA20 ({e20:.1f}) aligned {'bullish' if is_ce else 'bearish'}")
        elif not ema_fav and not ema50_fav:
            score -= 14.0
            opp.append(f"EMA hierarchy opposes {direction}")
        else:
            score -= 3.0
            opp.append("EMA hierarchy partially mixed")

        if e200 is not None:
            score += 5.0 if ((is_ce and px > float(e200)) or ((not is_ce) and px < float(e200))) else -5.0

        rsi_fav = (54.0 <= rsi_v <= 72.0) if is_ce else (28.0 <= rsi_v <= 46.0)
        rsi_ext = rsi_v > 78.0 if is_ce else rsi_v < 22.0
        macd_fav = macd_h is not None and ((float(macd_h) > 0) if is_ce else (float(macd_h) < 0))
        if rsi_fav and macd_fav:
            score += 12.0
            sup.append(f"RSI(14)={rsi_v:.1f} & MACD hist ({macd_h}) confirm momentum")
        elif rsi_ext:
            score -= 6.0
            opp.append(f"RSI(14)={rsi_v:.1f} overextended")
        elif not rsi_fav and not macd_fav:
            score -= 11.0
            opp.append(f"RSI={rsi_v:.1f}, MACD={macd_h} oppose {direction}")

        struct_fav = hh_hl if is_ce else lh_ll
        struct_opp = lh_ll if is_ce else hh_hl
        if struct_fav:
            score += 8.0
            sup.append("HH/HL uptrend structure intact" if is_ce else "LH/LL downtrend structure intact")
        elif struct_opp:
            score -= 9.0
            opp.append("Opposing swing structure")

        if adx_v >= 22.0 and struct_fav:
            score += 6.0
            sup.append(f"ADX(14)={adx_v:.1f} confirms trend strength")
        elif adx_v < 15.0:
            score = 50.0 + (score - 50.0) * 0.55
            opp.append(f"Low ADX(14)={adx_v:.1f} — trend dampened for choppy market")

        adj = 0.85 if regime == "SIDEWAYS_RANGE_BOUND" else 1.0
        raw_t = round(_clamp(50.0 + (score - 50.0) * adj), 2)
        trend_comp = {
            "component_id": "market_trend",
            "label": "Market Trend & Direction",
            "weight": weights["market_trend"],
            "raw_score": raw_t,
            "weighted_contribution": round(raw_t * weights["market_trend"], 2),
            "available": True,
            "regime_adjusted": adj < 1.0,
            "methodology": "EMA(9/20/50/200) + VWAP + RSI(14) + MACD + ADX(14) + HH/HL with sideways dampening",
            "inputs": {
                "spotPrice": px,
                "vwap": vwap_v,
                "ema9": e9,
                "ema20": e20,
                "ema50": e50,
                "ema200": e200,
                "rsi14": rsi_v,
                "macdHist": macd_h,
                "adx14": adx_v,
            },
            "supporting_evidence": sup,
            "opposing_evidence": opp,
            "data_timestamp": data_ts,
        }

    # B. Options Chain & OI Analysis (20%)
    pcr = positioning.get("pcr")
    if not contracts or pcr is None:
        oi_comp = {
            "component_id": "options_chain",
            "label": "Options Chain & OI Analysis",
            "weight": weights["options_chain"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "Price-confirmed OI buildup + bounded PCR/MaxPain + OI wall headroom",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": ["Option chain OI unavailable"],
            "data_timestamp": data_ts,
        }
    else:
        ce_chg = int(positioning.get("total_ce_oi_change") or 0)
        pe_chg = int(positioning.get("total_pe_oi_change") or 0)
        res_wall = positioning.get("resistance_strike_hypothesis")
        sup_wall = positioning.get("support_strike_hypothesis")
        oi_moved = ce_chg != 0 or pe_chg != 0
        price_moved = momentum_pct is not None and abs(momentum_pct) >= 0.08
        score = 50.0
        sup = []
        opp = []

        if not oi_moved or not price_moved:
            opp.append("OI change + price confirmation inconclusive — labeling OI buildup uncertain")
        else:
            up = (momentum_pct or 0.0) > 0
            if is_ce:
                if pe_chg > 0 and up:
                    score += 14.0
                    sup.append(f"Put writing (+{pe_chg:,} PE OI) confirmed by price rise")
                if ce_chg < 0 and up:
                    score += 10.0
                    sup.append(f"Call unwinding ({ce_chg:,} CE OI) easing overhead supply")
                elif ce_chg > pe_chg * 1.4 and not up:
                    score -= 14.0
                    opp.append("Heavy Call writing while spot stalls")
            else:
                if ce_chg > 0 and not up:
                    score += 14.0
                    sup.append(f"Call writing (+{ce_chg:,} CE OI) confirmed by price weakness")
                if pe_chg < 0 and not up:
                    score += 10.0
                    sup.append(f"Put unwinding ({pe_chg:,} PE OI) weakening floor")
                elif pe_chg > ce_chg * 1.4 and up:
                    score -= 14.0
                    opp.append("Put buildup during price rebound")

        if is_ce:
            if 1.15 <= pcr <= 1.7:
                score += 8.0
                sup.append(f"Supportive PCR ({pcr:.2f})")
            elif pcr < 0.78:
                score -= 7.0
                opp.append(f"Low PCR ({pcr:.2f}) indicates dense Call OI")
        else:
            if 0.45 <= pcr <= 0.85:
                score += 8.0
                sup.append(f"Bearish-leaning PCR ({pcr:.2f})")
            elif pcr > 1.3:
                score -= 7.0
                opp.append(f"High PCR ({pcr:.2f}) indicates put cushion below")

        fut_chg = fut.get("price_change_pct") if fut.get("available") else None
        if fut_chg is not None:
            if (is_ce and float(fut_chg) > 0.1) or ((not is_ce) and float(fut_chg) < -0.1):
                score += 6.0
                sup.append(f"Futures change ({float(fut_chg):+.2f}%) supports {direction}")
            elif (is_ce and float(fut_chg) < -0.15) or ((not is_ce) and float(fut_chg) > 0.15):
                score -= 6.0
                opp.append(f"Futures move ({float(fut_chg):+.2f}%) diverges from {direction}")

        wall = res_wall if is_ce else sup_wall
        if wall and spot_price > 0:
            dist = ((float(wall) - spot_price) / spot_price * 100.0) if is_ce else ((spot_price - float(wall)) / spot_price * 100.0)
            if -0.2 <= dist <= 0.18:
                score -= 9.0
                opp.append(f"Spot sitting immediately against {direction} OI wall @ {wall}")
            elif dist >= 0.5:
                score += 6.0
                sup.append(f"{dist:.2f}% headroom to opposing OI wall @ {wall}")

        raw_oi = round(_clamp(score), 2)
        oi_comp = {
            "component_id": "options_chain",
            "label": "Options Chain & OI Analysis",
            "weight": weights["options_chain"],
            "raw_score": raw_oi,
            "weighted_contribution": round(raw_oi * weights["options_chain"], 2),
            "available": True,
            "methodology": "Price-confirmed OI buildup + bounded PCR/MaxPain + OI wall headroom",
            "inputs": {
                "totalCeOi": positioning.get("total_ce_oi"),
                "totalPeOi": positioning.get("total_pe_oi"),
                "totalCeOiChg": ce_chg,
                "totalPeOiChg": pe_chg,
                "pcrOi": pcr,
                "supportWall": sup_wall,
                "resistanceWall": res_wall,
                "oiConfirmationReliable": oi_moved and price_moved,
            },
            "supporting_evidence": sup,
            "opposing_evidence": opp,
            "data_timestamp": data_ts,
        }

    # C. Greeks & Exposure Analysis (20%)
    if c_target is None or g_target is None or g_target.delta is None or g_target.theta is None or c_target.ltp <= 0:
        greeks_comp = {
            "component_id": "greeks_exposure",
            "label": "Greeks & Exposure Analysis",
            "weight": weights["greeks_exposure"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "Black-76/BSM Delta band + Daily Theta vs ATR move + Gamma stability + Gross/Assumed GEX",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": [f"Validated Greeks unavailable for {direction} contract"],
            "data_timestamp": data_ts,
        }
        daily_theta_pct = None
    else:
        delta_v = float(g_target.delta)
        theta_v = float(g_target.theta)
        gamma_v = float(g_target.gamma or 0.0)
        vega_v = float(g_target.vega or 0.0)
        abs_d = abs(delta_v)
        daily_theta_pct = (abs(theta_v) / c_target.ltp) * 100.0
        score = 55.0
        sup = []
        opp = []

        if 0.40 <= abs_d <= 0.65:
            score += 14.0
            sup.append(f"{c_target.strike_price} {direction} Delta={delta_v:.2f} in balanced directional zone")
        elif 0.25 <= abs_d < 0.40:
            score += 4.0
            opp.append(f"Lower OTM Delta ({delta_v:.2f}) demands larger spot move")
        else:
            score -= 8.0
            opp.append(f"Extreme Delta ({delta_v:.2f}) less efficient for risk-reward")

        if daily_theta_pct <= 2.2:
            score += 12.0
            sup.append(f"Contained Theta burn ({daily_theta_pct:.1f}%/day)")
        elif daily_theta_pct > 4.5 or days_to_expiry < 1.0:
            score -= 16.0
            opp.append(f"Heavy Theta burn ({daily_theta_pct:.1f}%/day at {days_to_expiry:.1f} DTE)")
        else:
            score -= 5.0
            opp.append(f"Moderate daily Theta burn ({daily_theta_pct:.1f}%/day)")

        atr_v = tf_report.get("atr_14")
        if atr_v and float(atr_v) > 0:
            exp_atr_gain = abs_d * float(atr_v)
            if exp_atr_gain >= abs(theta_v) * 1.8:
                score += 8.0
                sup.append(f"Expected ATR option move (₹{exp_atr_gain:.1f}) > daily Theta (₹{abs(theta_v):.1f})")
            else:
                score -= 7.0
                opp.append(f"1-bar ATR move (₹{exp_atr_gain:.1f}) tight vs Theta (₹{abs(theta_v):.1f})")

        if days_to_expiry <= 0.6 and gamma_v > 0:
            score -= 6.0
            opp.append("Near-expiry high-Gamma whipsaw zone")

        raw_g = round(_clamp(score), 2)
        greeks_comp = {
            "component_id": "greeks_exposure",
            "label": "Greeks & Exposure Analysis",
            "weight": weights["greeks_exposure"],
            "raw_score": raw_g,
            "weighted_contribution": round(raw_g * weights["greeks_exposure"], 2),
            "available": True,
            "methodology": "Contract Delta band + Theta/LTP burn vs ATR move + Gamma/DTE + GEX assumptions (zero lot double-count)",
            "inputs": {
                "strike": c_target.strike_price,
                "delta": round(delta_v, 4),
                "gamma": round(gamma_v, 6),
                "thetaPerDay": round(theta_v, 2),
                "dailyThetaPct": round(daily_theta_pct, 2),
                "vega": round(vega_v, 2),
                "daysToExpiry": round(days_to_expiry, 2),
                "netGexProxy": gex.get("net_gex_proxy"),
                "grossOiGex": gex.get("gross_oi_gex"),
                "lotSizeNoDoubleCount": lot_size,
            },
            "supporting_evidence": sup,
            "opposing_evidence": opp,
            "data_timestamp": data_ts,
        }

    # D. Implied Volatility & Volatility Regime (15%)
    eff_iv = (g_target.implied_volatility if g_target and g_target.implied_volatility else None) or vol.get("atm_iv")
    hv_20 = vol.get("hv_20")
    iv_skew = vol.get("iv_skew")
    iv_trend = vol.get("iv_trend")
    if eff_iv is None or float(eff_iv) <= 0:
        iv_comp = {
            "component_id": "implied_volatility",
            "label": "Implied Volatility & Regime",
            "weight": weights["implied_volatility"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "IV vs HV-20 + Skew + IV Rank/Percentile (when history >= 5) + Regime fit",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": ["Converged IV unavailable"],
            "data_timestamp": data_ts,
        }
    else:
        iv_f = float(eff_iv)
        score = 58.0
        sup = []
        opp = []
        if hv_20 is not None and float(hv_20) > 0:
            spread = iv_f - float(hv_20)
            if -1.5 <= spread <= 3.0:
                score += 12.0
                sup.append(f"IV ({iv_f:.1f}%) fairly aligned with 20D HV ({float(hv_20):.1f}%)")
            elif spread > 6.0:
                score -= 16.0
                opp.append(f"IV +{spread:.1f}pp rich over HV-20 (crush risk)")
            elif spread < -2.0 and regime != "SIDEWAYS_RANGE_BOUND":
                score += 10.0
                sup.append(f"IV ({iv_f:.1f}%) below realized HV-20 ({float(hv_20):.1f}%)")
        elif 10.0 <= iv_f <= 20.0:
            score += 8.0
            sup.append(f"Normal IV level ({iv_f:.1f}%); HV comparison pending history")
        elif iv_f > 25.0:
            score -= 14.0
            opp.append(f"Elevated IV ({iv_f:.1f}%) increases premium cost")

        if iv_skew is not None:
            if is_ce and 1.5 <= float(iv_skew) <= 5.0:
                score += 6.0
                sup.append(f"Protective Put skew (+{float(iv_skew):.1f}%) leaves CE relatively cheaper")
            elif (not is_ce) and float(iv_skew) > 4.5:
                score -= 7.0
                opp.append(f"Rich Put skew (+{float(iv_skew):.1f}%) increases PE cost")

        if iv_trend == "IV_CONTRACTION":
            score -= 6.0
            opp.append("IV contracting (Vega headwind)")
        elif iv_trend == "IV_EXPANSION":
            score += 5.0
            sup.append("IV expanding (positive Vega tailwind)")

        raw_iv = round(_clamp(score), 2)
        iv_comp = {
            "component_id": "implied_volatility",
            "label": "Implied Volatility & Regime",
            "weight": weights["implied_volatility"],
            "raw_score": raw_iv,
            "weighted_contribution": round(raw_iv * weights["implied_volatility"], 2),
            "available": True,
            "methodology": "IV vs HV-20 + Skew + IV Rank/Percentile (when >= 5 obs) + Vol Regime",
            "inputs": {
                "contractIvPct": round(iv_f, 2),
                "atmIvPct": vol.get("atm_iv"),
                "hv20Pct": hv_20,
                "ivSkewPct": iv_skew,
                "ivRank": vol.get("iv_rank"),
                "ivPercentile": vol.get("iv_percentile"),
                "ivTrend": iv_trend,
            },
            "supporting_evidence": sup,
            "opposing_evidence": opp,
            "data_timestamp": data_ts,
        }

    # E. Technical Confirmation (15% — 4-Check Checklist)
    if not tf_report.get("available"):
        checklist = {
            "passed_count": 0,
            "total_count": 4,
            "checks": [
                {"id": "completed_breakout", "label": "Completed-candle breakout/breakdown", "passed": False, "note": "Insufficient completed candles"},
                {"id": "momentum_agreement", "label": "Momentum agrees", "passed": False, "note": "Unavailable"},
                {"id": "retest_hold", "label": "VWAP/EMA20 holds", "passed": False, "note": "Unavailable"},
                {"id": "opposing_wall_clear", "label": "Opposing wall clearance", "passed": False, "note": "Unavailable"},
            ],
        }
        tech_comp = {
            "component_id": "technical_confirmation",
            "label": "Technical Confirmation (4-Check)",
            "weight": weights["technical_confirmation"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "4-check completed-candle checklist (each check = 25 pts; NOT probability of success)",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": ["Insufficient completed candle history"],
            "data_timestamp": data_ts,
        }
    else:
        px = float(tf_report.get("candle_close") or spot_price)
        p5h = tf_report.get("prev_5_high")
        p5l = tf_report.get("prev_5_low")
        e9 = float(tf_report.get("ema_9") or px)
        e20 = float(tf_report.get("ema_20") or tf_report.get("ema_21") or px)
        vwap_v = tf_report.get("vwap")
        rsi_v = float(tf_report.get("rsi_14") or 50.0)
        macd_h = tf_report.get("macd_hist")

        breakout_ok = (
            (p5h is not None and px >= float(p5h) * 0.9995 and px > e9)
            if is_ce
            else (p5l is not None and px <= float(p5l) * 1.0005 and px < e9)
        )
        mom_ok = (rsi_v >= 53.0 and (macd_h is None or float(macd_h) > 0)) if is_ce else (
            rsi_v <= 47.0 and (macd_h is None or float(macd_h) < 0)
        )
        ref_lvl = float(vwap_v) if vwap_v is not None else e20
        hold_ok = (px >= ref_lvl * 0.999 and px >= e20 * 0.9985) if is_ce else (
            px <= ref_lvl * 1.001 and px <= e20 * 1.0015
        )
        opp_wall = positioning.get("resistance_strike_hypothesis") if is_ce else positioning.get("support_strike_hypothesis")
        wall_dist = (
            ((float(opp_wall) - spot_price) / spot_price * 100.0)
            if (is_ce and opp_wall and spot_price > 0)
            else (((spot_price - float(opp_wall)) / spot_price * 100.0) if ((not is_ce) and opp_wall and spot_price > 0) else 1.0)
        )
        wall_ok = opp_wall is None or wall_dist >= 0.25

        checks = [
            {"id": "completed_breakout", "label": "Completed-candle breakout" if is_ce else "Completed-candle breakdown", "passed": bool(breakout_ok), "note": f"Close {px:.1f} vs 5-bar {'high' if is_ce else 'low'} {p5h if is_ce else p5l}"},
            {"id": "momentum_agreement", "label": "Momentum agrees with direction", "passed": bool(mom_ok), "note": f"RSI={rsi_v:.1f}, MACD hist={macd_h}"},
            {"id": "retest_hold", "label": "VWAP/EMA20 support holds" if is_ce else "VWAP/EMA20 resistance caps", "passed": bool(hold_ok), "note": f"Spot {px:.1f} vs ref {ref_lvl:.1f}"},
            {"id": "opposing_wall_clear", "label": "Opposing wall clearance", "passed": bool(wall_ok), "note": f"{wall_dist:.2f}% headroom vs wall {opp_wall}"},
        ]
        passed_cnt = sum(1 for c in checks if c["passed"])
        checklist = {"passed_count": passed_cnt, "total_count": 4, "checks": checks}
        raw_tc = round(passed_cnt * 25.0, 2)
        tech_comp = {
            "component_id": "technical_confirmation",
            "label": "Technical Confirmation (4-Check)",
            "weight": weights["technical_confirmation"],
            "raw_score": raw_tc,
            "weighted_contribution": round(raw_tc * weights["technical_confirmation"], 2),
            "available": True,
            "methodology": f"4-check completed-candle checklist ({passed_cnt}/4 valid = {raw_tc}/100 checklist score; NOT probability of success)",
            "inputs": {"passedChecks": passed_cnt, "totalChecks": 4},
            "supporting_evidence": [f"{c['label']}: {c['note']}" for c in checks if c["passed"]],
            "opposing_evidence": [f"{c['label']}: {c['note']}" for c in checks if not c["passed"]],
            "data_timestamp": data_ts,
        }

    # F. Liquidity & Execution Quality (10%)
    spread_pct: Optional[float] = None
    if c_target is None or c_target.ltp <= 0:
        liq_comp = {
            "component_id": "liquidity_execution",
            "label": "Liquidity & Execution Quality",
            "weight": weights["liquidity_execution"],
            "raw_score": None,
            "weighted_contribution": 0.0,
            "available": False,
            "methodology": "Bid-ask spread % + volume + OI + quote freshness",
            "inputs": {},
            "supporting_evidence": [],
            "opposing_evidence": ["No valid contract quote available"],
            "data_timestamp": data_ts,
        }
    else:
        has_two_sided = c_target.bid is not None and c_target.ask is not None and c_target.bid > 0 and c_target.ask >= c_target.bid
        if has_two_sided:
            spread_pct = ((c_target.ask - c_target.bid) / c_target.ltp) * 100.0
        score = 60.0
        sup = []
        opp = []
        if spread_pct is not None:
            if spread_pct <= 0.6:
                score += 22.0
                sup.append(f"Tight spread ({spread_pct:.2f}%)")
            elif spread_pct <= 1.5:
                score += 10.0
                sup.append(f"Tradable spread ({spread_pct:.2f}%)")
            else:
                score -= min(35.0, spread_pct * 8.0)
                opp.append(f"Wide spread ({spread_pct:.2f}%) raises slippage")
        else:
            score -= 12.0
            opp.append("Bid/ask quote depth missing")

        if c_target.volume >= 50_000 and c_target.oi >= 100_000:
            score += 18.0
            sup.append(f"Deep liquidity (OI {c_target.oi:,}, Vol {c_target.volume:,})")
        elif c_target.volume < 500 or c_target.oi < 2_000:
            score -= 22.0
            opp.append(f"Low volume/OI (OI {c_target.oi:,}, Vol {c_target.volume:,})")
        else:
            score += 6.0

        if is_stale:
            score -= 25.0
            opp.append("Stale market data flag active")

        raw_l = round(_clamp(score), 2)
        liq_comp = {
            "component_id": "liquidity_execution",
            "label": "Liquidity & Execution Quality",
            "weight": weights["liquidity_execution"],
            "raw_score": raw_l,
            "weighted_contribution": round(raw_l * weights["liquidity_execution"], 2),
            "available": True,
            "methodology": "Spread %, two-sided depth, Volume & OI thresholds, freshness",
            "inputs": {
                "strike": c_target.strike_price,
                "ltp": c_target.ltp,
                "bid": c_target.bid,
                "ask": c_target.ask,
                "spreadPct": round(spread_pct, 2) if spread_pct is not None else None,
                "volume": c_target.volume,
                "oi": c_target.oi,
                "isStale": is_stale,
            },
            "supporting_evidence": sup,
            "opposing_evidence": opp,
            "data_timestamp": data_ts,
        }

    comps = {
        "market_trend": trend_comp,
        "options_chain": oi_comp,
        "greeks_exposure": greeks_comp,
        "implied_volatility": iv_comp,
        "technical_confirmation": tech_comp,
        "liquidity_execution": liq_comp,
    }
    avail_weight = sum(c["weight"] for c in comps.values() if c["available"])
    coverage_pct = round(avail_weight * 100.0, 1)
    raw_composite = round(sum(c["weighted_contribution"] for c in comps.values()), 2) if avail_weight >= 0.45 else None

    risk_gates: list[dict[str, Any]] = []
    if spot_price <= 0:
        risk_gates.append({"gate_id": "valid_spot", "name": "Underlying Spot", "severity": "HARD_REJECT", "passed": False, "reason": "Missing valid spot price.", "observed": str(spot_price)})
    if is_stale:
        risk_gates.append({"gate_id": "freshness", "name": "Data Freshness", "severity": "HARD_REJECT", "passed": False, "reason": "Stale market data cannot trigger live setup.", "observed": "STALE"})
    if avail_weight < 0.65:
        risk_gates.append({"gate_id": "coverage", "name": "Evidence Coverage", "severity": "HARD_REJECT", "passed": False, "reason": f"Insufficient factor coverage ({coverage_pct}% < 65%).", "observed": f"{coverage_pct}%"})
    if days_to_expiry <= 0:
        risk_gates.append({"gate_id": "expiry_valid", "name": "Expiry Validity", "severity": "HARD_REJECT", "passed": False, "reason": "Expired contract or zero DTE.", "observed": f"{days_to_expiry}d"})
    if spread_pct is not None and spread_pct > 3.5:
        risk_gates.append({"gate_id": "spread_cap", "name": "Spread Limit", "severity": "HARD_REJECT", "passed": False, "reason": f"Spread {spread_pct:.2f}% exceeds 3.5% hard limit.", "observed": f"{spread_pct:.2f}%"})
    if eff_iv is not None and float(eff_iv) > 28.0:
        risk_gates.append({"gate_id": "extreme_iv", "name": "Extreme IV Warning", "severity": "WARNING", "passed": False, "reason": f"High IV ({float(eff_iv):.1f}%) elevates crush risk.", "observed": f"{float(eff_iv):.1f}%"})
    if daily_theta_pct is not None and daily_theta_pct > 4.5:
        risk_gates.append({"gate_id": "theta_burn", "name": "Theta Burn Warning", "severity": "WARNING", "passed": False, "reason": f"Daily Theta decay {daily_theta_pct:.1f}%/day exceeds 4.5%.", "observed": f"{daily_theta_pct:.1f}%/day"})

    hard_rejects = [g["reason"] for g in risk_gates if g["severity"] == "HARD_REJECT"]
    warnings = [g["reason"] for g in risk_gates if g["severity"] == "WARNING"]

    if raw_composite is None or avail_weight < 0.65:
        eligibility = "NOT_ASSESSED_INSUFFICIENT_DATA"
    elif hard_rejects:
        eligibility = "BLOCKED_HIGH_RISK"
    elif raw_composite < 60.0:
        eligibility = "NO_TRADE_LOW_CONVICTION"
    elif warnings:
        eligibility = "CAUTION_WARNINGS_ACTIVE"
    else:
        eligibility = "ELIGIBLE"

    final_score = None if eligibility == "NOT_ASSESSED_INSUFFICIENT_DATA" else raw_composite
    compat = _regime_compatibility(direction, regime)
    sup_all = [x for c in comps.values() for x in c["supporting_evidence"]][:6]
    opp_all = [x for c in comps.values() for x in c["opposing_evidence"]][:6]

    return {
        "option_type": direction,
        "raw_score": raw_composite,
        "final_score": final_score,
        "classification": classify_geek_score(final_score),
        "regime_compatibility": compat,
        "selected_strike": c_target.strike_price if c_target else None,
        "selected_ltp": c_target.ltp if c_target else None,
        "available_coverage_pct": coverage_pct,
        "eligibility_status": eligibility,
        "components": comps,
        "supporting_factors": sup_all,
        "opposing_factors": opp_all,
        "risk_warnings": warnings,
        "hard_rejections": hard_rejects,
        "risk_gates": risk_gates,
        "technical_checklist": checklist,
    }


def compute_geek_score_analysis(
    *,
    instrument: str,
    expiry: str,
    spot_price: float,
    lot_size: int,
    days_to_expiry: float,
    contracts: list[OptionContractQuote],
    greeks: list[BsmGreeksResult],
    positioning: dict[str, Any],
    gex: dict[str, Any],
    vol: dict[str, Any],
    tech: dict[str, Any],
    fut: dict[str, Any],
    high_impact_events: int = 0,
    is_stale: bool = False,
    data_timestamp: Optional[str] = None,
    calculation_timestamp: Optional[str] = None,
    custom_weights: Optional[dict[str, float]] = None,
    momentum_pct: Optional[float] = None,
) -> dict[str, Any]:
    now_iso = datetime.now(IST).isoformat()
    calc_ts = calculation_timestamp or now_iso
    data_ts = data_timestamp or now_iso
    weights = normalize_geek_weights(custom_weights)

    timeframes = tech.get("timeframes") or {}
    tf_report = (
        timeframes.get("15m")
        or timeframes.get("5m")
        or next((v for v in timeframes.values() if isinstance(v, dict) and v.get("available")), {"available": False})
    )

    regime, regime_evidence = _classify_market_regime(
        spot_price=spot_price,
        tf_report=tf_report,
        atm_iv=vol.get("atm_iv"),
        hv_20=vol.get("hv_20"),
        iv_trend=vol.get("iv_trend"),
        high_impact_events=high_impact_events,
        momentum_pct=momentum_pct,
    )

    ce = _evaluate_direction(
        "CE",
        spot_price=spot_price,
        lot_size=lot_size,
        days_to_expiry=days_to_expiry,
        contracts=contracts,
        greeks=greeks,
        positioning=positioning,
        gex=gex,
        vol=vol,
        tf_report=tf_report,
        fut=fut,
        regime=regime,
        weights=weights,
        is_stale=is_stale,
        data_ts=data_ts,
        momentum_pct=momentum_pct,
    )
    pe = _evaluate_direction(
        "PE",
        spot_price=spot_price,
        lot_size=lot_size,
        days_to_expiry=days_to_expiry,
        contracts=contracts,
        greeks=greeks,
        positioning=positioning,
        gex=gex,
        vol=vol,
        tf_report=tf_report,
        fut=fut,
        regime=regime,
        weights=weights,
        is_stale=is_stale,
        data_ts=data_ts,
        momentum_pct=momentum_pct,
    )

    ce_score = ce["final_score"]
    pe_score = pe["final_score"]
    ce_blocked = ce["eligibility_status"] == "BLOCKED_HIGH_RISK"
    pe_blocked = pe["eligibility_status"] == "BLOCKED_HIGH_RISK"

    preferred = "NONE"
    if ce_score is None and pe_score is None:
        comparison = "NOT_ASSESSED_INSUFFICIENT_DATA"
        overall_elig = "NOT_ASSESSED_INSUFFICIENT_DATA"
    elif ce_blocked and pe_blocked:
        comparison = "NO_TRADE_DUE_TO_RISK"
        overall_elig = "BLOCKED_HIGH_RISK"
    elif ce_score is not None and pe_score is not None:
        if ce_score >= 60.0 and pe_score >= 60.0 and abs(ce_score - pe_score) < 8.0:
            comparison = "BOTH_DIRECTIONS_CONFLICTING"
            overall_elig = "NO_TRADE_LOW_CONVICTION"
        elif ce_score < 60.0 and pe_score < 60.0:
            comparison = "BOTH_DIRECTIONS_WEAK"
            overall_elig = "NO_TRADE_LOW_CONVICTION"
        elif ce_score >= pe_score and not ce_blocked:
            comparison = "CE_OPPORTUNITY_STRONGER"
            preferred = "CE"
            overall_elig = ce["eligibility_status"]
        elif not pe_blocked:
            comparison = "PE_OPPORTUNITY_STRONGER"
            preferred = "PE"
            overall_elig = pe["eligibility_status"]
        else:
            comparison = "NO_TRADE_DUE_TO_RISK"
            overall_elig = "BLOCKED_HIGH_RISK"
    elif ce_score is not None and ce_score >= 60.0 and not ce_blocked:
        comparison = "CE_OPPORTUNITY_STRONGER"
        preferred = "CE"
        overall_elig = ce["eligibility_status"]
    elif pe_score is not None and pe_score >= 60.0 and not pe_blocked:
        comparison = "PE_OPPORTUNITY_STRONGER"
        preferred = "PE"
        overall_elig = pe["eligibility_status"]
    else:
        comparison = "BOTH_DIRECTIONS_WEAK"
        overall_elig = "NO_TRADE_LOW_CONVICTION"

    best_score = (
        ce_score
        if preferred == "CE"
        else (pe_score if preferred == "PE" else (max(ce_score or -1.0, pe_score or -1.0) if (ce_score is not None or pe_score is not None) else None))
    )
    missing = sorted(
        {
            cid
            for d in (ce, pe)
            for cid, c in d["components"].items()
            if not c["available"]
        }
    )
    data_status = (
        "STALE"
        if is_stale
        else ("INSUFFICIENT_DATA" if (ce_score is None and pe_score is None) else ("PARTIAL_INPUTS" if missing else "LIVE_VERIFIED"))
    )
    active = pe if preferred == "PE" else ce

    return {
        "instrument": instrument,
        "expiry": expiry,
        "calculation_timestamp": calc_ts,
        "data_timestamp": data_ts,
        "CE_score": ce_score,
        "PE_score": pe_score,
        "CE_classification": ce["classification"],
        "PE_classification": pe["classification"],
        "overall_classification": classify_geek_score(best_score),
        "market_regime": regime,
        "regime_evidence": regime_evidence,
        "CE_regime_compatibility": ce["regime_compatibility"],
        "PE_regime_compatibility": pe["regime_compatibility"],
        "comparison_outcome": comparison,
        "preferred_direction": preferred,
        "component_scores": {
            "CE": {k: v["raw_score"] for k, v in ce["components"].items()},
            "PE": {k: v["raw_score"] for k, v in pe["components"].items()},
        },
        "component_weights": weights,
        "component_contributions": {
            "CE": {k: v["weighted_contribution"] for k, v in ce["components"].items()},
            "PE": {k: v["weighted_contribution"] for k, v in pe["components"].items()},
        },
        "supporting_factors": active["supporting_factors"],
        "opposing_factors": active["opposing_factors"],
        "risk_warnings": list(dict.fromkeys(ce["risk_warnings"] + pe["risk_warnings"] + ce["hard_rejections"] + pe["hard_rejections"])),
        "data_quality": {
            "status": data_status,
            "is_stale": is_stale,
            "ce_coverage_pct": ce["available_coverage_pct"],
            "pe_coverage_pct": pe["available_coverage_pct"],
            "missing_inputs": missing,
            "explanation": (
                "All 6 quantitative scoring components verified against live market inputs."
                if data_status == "LIVE_VERIFIED"
                else f"Data quality {data_status}; missing/stale components excluded cleanly."
            ),
        },
        "score_version": GEEK_SCORE_VERSION,
        "eligibility_status": overall_elig,
        "disclaimer": "Geek Score (0–100) measures deterministic multi-factor analytical alignment only; NOT a probability of profit.",
        "directions": {"CE": ce, "PE": pe},
        "ai_explanation": {
            "summary": f"{instrument} ({regime}): {comparison.replace('_', ' ')} — CE {ce_score or 'N/A'} / PE {pe_score or 'N/A'}.",
            "why_ce": f"CE Geek Score {ce_score if ce_score is not None else 'Not Assessed'} ({ce['classification']}; regime {ce['regime_compatibility']}).",
            "why_pe": f"PE Geek Score {pe_score if pe_score is not None else 'Not Assessed'} ({pe['classification']}; regime {pe['regime_compatibility']}).",
            "ce_supporting": ce["supporting_factors"],
            "pe_supporting": pe["supporting_factors"],
            "opposing_factors": active["opposing_factors"],
            "invalidation_conditions": active["risk_warnings"] or ["Loss of VWAP / EMA20 completed-bar support invalidates directional bias."],
            "strategy_suitability": (
                "NO TRADE — stand aside until directional alignment & risk gates clear."
                if preferred == "NONE"
                else f"Selective {preferred} bias compatible ({active['regime_compatibility']}) with {regime} regime; respect risk caps."
            ),
            "disclaimer": "Deterministic quantitative interpretation over validated Greeks/OI/technical metrics; no profit guaranteed.",
        },
    }
