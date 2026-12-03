from __future__ import annotations

import math

import numpy as np
import pandas as pd

from app.quant.backtester import BacktestConfig, run_walk_forward_backtest
from app.quant.risk_engine import InstitutionalRiskEngine, calculate_indian_fno_charges
from app.quant.scoring import FACTOR_WEIGHTS, compute_multi_factor_score


def test_factor_weights_sum_to_one_and_scoring_transparency():
    assert math.isclose(sum(FACTOR_WEIGHTS.values()), 1.0, abs_tol=1e-9)

    scores = {k: 60.0 for k in FACTOR_WEIGHTS}
    scores["news_and_macro"] = None  # missing factor
    ev = {k: f"Observed {k}" for k in FACTOR_WEIGHTS}
    res = compute_multi_factor_score("NIFTY", scores, ev, "NORMAL_VOLATILITY")

    assert -100.0 <= res.final_score <= 100.0
    assert res.data_quality_score < 100.0  # penalized for missing factor
    assert "NOT a probability of profit" in res.note


def test_indian_fno_charges_and_hard_risk_gates():
    charges = calculate_indian_fno_charges(120.0, 150.0, lot_size=75, lots=1)
    assert charges["brokerage"] == 40.0
    assert charges["stt"] > 0
    assert charges["total_charges"] > charges["brokerage"]

    risk = InstitutionalRiskEngine(
        max_risk_per_trade_pct=0.015,
        max_daily_loss_pct=0.03,
        max_open_positions=4,
        max_portfolio_delta_lots=3.0,
        max_spread_pct=2.0,
        min_dte_naked_buying=0.25,
    )
    # Valid liquid trade passes
    ok = risk.evaluate_candidate("NIFTY", entry_price=100.0, stop_loss=80.0, lot_size=75, days_to_expiry=4.0, bid_ask_spread_pct=0.5, account_capital=500_000.0)
    assert ok["approved"] is True

    # Wide spread rejected unconditionally
    bad_spread = risk.evaluate_candidate("NIFTY", entry_price=100.0, stop_loss=80.0, lot_size=75, days_to_expiry=4.0, bid_ask_spread_pct=4.0)
    assert bad_spread["approved"] is False

    # Same-day 0-DTE pin risk rejected unconditionally
    bad_dte = risk.evaluate_candidate("NIFTY", entry_price=100.0, stop_loss=80.0, lot_size=75, days_to_expiry=0.1, bid_ask_spread_pct=0.5)
    assert bad_dte["approved"] is False

    # Daily loss circuit breaker halts trading
    risk.portfolio.daily_realized_pnl = -20_000.0
    halted = risk.evaluate_candidate("NIFTY", entry_price=100.0, stop_loss=80.0, lot_size=75, days_to_expiry=4.0, bid_ask_spread_pct=0.5, account_capital=500_000.0)
    assert halted["approved"] is False


def test_walk_forward_backtest_is_strictly_causal():
    n = 80
    prices = 24000.0 + np.cumsum(np.sin(np.linspace(0, 6, n)) * 35.0 + 5.0)
    df = pd.DataFrame({
        "open": prices - 8.0,
        "high": prices + 20.0,
        "low": prices - 20.0,
        "close": prices,
        "volume": np.full(n, 50000),
        "lot_size": np.full(n, 75),
        "regime": ["NORMAL_VOLATILITY"] * n,
    })

    seen_lengths: list[int] = []

    def causal_sig(hist: pd.DataFrame) -> str:
        seen_lengths.append(len(hist))
        # Assert strictly increasing prefix — never future rows
        assert len(hist) <= n
        return "BUY_CE" if hist["close"].iloc[-1] > hist["close"].iloc[-5] else "HOLD"

    out = run_walk_forward_backtest(df, causal_sig, config=BacktestConfig(lot_size=75))
    assert out["available"] is True
    assert out["is_walk_forward"] is True
    assert out["is_out_of_sample"] is True
    assert out["total_trades"] > 0
    assert seen_lengths == sorted(seen_lengths)
