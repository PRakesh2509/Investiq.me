from __future__ import annotations

from typing import Any, Optional

import numpy as np
import pandas as pd

SUPPORTED_TIMEFRAMES = ("5m", "15m", "30m", "1h", "1d")


def compute_indicators_for_df(
    df: pd.DataFrame, timeframe: str, include_incomplete_latest: bool = False
) -> dict[str, Any]:
    """
    Computes institutional indicators on OHLCV DataFrame:
    RSI 14, MACD(12,26,9), VWAP, EMA 9/21/50, Supertrend(10,3), ATR 14,
    Bollinger Bands(20,2), ADX 14, S/R levels, Candlestick patterns, Volume Breakout.

    By default strips any trailing candle explicitly tagged `is_completed=False` so live forming
    candles never contaminate closed-candle indicator signals.
    """
    if df.empty:
        return {"timeframe": timeframe, "available": False, "reason": "Empty candle series"}

    work = df.copy()
    has_incomplete_tail = False
    if "is_completed" in work.columns and not include_incomplete_latest:
        if not bool(work["is_completed"].iloc[-1]):
            has_incomplete_tail = True
            work = work.iloc[:-1].copy()

    if len(work) < 15:
        return {
            "timeframe": timeframe,
            "available": False,
            "has_incomplete_forming_candle": has_incomplete_tail,
            "reason": f"Need >=15 completed bars for {timeframe}, got {len(work)}",
        }

    close = work["close"].astype(float)
    high = work["high"].astype(float)
    low = work["low"].astype(float)
    open_ = work["open"].astype(float)
    volume = work["volume"].astype(float).fillna(0.0)

    ema9 = close.ewm(span=9, adjust=False).mean()
    ema20 = close.ewm(span=20, adjust=False).mean()
    ema21 = close.ewm(span=21, adjust=False).mean()
    ema50 = close.ewm(span=50, adjust=False).mean()
    ema200 = close.ewm(span=200, adjust=False).mean() if len(work) >= 200 else None

    # MACD (12, 26, 9)
    ema12 = close.ewm(span=12, adjust=False).mean()
    ema26 = close.ewm(span=26, adjust=False).mean()
    macd_line = ema12 - ema26
    macd_signal = macd_line.ewm(span=9, adjust=False).mean()
    macd_hist = macd_line - macd_signal

    # RSI 14 (Wilder smoothing)
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / 14.0, min_periods=14, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / 14.0, min_periods=14, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi_series = 100.0 - (100.0 / (1.0 + rs))
    rsi_series = rsi_series.fillna(100.0)

    # ATR 14 & Supertrend (10, 3)
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr14 = tr.ewm(alpha=1.0 / 14.0, min_periods=14, adjust=False).mean()
    atr10 = tr.rolling(10).mean()

    hl2 = 0.5 * (high + low)
    upper_band = (hl2 + 3.0 * atr10).to_numpy()
    lower_band = (hl2 - 3.0 * atr10).to_numpy()
    close_arr = close.to_numpy()
    st_vals = np.full(len(close_arr), np.nan)
    st_dir = np.ones(len(close_arr), dtype=int)

    for i in range(1, len(close_arr)):
        if np.isnan(upper_band[i]) or np.isnan(lower_band[i]):
            continue
        if np.isnan(st_vals[i - 1]):
            st_vals[i] = upper_band[i] if close_arr[i] < hl2.iloc[i] else lower_band[i]
            st_dir[i] = -1 if close_arr[i] < hl2.iloc[i] else 1
            continue
        if st_dir[i - 1] == 1:
            curr_lower = max(lower_band[i], st_vals[i - 1])
            if close_arr[i] < curr_lower:
                st_dir[i] = -1
                st_vals[i] = upper_band[i]
            else:
                st_dir[i] = 1
                st_vals[i] = curr_lower
        else:
            curr_upper = min(upper_band[i], st_vals[i - 1])
            if close_arr[i] > curr_upper:
                st_dir[i] = 1
                st_vals[i] = lower_band[i]
            else:
                st_dir[i] = -1
                st_vals[i] = curr_upper

    # Bollinger Bands (20, 2)
    bb_mid = close.rolling(20).mean()
    bb_std = close.rolling(20).std(ddof=0)
    bb_upper = bb_mid + 2.0 * bb_std
    bb_lower = bb_mid - 2.0 * bb_std

    # ADX 14
    up_move = high.diff()
    down_move = -low.diff()
    plus_dm = pd.Series(np.where((up_move > down_move) & (up_move > 0), up_move, 0.0), index=work.index)
    minus_dm = pd.Series(
        np.where((down_move > up_move) & (down_move > 0), down_move, 0.0), index=work.index
    )
    plus_di = 100.0 * (plus_dm.ewm(alpha=1.0 / 14.0, adjust=False).mean() / atr14.replace(0.0, np.nan))
    minus_di = 100.0 * (minus_dm.ewm(alpha=1.0 / 14.0, adjust=False).mean() / atr14.replace(0.0, np.nan))
    dx = (100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di).replace(0.0, np.nan)).fillna(0.0)
    adx14 = dx.ewm(alpha=1.0 / 14.0, adjust=False).mean()

    # Session VWAP
    tp = (high + low + close) / 3.0
    cum_vol = volume.cumsum()
    vwap_val = float((tp * volume).cumsum().iloc[-1] / cum_vol.iloc[-1]) if cum_vol.iloc[-1] > 0 else None

    # Candlestick Patterns (last completed bar vs previous bar)
    patterns: list[str] = []
    o1, h1, l1, c1 = float(open_.iloc[-1]), float(high.iloc[-1]), float(low.iloc[-1]), float(close.iloc[-1])
    o0, c0 = float(open_.iloc[-2]), float(close.iloc[-2])
    body1 = abs(c1 - o1)
    rng1 = max(1e-6, h1 - l1)
    if body1 / rng1 < 0.12:
        patterns.append("DOJI")
    lower_wick = min(o1, c1) - l1
    upper_wick = h1 - max(o1, c1)
    if lower_wick >= 2.0 * max(body1, 0.05) and upper_wick <= body1:
        patterns.append("HAMMER_BULLISH_REJECTION")
    if c0 < o0 and c1 > o1 and c1 >= o0 and o1 <= c0:
        patterns.append("BULLISH_ENGULFING")
    if c0 > o0 and c1 < o1 and o1 >= c0 and c1 <= o0:
        patterns.append("BEARISH_ENGULFING")

    avg_vol_20 = float(volume.tail(20).mean()) if len(volume) >= 20 else float(volume.mean())
    vol_breakout = bool(avg_vol_20 > 0 and float(volume.iloc[-1]) > 1.8 * avg_vol_20)

    # Pivot Support / Resistance from last 20 completed bars & swing HH/HL vs LH/LL structure
    support = round(float(low.tail(20).min()), 2)
    resistance = round(float(high.tail(20).max()), 2)
    hh_hl_structure = False
    lh_ll_structure = False
    if len(work) >= 16:
        rec_h = float(high.iloc[-6:].max())
        rec_l = float(low.iloc[-6:].min())
        pri_h = float(high.iloc[-12:-6].max())
        pri_l = float(low.iloc[-12:-6].min())
        hh_hl_structure = rec_h > pri_h and rec_l >= pri_l
        lh_ll_structure = rec_l < pri_l and rec_h <= pri_h

    prev_5_high = round(float(high.iloc[-6:-1].max()), 2) if len(work) >= 6 else None
    prev_5_low = round(float(low.iloc[-6:-1].min()), 2) if len(work) >= 6 else None

    # Composite directional signal across completed bar state
    score = 0.0
    e9, e20, e21, e50 = float(ema9.iloc[-1]), float(ema20.iloc[-1]), float(ema21.iloc[-1]), float(ema50.iloc[-1])
    e200 = round(float(ema200.iloc[-1]), 2) if ema200 is not None else None
    rsi_v = float(rsi_series.iloc[-1])
    macd_h = float(macd_hist.iloc[-1])
    adx_v = float(adx14.iloc[-1])
    st_bull = int(st_dir[-1]) == 1

    if e9 > e21:
        score += 20.0
    else:
        score -= 20.0
    if c1 > e50:
        score += 15.0
    else:
        score -= 15.0
    if st_bull:
        score += 25.0
    else:
        score -= 25.0
    if macd_h > 0:
        score += 15.0
    else:
        score -= 15.0
    if vwap_val is not None:
        score += 15.0 if c1 >= vwap_val else -15.0
    if rsi_v >= 60:
        score += 10.0
    elif rsi_v <= 40:
        score -= 10.0

    # Trend strength dampening when ADX indicates range-bound chop
    if adx_v < 15.0:
        score *= 0.6

    return {
        "timeframe": timeframe,
        "available": True,
        "is_candle_completed": not include_incomplete_latest,
        "has_incomplete_forming_candle": has_incomplete_tail,
        "candle_close": round(c1, 2),
        "rsi_14": round(rsi_v, 2),
        "macd": round(float(macd_line.iloc[-1]), 3),
        "macd_signal": round(float(macd_signal.iloc[-1]), 3),
        "macd_hist": round(macd_h, 3),
        "vwap": round(vwap_val, 2) if vwap_val is not None else None,
        "ema_9": round(e9, 2),
        "ema_20": round(e20, 2),
        "ema_21": round(e21, 2),
        "ema_50": round(e50, 2),
        "ema_200": e200,
        "hh_hl_structure": hh_hl_structure,
        "lh_ll_structure": lh_ll_structure,
        "prev_5_high": prev_5_high,
        "prev_5_low": prev_5_low,
        "supertrend": round(float(st_vals[-1]), 2) if not np.isnan(st_vals[-1]) else None,
        "supertrend_dir": "UP" if st_bull else "DOWN",
        "atr_14": round(float(atr14.iloc[-1]), 2),
        "bb_upper": round(float(bb_upper.iloc[-1]), 2) if not np.isnan(bb_upper.iloc[-1]) else None,
        "bb_mid": round(float(bb_mid.iloc[-1]), 2) if not np.isnan(bb_mid.iloc[-1]) else None,
        "bb_lower": round(float(bb_lower.iloc[-1]), 2) if not np.isnan(bb_lower.iloc[-1]) else None,
        "adx_14": round(adx_v, 2),
        "support": support,
        "resistance": resistance,
        "patterns": patterns,
        "volume_breakout": vol_breakout,
        "normalized_technical_score": round(max(-100.0, min(100.0, score)), 2),
    }


def analyze_multi_timeframe_technicals(candles_by_tf: dict[str, pd.DataFrame]) -> dict[str, Any]:
    reports = {
        tf: compute_indicators_for_df(candles_by_tf[tf], tf)
        for tf in SUPPORTED_TIMEFRAMES
        if tf in candles_by_tf
    }
    valid_scores = [
        r["normalized_technical_score"] for r in reports.values() if r.get("available")
    ]
    composite = round(sum(valid_scores) / len(valid_scores), 2) if valid_scores else None
    return {
        "available": bool(valid_scores),
        "composite_technical_score": composite,
        "timeframes": reports,
    }
