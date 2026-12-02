from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.schemas import OptionContractQuote, OptionType
from app.quant.bsm_greeks import bsm_price_and_greeks, compute_time_to_expiry_years
from app.workers import QuantOrchestrator

IST = ZoneInfo("Asia/Kolkata")


def _sample_contracts_and_candles(now: datetime):
    exp = date(2026, 12, 10)
    T = compute_time_to_expiry_years(exp, now)
    spot = 24650.0
    contracts = []
    for k in (24550.0, 24650.0, 24750.0):
        ce_p = bsm_price_and_greeks(spot, k, T, 0.068, 0.012, 0.15, OptionType.CE)["price"]
        pe_p = bsm_price_and_greeks(spot, k, T, 0.068, 0.012, 0.16, OptionType.PE)["price"]
        contracts.append(
            OptionContractQuote(
                security_id=int(k * 10 + 1), strike_price=k, expiry_date=exp, option_type=OptionType.CE,
                ltp=ce_p, bid=max(0.5, ce_p - 0.5), ask=ce_p + 0.5, volume=120000, oi=900000, prev_oi=800000, prev_close=ce_p * 0.92,
                dhan_iv=15.2, dhan_delta=0.5,
            )
        )
        contracts.append(
            OptionContractQuote(
                security_id=int(k * 10 + 2), strike_price=k, expiry_date=exp, option_type=OptionType.PE,
                ltp=pe_p, bid=max(0.5, pe_p - 0.5), ask=pe_p + 0.5, volume=140000, oi=1100000, prev_oi=950000, prev_close=pe_p * 1.05,
                dhan_iv=16.1, dhan_delta=-0.5,
            )
        )
    closes = np.linspace(24000.0, spot, 40)
    df = pd.DataFrame({
        "open": closes - 10.0, "high": closes + 25.0, "low": closes - 20.0,
        "close": closes, "volume": np.full(40, 80000), "is_completed": [True] * 40,
    })
    return exp, spot, contracts, df, closes.tolist()


def test_api_reports_dhan_unavailable_without_fabricating_data():
    cfg = Settings(DHAN_CLIENT_ID="", DHAN_ACCESS_TOKEN="", REDIS_URL="", DATABASE_URL="")
    app = create_app(enable_background_loops=False, settings=cfg)
    with TestClient(app) as client:
        h = client.get("/api/quant/health").json()
        assert h["status"] == "ok"
        assert h["data_source"] == "dhan"
        assert h["dhan_credentials_configured"] is False

        gv = client.get("/api/quant/geek-view?underlying=NIFTY").json()
        assert gv["available"] is False
        assert gv["status"] == "DHAN_CREDENTIALS_MISSING"


@pytest.mark.asyncio
async def test_api_geek_view_terminal_execute_and_backtest_with_real_pipeline():
    now = datetime(2026, 12, 1, 11, 30, tzinfo=IST)
    cfg = Settings(
        DHAN_CLIENT_ID="",
        DHAN_ACCESS_TOKEN="",
        REDIS_URL="",
        DATABASE_URL="",
        ORDER_EXECUTION_AUTH_SECRET="super-secret-exec-gate",
    )
    orch = QuantOrchestrator(cfg)
    exp, spot, contracts, df, closes = _sample_contracts_and_candles(now)

    await orch.compute_and_store_pipeline(
        underlying="NIFTY",
        expiry_date=exp,
        available_expiries=[exp.isoformat()],
        spot_price=spot,
        spot_prev_close=24550.0,
        contracts=contracts,
        daily_closes=closes,
        intraday_closes=closes[-20:],
        candles_by_tf={"5m": df, "15m": df, "1d": df},
        historical_iv_series=[12.0, 13.5, 14.0, 15.5, 17.0],
        now_ts=now,
    )

    app = create_app(orchestrator=orch, enable_background_loops=False, settings=cfg)
    with TestClient(app) as client:
        # 1. Geek View with CE filter & strike_window=1
        gv = client.get("/api/quant/geek-view?underlying=NIFTY&option_type=CE&strike_window=1").json()
        assert gv["available"] is True
        assert "Source: Dhan" in gv["source"]
        assert len(gv["geek_view"]["greeks_by_strike"]) <= 3
        assert gv["geek_view"]["greeks_by_strike"][0]["pe_delta"] is None  # filtered out by option_type=CE
        assert gv["geek_view"]["gamma_exposure"]["is_proxy"] is True
        assert gv["greeks_validation"]["compared_contracts"] == 6

        # 2. Trade Terminal & Execution Auth separation
        term = client.get("/api/quant/terminal?underlying=NIFTY").json()
        assert term["available"] is True
        assert term["execution_separated"] is True
        top = term["top_candidate"]
        assert top is not None
        assert top["is_calibrated"] is False
        assert top["confidence"] is None
        assert top["execution_authorized"] is False

        # Unauthorized execution attempt must fail 403
        unauth = client.post(
            "/api/quant/execute",
            json={"candidate_id": top["candidate_id"], "underlying": "NIFTY", "confirm_risk_disclosure": True},
        )
        assert unauth.status_code == 403

        # Authorized execution for risk-approved candidate succeeds (or 422 if top was filtered)
        auth_resp = client.post(
            "/api/quant/execute",
            headers={"X-Execution-Auth": "super-secret-exec-gate"},
            json={"candidate_id": top["candidate_id"], "underlying": "NIFTY", "confirm_risk_disclosure": True},
        )
        assert auth_resp.status_code in (200, 422)

        # 3. Walk-forward Backtest endpoint over causal historical bars
        candle_rows = df.to_dict(orient="records")
        bt = client.post(
            "/api/quant/backtest",
            json={"instrument": "NIFTY", "strategy": "EMA_VWAP_CONFLUENCE", "candles": candle_rows},
        )
        assert bt.status_code == 200
        bt_json = bt.json()
        assert bt_json["available"] is True
        assert bt_json["is_walk_forward"] is True
