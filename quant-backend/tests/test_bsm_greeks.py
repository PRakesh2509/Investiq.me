from __future__ import annotations

import math
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.models.schemas import OptionContractQuote, OptionType
from app.quant.bsm_greeks import (
    IndependentGreeksEngine,
    bsm_price_and_greeks,
    compute_time_to_expiry_years,
    solve_implied_volatility,
)

IST = ZoneInfo("Asia/Kolkata")


def test_bsm_put_call_parity_and_greeks_signs():
    S, K, T, r, q, sigma = 24500.0, 24500.0, 7.0 / 365.0, 0.068, 0.012, 0.16
    ce = bsm_price_and_greeks(S, K, T, r, q, sigma, OptionType.CE)
    pe = bsm_price_and_greeks(S, K, T, r, q, sigma, OptionType.PE)

    lhs = ce["price"] - pe["price"]
    rhs = S * math.exp(-q * T) - K * math.exp(-r * T)
    assert math.isclose(lhs, rhs, abs_tol=1e-4)

    assert 0.45 < ce["delta"] < 0.65
    assert -0.55 < pe["delta"] < -0.35
    assert math.isclose(ce["delta"] - pe["delta"], math.exp(-q * T), abs_tol=1e-4)
    assert ce["gamma"] > 0 and math.isclose(ce["gamma"], pe["gamma"], abs_tol=1e-7)
    assert ce["vega"] > 0 and math.isclose(ce["vega"], pe["vega"], abs_tol=1e-6)
    assert ce["theta"] < 0
    assert pe["theta"] < 0
    assert ce["rho"] > 0
    assert pe["rho"] < 0


def test_iv_solver_exact_recovery_from_synthetic_price():
    S, K, T, r, q, true_sigma = 25000.0, 25200.0, 14.0 / 365.0, 0.068, 0.012, 0.185
    ce = bsm_price_and_greeks(S, K, T, r, q, true_sigma, OptionType.CE)
    solved, converged, method, flags = solve_implied_volatility(
        market_price=ce["price"], S=S, K=K, T=T, r=r, q=q, option_type=OptionType.CE
    )
    assert converged is True
    assert solved is not None
    assert abs(solved - true_sigma) < 1e-4
    assert flags == []


def test_greeks_engine_flags_microstructure_defects():
    engine = IndependentGreeksEngine()
    now = datetime(2026, 12, 1, 11, 0, tzinfo=IST)
    exp = date(2026, 12, 10)

    # 1. Crossed market (bid > ask) must be rejected cleanly
    crossed = OptionContractQuote(
        strike_price=24500.0, expiry_date=exp, option_type=OptionType.CE,
        ltp=150.0, bid=155.0, ask=148.0, volume=100, oi=5000, prev_oi=4500,
    )
    res_crossed = engine.evaluate_contract(crossed, spot_price=24500.0, now=now)
    assert "CROSSED_MARKET" in res_crossed.quality_flags
    assert res_crossed.solver_converged is False

    # 2. Zero bid & illiquid flags
    illiquid = OptionContractQuote(
        strike_price=25500.0, expiry_date=exp, option_type=OptionType.CE,
        ltp=15.0, bid=0.0, ask=25.0, volume=0, oi=20, prev_oi=20,
    )
    res_ill = engine.evaluate_contract(illiquid, spot_price=24500.0, now=now)
    assert "ZERO_BID" in res_ill.quality_flags
    assert "ILLIQUID_CONTRACT" in res_ill.quality_flags

    # 3. Time to expiry checks NSE 15:30 IST boundary
    t_zero = compute_time_to_expiry_years(date(2026, 12, 1), datetime(2026, 12, 1, 15, 31, tzinfo=IST))
    assert t_zero == 0.0
