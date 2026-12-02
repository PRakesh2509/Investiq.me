from __future__ import annotations

from collections import defaultdict
from typing import Any, Optional

from app.models.schemas import BsmGreeksResult, OptionContractQuote, OptionType


def compute_gamma_exposure(
    contracts: list[OptionContractQuote],
    greeks: list[BsmGreeksResult],
    spot_price: float,
    lot_size: int,
    prev_strike_gex: Optional[dict[float, float]] = None,
) -> dict[str, Any]:
    """
    Gamma Exposure (OI-based Proxy):
      GEX = Signed Position Quantity * Lot Size * Gamma * Underlying Price^2 * 0.01

    Sign & Proxy Convention:
      - Public option-chain Open Interest does not disclose whether dealers are net long or net
        short each strike. By standard market-maker convention proxy (+CE OI, -PE OI), positive
        net gamma dampens realized swings while negative net gamma amplifies moves.
      - Explicitly labeled as `OI_PROXY` — never claimed as exact dealer inventory.
    """
    if spot_price <= 0 or not greeks:
        return {"available": False, "is_proxy": True, "strikes": []}

    g_map = {(g.strike_price, g.option_type): g for g in greeks if g.gamma is not None}
    by_strike: dict[float, dict[str, float]] = defaultdict(
        lambda: {"call_gex": 0.0, "put_gex": 0.0, "call_gamma": 0.0, "put_gamma": 0.0}
    )

    scale = spot_price * spot_price * 0.01
    for c in contracts:
        g = g_map.get((c.strike_price, c.option_type))
        if not g or g.gamma is None:
            continue
        raw_gex = float(c.oi) * float(lot_size) * float(g.gamma) * scale
        entry = by_strike[c.strike_price]
        if c.option_type == OptionType.CE:
            entry["call_gamma"] = g.gamma
            entry["call_gex"] += raw_gex
        else:
            entry["put_gamma"] = g.gamma
            # Dealer proxy sign convention: Puts contribute negative gamma under net-long call / net-short put heuristic
            entry["put_gex"] -= raw_gex

    strikes_out: list[dict[str, Any]] = []
    net_gex_total = 0.0
    max_abs = (-1.0, 0.0)
    prev_map = prev_strike_gex or {}

    for k in sorted(by_strike.keys()):
        row = by_strike[k]
        net = row["call_gex"] + row["put_gex"]
        net_gex_total += net
        if abs(net) > max_abs[0]:
            max_abs = (abs(net), k)
        chg = round(net - prev_map[k], 2) if k in prev_map else None
        strikes_out.append(
            {
                "strike": k,
                "call_gamma": round(row["call_gamma"], 6),
                "put_gamma": round(row["put_gamma"], 6),
                "call_gex_proxy": round(row["call_gex"], 2),
                "put_gex_proxy": round(row["put_gex"], 2),
                "net_gex_proxy": round(net, 2),
                "net_gex_change": chg,
            }
        )

    # Estimate Gamma Flip strike via cumulative/sign transition zero-crossing
    gamma_flip: Optional[float] = None
    for idx in range(len(strikes_out) - 1):
        a = strikes_out[idx]
        b = strikes_out[idx + 1]
        if a["net_gex_proxy"] * b["net_gex_proxy"] < 0:
            da = a["net_gex_proxy"]
            db = b["net_gex_proxy"]
            frac = abs(da) / (abs(da) + abs(db))
            gamma_flip = round(a["strike"] + frac * (b["strike"] - a["strike"]), 2)
            break

    return {
        "available": True,
        "is_proxy": True,
        "proxy_label": "OI_BASED_GEX_PROXY",
        "assumptions": (
            "OI-based GEX proxy uses GEX = Signed_OI * LotSize * Gamma * Spot^2 * 0.01 "
            "(+CE OI, -PE OI). Public OI cannot verify exact dealer inventory."
        ),
        "net_gex_proxy": round(net_gex_total, 2),
        "peak_gamma_concentration_strike": max_abs[1] if max_abs[0] > 0 else None,
        "estimated_gamma_flip": gamma_flip,
        "strikes": strikes_out,
    }
