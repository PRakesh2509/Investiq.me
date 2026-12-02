from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import date, datetime
from typing import Any, Literal, Optional
from zoneinfo import ZoneInfo

import pandas as pd
from fastapi import FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.config import Settings, get_settings
from app.quant.backtester import BacktestConfig, run_walk_forward_backtest
from app.quant.technical import compute_indicators_for_df
from app.workers import QuantOrchestrator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")


class BacktestRequest(BaseModel):
    instrument: str = "NIFTY"
    strategy: str = "EMA_VWAP_CONFLUENCE"
    days_back: int = Field(default=120, ge=30, le=730)
    initial_capital: float = Field(default=500_000.0, gt=0)
    lot_size: int = Field(default=75, ge=1)
    candles: Optional[list[dict[str, Any]]] = None


class ExecuteAuthorizationRequest(BaseModel):
    candidate_id: str
    underlying: str = "NIFTY"
    confirm_risk_disclosure: bool = False


def _filter_geek_view(
    snapshot: dict[str, Any],
    option_type: Literal["ALL", "CE", "PE"],
    strike_window: Optional[int],
) -> dict[str, Any]:
    gv = snapshot["geek_view"]
    rows = list(gv.get("greeks_by_strike") or [])
    if strike_window and strike_window > 0 and rows:
        spot = float(snapshot.get("spot_price") or 0.0)
        atm_idx = min(range(len(rows)), key=lambda idx: abs(float(rows[idx]["strike"]) - spot))
        lo = max(0, atm_idx - strike_window)
        hi = min(len(rows), atm_idx + strike_window + 1)
        allowed_strikes = {float(r["strike"]) for r in rows[lo:hi]}
    else:
        allowed_strikes = {float(r["strike"]) for r in rows}

    def shape_row(r: dict[str, Any]) -> dict[str, Any]:
        out = dict(r)
        if option_type == "CE":
            for k in ("pe_ltp", "pe_iv", "pe_delta", "pe_gamma", "pe_theta", "pe_vega", "pe_oi", "pe_oi_change"):
                out[k] = None
        elif option_type == "PE":
            for k in ("ce_ltp", "ce_iv", "ce_delta", "ce_gamma", "ce_theta", "ce_vega", "ce_oi", "ce_oi_change"):
                out[k] = None
        return out

    filtered_strikes = [shape_row(r) for r in rows if float(r["strike"]) in allowed_strikes]
    filtered_smile = [
        s for s in (gv["iv_smile_and_skew"].get("smile") or []) if float(s["strike"]) in allowed_strikes
    ]
    gex_copy = dict(gv["gamma_exposure"])
    if gex_copy.get("strikes"):
        gex_copy["strikes"] = [
            s for s in gex_copy["strikes"] if float(s["strike"]) in allowed_strikes
        ]
    oi_heatmap = [
        s for s in (gv.get("oi_heatmap") or []) if float(s["strike"]) in allowed_strikes
    ]

    return {
        "available": True,
        "status": snapshot["status"],
        "underlying": snapshot["underlying"],
        "expiry_date": snapshot["expiry_date"],
        "available_expiries": snapshot.get("available_expiries", []),
        "spot_price": snapshot["spot_price"],
        "lot_size": snapshot["lot_size"],
        "updated_at": snapshot["updated_at"],
        "source": snapshot["source"],
        "session": snapshot["session"],
        "health": snapshot["health"],
        "filter": {"option_type": option_type, "strike_window": strike_window},
        "geek_view": {
            **gv,
            "greeks_by_strike": filtered_strikes,
            "iv_smile_and_skew": {**gv["iv_smile_and_skew"], "smile": filtered_smile},
            "gamma_exposure": gex_copy,
            "oi_heatmap": oi_heatmap,
        },
        "greeks_validation": snapshot["greeks_validation"],
    }


def _causal_backtest_signal(history: pd.DataFrame) -> str:
    """Strictly causal strategy evaluated ONLY on bars <= t (no future peek)."""
    rep = compute_indicators_for_df(history, "1d")
    if not rep.get("available"):
        return "HOLD"
    st = rep.get("supertrend_dir")
    e9 = rep.get("ema_9") or 0.0
    e21 = rep.get("ema_21") or 0.0
    rsi = rep.get("rsi_14") or 50.0
    if st == "UP" and e9 > e21 and 45.0 <= rsi <= 72.0:
        return "BUY_CE"
    if st == "DOWN" and e9 < e21 and 28.0 <= rsi <= 55.0:
        return "BUY_PE"
    return "HOLD"


def create_app(
    orchestrator: Optional[QuantOrchestrator] = None,
    enable_background_loops: bool = True,
    settings: Optional[Settings] = None,
) -> FastAPI:
    cfg = settings or get_settings()
    orch = orchestrator or QuantOrchestrator(cfg)

    @asynccontextmanager
    async def lifespan(app_inst: FastAPI):
        app_inst.state.orchestrator = orch
        await orch.start(enable_background_loops=enable_background_loops)
        try:
            yield
        finally:
            await orch.stop()

    app = FastAPI(
        title=cfg.app_name,
        version="2.0.0",
        description="Institutional-grade Indian NSE F&O Quantitative Intelligence Engine (DhanHQ v2).",
        lifespan=lifespan,
    )

    origins = [o.strip() for o in cfg.allowed_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins or ["*"],
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    @app.get("/health")
    @app.get("/api/quant/health")
    async def quant_health() -> dict[str, Any]:
        phase, pdesc = orch.session_engine.get_phase()
        return {
            "status": "ok",
            "service": cfg.app_name,
            "model_version": cfg.model_version,
            "data_source": "dhan",
            "dhan_credentials_configured": orch.adapter.has_credentials(),
            "session": {"phase": phase.value, "description": pdesc},
            "health": {
                **orch.adapter.health.snapshot(cfg.stale_tick_threshold_sec),
                "redis_connected": orch.cache.is_redis_connected,
                "db_connected": orch.db.is_connected,
            },
            "timestamp": datetime.now(IST).isoformat(),
        }

    @app.get("/api/quant/geek-view")
    async def get_geek_view(
        underlying: str = Query(default="NIFTY", description="NSE F&O underlying symbol (e.g. NIFTY, BANKNIFTY, RELIANCE)"),
        expiry: Optional[date] = Query(default=None),
        option_type: Literal["ALL", "CE", "PE"] = Query(default="ALL"),
        strike_window: Optional[int] = Query(default=None, ge=1, le=50),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        snap = await orch.get_latest_snapshot(underlying, force_refresh=refresh, expiry_date=expiry)
        if not snap.get("available"):
            return snap
        if expiry is not None and snap.get("expiry_date") != expiry.isoformat():
            snap = await orch.refresh_underlying(underlying, expiry_date=expiry)
            if not snap.get("available"):
                return snap
        return _filter_geek_view(snap, option_type=option_type, strike_window=strike_window)

    @app.get("/api/quant/terminal")
    async def get_trade_terminal(
        underlying: str = Query(default="NIFTY"),
        expiry: Optional[date] = Query(default=None),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        snap = await orch.get_latest_snapshot(underlying, force_refresh=refresh, expiry_date=expiry)
        if not snap.get("available"):
            return snap

        candidates = sorted(
            snap.get("candidates") or [],
            key=lambda c: (bool(c.get("risk_approved")), abs(float(c.get("factor_score") or 0.0))),
            reverse=True,
        )
        return {
            "available": True,
            "status": snap["status"],
            "underlying": snap["underlying"],
            "expiry_date": snap["expiry_date"],
            "available_expiries": snap.get("available_expiries", []),
            "spot_price": snap["spot_price"],
            "lot_size": snap["lot_size"],
            "updated_at": snap["updated_at"],
            "source": snap["source"],
            "session": snap["session"],
            "health": snap["health"],
            "score": snap["score"],
            "candidates": candidates,
            "top_candidate": candidates[0] if candidates else None,
            "technicals": snap["technicals"],
            "flow_and_macro": snap["flow_and_macro"],
            "portfolio_risk": {
                "open_positions": orch.risk_engine.portfolio.open_positions,
                "max_open_positions": orch.risk_engine.max_open_positions,
                "daily_realized_pnl": orch.risk_engine.portfolio.daily_realized_pnl,
                "portfolio_delta_lots": orch.risk_engine.portfolio.portfolio_delta_lots,
                "max_portfolio_delta_lots": orch.risk_engine.max_portfolio_delta_lots,
            },
            "execution_separated": True,
        }

    @app.post("/api/quant/execute")
    async def authorize_execution(
        req: ExecuteAuthorizationRequest,
        x_execution_auth: str = Header(default=""),
    ) -> dict[str, Any]:
        """
        Strict separation between Research/Signal Generation and Trade Execution.
        Requires explicit server secret header + manual confirmation + risk_approved gate.
        """
        expected = cfg.order_execution_auth_secret.strip()
        if not expected or x_execution_auth != expected:
            raise HTTPException(
                status_code=403,
                detail="Execution authorization rejected: valid X-Execution-Auth token required.",
            )
        if not req.confirm_risk_disclosure:
            raise HTTPException(
                status_code=400,
                detail="Explicit risk disclosure confirmation (confirm_risk_disclosure=true) required.",
            )

        snap = await orch.get_latest_snapshot(req.underlying)
        if not snap.get("available"):
            raise HTTPException(status_code=503, detail="Live market snapshot unavailable from Dhan.")

        match = next(
            (c for c in (snap.get("candidates") or []) if c.get("candidate_id") == req.candidate_id),
            None,
        )
        if match is None:
            raise HTTPException(status_code=404, detail=f"Candidate {req.candidate_id} not found.")
        if not match.get("risk_approved"):
            raise HTTPException(
                status_code=422,
                detail={
                    "reason": "Candidate failed hard institutional risk limits.",
                    "rejections": match.get("risk_rejection_reasons", []),
                },
            )

        return {
            "authorized": True,
            "candidate_id": req.candidate_id,
            "instrument": match.get("instrument"),
            "strategy": match.get("strategy"),
            "mode": "AUTHORIZED_RESEARCH_HANDOFF",
            "timestamp": datetime.now(IST).isoformat(),
        }

    @app.post("/api/quant/backtest")
    async def run_backtest(req: BacktestRequest) -> dict[str, Any]:
        bars: list[dict[str, Any]]
        if req.candles is not None:
            bars = req.candles
        else:
            if not orch.adapter.has_credentials():
                raise HTTPException(
                    status_code=503,
                    detail="DHAN_UNAVAILABLE: DhanHQ credentials missing and no historical candles supplied.",
                )
            try:
                bars = await orch.adapter.fetch_historical_candles(
                    req.instrument, interval="D", days_back=req.days_back
                )
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(status_code=502, detail=f"Dhan historical fetch failed: {exc}") from exc

        df = pd.DataFrame(bars)
        if df.empty or len(df) < 30:
            return {
                "available": False,
                "reason": "Need at least 30 historical bars for out-of-sample walk-forward backtest.",
            }

        df["is_completed"] = True
        bt_cfg = BacktestConfig(initial_capital=req.initial_capital, lot_size=req.lot_size)
        result = run_walk_forward_backtest(df, _causal_backtest_signal, config=bt_cfg)
        run_id = f"BT_{req.instrument.upper()}_{datetime.now(IST).strftime('%Y%m%d_%H%M%S')}"

        if orch.db.is_connected and result.get("available"):
            start_d = datetime.now(IST).date()
            end_d = datetime.now(IST).date()
            await orch.db.insert_backtest_result(
                run_id, req.instrument.upper(), req.strategy, start_d, end_d, result
            )
        return {"run_id": run_id, "instrument": req.instrument.upper(), "strategy": req.strategy, **result}

    @app.websocket("/ws/live")
    async def live_quant_ws(websocket: WebSocket, underlying: str = "NIFTY") -> None:
        await websocket.accept()
        clean = underlying.strip().upper()
        try:
            current = await orch.get_latest_snapshot(clean)
            await websocket.send_json({"type": "SNAPSHOT", "payload": current})
            async for msg in orch.cache.subscribe_local():
                if msg.get("underlying") == clean:
                    await websocket.send_json({"type": "LIVE_UPDATE", "payload": msg})
        except WebSocketDisconnect:
            return

    return app


app = create_app()
