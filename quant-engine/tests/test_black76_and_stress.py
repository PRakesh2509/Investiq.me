from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.schemas import OptionContractQuote, OptionType
from app.quant.bsm_greeks import bsm_price_and_greeks, solve_implied_volatility
from app.quant.gamma_exposure import compute_gamma_exposure
from app.quant.quantitative_ai import synthesize_deterministic_quant_brief

IST = ZoneInfo("Asia/Kolkata")


def test_python_black76_parity_and_iv_solver() -> None:
    F = 24850.0
    K = 24800.0
    T = 10.0 / 365.0
    r = 0.068
    sigma = 0.165

    ce = bsm_price_and_greeks(
        S=24800.0, K=K, T=T, r=r, q=0.0, sigma=sigma,
        option_type=OptionType.CE, pricing_model="BLACK_76_FUTURES", futures_price=F,
    )
    pe = bsm_price_and_greeks(
        S=24800.0, K=K, T=T, r=r, q=0.0, sigma=sigma,
        option_type=OptionType.PE, pricing_model="BLACK_76_FUTURES", futures_price=F,
    )
    import math
    D = math.exp(-r * T)
    assert abs((ce["price"] - pe["price"]) - D * (F - K)) < 0.02
    assert abs((ce["delta"] - pe["delta"]) - D) < 1e-4

    solved, ok, method, _ = solve_implied_volatility(
        market_price=ce["price"], S=24800.0, K=K, T=T, r=r, q=0.0,
        option_type=OptionType.CE, pricing_model="BLACK_76_FUTURES", futures_price=F,
    )
    assert ok and solved is not None
    assert abs(solved - sigma) < 1e-3


def test_gross_vs_signed_gex_and_delta_exposure_and_ai_brief() -> None:
    exp = (datetime.now(IST) + timedelta(days=7)).date()
    contracts = [
        OptionContractQuote(trading_symbol="C1", strike_price=24800.0, expiry_date=exp, option_type=OptionType.CE, ltp=180.0, oi=150000, volume=50000),
        OptionContractQuote(trading_symbol="P1", strike_price=24800.0, expiry_date=exp, option_type=OptionType.PE, ltp=165.0, oi=200000, volume=60000),
    ]
    from app.quant.bsm_greeks import IndependentGreeksEngine
    eng = IndependentGreeksEngine()
    greeks = eng.evaluate_chain(contracts, spot_price=24800.0, pricing_model="BLACK_76_FUTURES", futures_price=24850.0)
    gex = compute_gamma_exposure(contracts, greeks, spot_price=24800.0, lot_size=75)
    assert gex["available"] is True
    assert gex["gross_oi_gex"] > abs(gex["net_gex_proxy"])
    assert "delta_exposure" in gex and gex["delta_exposure"]["total_gross_dex"] > 0

    brief = synthesize_deterministic_quant_brief(
        spot_price=24800.0, atm_iv=23.5, hv_20=14.0, iv_skew=3.1,
        pcr_oi=1.33, pcr_volume=1.20, net_gex_proxy=gex["net_gex_proxy"],
        gross_oi_gex=gex["gross_oi_gex"], gamma_flip=None,
        total_net_dex=gex["delta_exposure"]["total_net_dex"], atm_daily_theta=-17.5,
    )
    assert brief["available"] is True
    assert len(brief["observations"]) >= 3


def test_fastapi_stress_simulator_endpoint() -> None:
    app = create_app(enable_background_loops=False, settings=Settings())
    with TestClient(app) as client:
        res = client.post(
            "/api/quant/stress-simulator",
            json={
                "underlyingSpot": 24800,
                "futuresPrice": 24860,
                "daysToExpiry": 7,
                "pricingModel": "BLACK_76_FUTURES",
                "legs": [{"id": "l1", "strike": 24800, "type": "CE", "action": "BUY", "quantity": 75, "entryPrice": 210, "iv": 16.0}],
                "spotChangePct": -3.0,
                "ivChangePctPoints": 6.0,
                "daysElapsed": 1,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["ok"] is True
        assert body["pricingModelUsed"] == "BLACK_76_FUTURES"
        assert len(body["scenarios"]) == 5
