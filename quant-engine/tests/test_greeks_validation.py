from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

from app.models.schemas import OptionContractQuote, OptionType
from app.quant.bsm_greeks import IndependentGreeksEngine, bsm_price_and_greeks, compute_time_to_expiry_years
from app.quant.greeks_validation import build_greeks_validation_report

IST = ZoneInfo("Asia/Kolkata")


def test_greeks_validation_preserves_independent_values():
    now = datetime(2026, 12, 1, 10, 30, tzinfo=IST)
    exp = date(2026, 12, 10)
    T = compute_time_to_expiry_years(exp, now)
    spot = 24650.0
    strike = 24650.0
    theo = bsm_price_and_greeks(spot, strike, T, 0.068, 0.012, 0.145, OptionType.CE)

    c = OptionContractQuote(
        strike_price=strike,
        expiry_date=exp,
        option_type=OptionType.CE,
        ltp=theo["price"],
        bid=theo["price"] - 0.5,
        ask=theo["price"] + 0.5,
        volume=50000,
        oi=1200000,
        prev_oi=1000000,
        provider_iv=16.0,  # Intentionally slightly different from BSM 14.5%
        provider_delta=0.55,
        provider_gamma=theo["gamma"],
        provider_theta=-18.0,
        provider_vega=11.0,
        provider_rho=theo["rho"] + 0.02,
    )
    engine = IndependentGreeksEngine()
    calc = engine.evaluate_chain([c], spot_price=spot, r=0.068, q=0.012, now=now)
    report = build_greeks_validation_report([c], calc, timestamp=now)

    assert report["compared_contracts"] == 1
    entry = report["entries"][0]
    assert entry["provider_iv"] == 16.0
    assert abs(entry["calculated_iv"] - 14.5) < 0.15  # Independent value never overwritten
    assert entry["iv_abs_diff"] is not None
    assert entry["delta_abs_diff"] is not None
    assert entry["rho_abs_diff"] is not None
    assert entry["validation_status"] in ("MATCH", "MINOR_DIVERGENCE")
    assert entry["source"] == "INDEPENDENT_BSM_OVER_UPSTOX_MARKET_DATA"
