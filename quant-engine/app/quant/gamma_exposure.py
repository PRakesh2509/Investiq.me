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
    Gamma Exposure (GEX) & Delta Exposure (DEX) Analytics:
      1. Gross OI Gamma Exposure: (CE_OI * |CE_Gamma| + PE_OI * |PE_Gamma|) * LotSize * Spot^2 * 0.01
         Model-free OI concentration metric — makes NO assumption about dealer net long vs short sign.
      2. Assumed Signed Dealer GEX Proxy: (+CE_OI * CE_Gamma - PE_OI * PE_Gamma) * LotSize * Spot^2 * 0.01
         Explicitly labeled as `OI_PROXY` since public OI cannot confirm actual dealer inventory.
      3. Delta Exposure (DEX): OI * LotSize * Delta * Spot (separating CE DEX, PE DEX, Gross & Net DEX).
    """
    if spot_price <= 0 or not greeks:
        return {"available": False, "is_proxy": True, "strikes": []}

    g_map = {(g.strike_price, g.option_type): g for g in greeks if g.gamma is not None}
    by_strike: dict[float, dict[str, float]] = defaultdict(
        lambda: {
            "call_gex": 0.0,
            "put_gex": 0.0,
            "gross_gex": 0.0,
            "call_gamma": 0.0,
            "put_gamma": 0.0,
            "ce_dex": 0.0,
            "pe_dex": 0.0,
        }
    )

    scale = spot_price * spot_price * 0.01
    for c in contracts:
        g = g_map.get((c.strike_price, c.option_type))
        if not g or g.gamma is None:
            continue
        raw_gex = float(c.oi) * float(lot_size) * float(g.gamma) * scale
        entry = by_strike[c.strike_price]
        entry["gross_gex"] += abs(raw_gex)
        dex_val = float(c.oi) * float(lot_size) * float(g.delta or 0.0) * spot_price
        if c.option_type == OptionType.CE:
            entry["call_gamma"] = g.gamma
            entry["call_gex"] += raw_gex
            entry["ce_dex"] += dex_val
        else:
            entry["put_gamma"] = g.gamma
            entry["put_gex"] -= raw_gex
            entry["pe_dex"] += dex_val

    strikes_out: list[dict[str, Any]] = []
    dex_strikes_out: list[dict[str, Any]] = []
    net_gex_total = 0.0
    gross_gex_total = 0.0
    net_dex_total = 0.0
    gross_dex_total = 0.0
    max_abs = (-1.0, 0.0)
    prev_map = prev_strike_gex or {}

    for k in sorted(by_strike.keys()):
        row = by_strike[k]
        net = row["call_gex"] + row["put_gex"]
        gross = row["gross_gex"]
        net_gex_total += net
        gross_gex_total += gross

        net_dex = row["ce_dex"] + row["pe_dex"]
        gross_dex = abs(row["ce_dex"]) + abs(row["pe_dex"])
        net_dex_total += net_dex
        gross_dex_total += gross_dex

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
                "gross_gex_oi": round(gross, 2),
                "net_gex_proxy": round(net, 2),
                "net_gex_change": chg,
            }
        )
        dex_strikes_out.append(
            {
                "strike": k,
                "ce_dex": round(row["ce_dex"], 2),
                "pe_dex": round(row["pe_dex"], 2),
                "net_dex": round(net_dex, 2),
                "gross_dex": round(gross_dex, 2),
            }
        )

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
            "Distinguishes Gross OI GEX = (CE_OI*Gamma + PE_OI*Gamma)*Lot*Spot^2*0.01 from "
            "Assumed Signed Proxy (+CE OI, -PE OI). Public OI cannot confirm actual dealer inventory."
        ),
        "gross_oi_gex": round(gross_gex_total, 2),
        "net_gex_proxy": round(net_gex_total, 2),
        "peak_gamma_concentration_strike": max_abs[1] if max_abs[0] > 0 else None,
        "estimated_gamma_flip": gamma_flip,
        "strikes": strikes_out,
        "delta_exposure": {
            "total_net_dex": round(net_dex_total, 2),
            "total_gross_dex": round(gross_dex_total, 2),
            "methodology": "Contract-level Delta aggregated via OI * LotSize * Delta * Spot across active strikes.",
            "strikes": dex_strikes_out,
        },
    }
