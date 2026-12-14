from __future__ import annotations

import csv
import io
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
from app.models.schemas import MarketSessionPhase, OptionType
from app.quant.backtester import BacktestConfig, run_walk_forward_backtest
from app.quant.bsm_greeks import bsm_price_and_greeks
from app.quant.technical import compute_indicators_for_df
from app.routers import intelligence_router
from app.workers import QuantOrchestrator
from providers.upstox.allowlist import ALLOWED_UPSTOX_REST_PATHS, PROHIBITED_UPSTOX_PATH_KEYWORDS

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


class CsvBacktestRequest(BaseModel):
    instrument: str = "NIFTY"
    strategy: str = "EMA_VWAP_CONFLUENCE"
    csv_text: str = Field(..., min_length=20)
    initial_capital: float = Field(default=500_000.0, gt=0)
    lot_size: int = Field(default=75, ge=1)


class UpstoxConnectRequest(BaseModel):
    api_key: Optional[str] = None
    api_secret: Optional[str] = None
    redirect_uri: Optional[str] = None
    analytics_token: Optional[str] = None
    access_token: Optional[str] = None


class StressSimLeg(BaseModel):
    id: str = "leg_1"
    strike: float = Field(..., gt=0)
    type: Literal["CE", "PE"]
    action: Literal["BUY", "SELL"] = "BUY"
    quantity: int = Field(default=75, ge=1)
    entryPrice: float = Field(..., ge=0)
    iv: float = Field(..., gt=0)


class StressSimRequest(BaseModel):
    underlyingSpot: float = Field(..., gt=0)
    futuresPrice: Optional[float] = Field(default=None, gt=0)
    daysToExpiry: float = Field(..., gt=0)
    riskFreeRate: float = 0.068
    dividendYield: float = 0.012
    pricingModel: Literal["BLACK_76_FUTURES", "BSM_DIVIDEND"] = "BLACK_76_FUTURES"
    dteBasis: int = 365
    legs: list[StressSimLeg] = Field(..., min_length=1)
    spotChangePct: float = -2.0
    ivChangePctPoints: float = 5.0
    daysElapsed: float = 0.0


def _parse_ohlcv_csv_text(csv_text: str) -> list[dict[str, Any]]:
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    if not reader.fieldnames:
        return []
    cols = {c.strip().lower(): c for c in reader.fieldnames if c}
    c_col = next((cols[k] for k in ("close", "ltp", "last") if k in cols), None)
    o_col = next((cols[k] for k in ("open", "o") if k in cols), c_col)
    h_col = next((cols[k] for k in ("high", "h") if k in cols), c_col)
    l_col = next((cols[k] for k in ("low", "l") if k in cols), c_col)
    v_col = next((cols[k] for k in ("volume", "vol", "qty") if k in cols), None)
    t_col = next((cols[k] for k in ("date", "timestamp", "time", "datetime") if k in cols), None)
    if not c_col or not t_col:
        return []
    out: list[dict[str, Any]] = []
    for row in reader:
        try:
            close = float(str(row[c_col]).replace(",", "").strip())
            open_px = float(str(row[o_col]).replace(",", "").strip()) if o_col else close
            high_px = float(str(row[h_col]).replace(",", "").strip()) if h_col else close
            low_px = float(str(row[l_col]).replace(",", "").strip()) if l_col else close
            vol = int(float(str(row[v_col]).replace(",", "").strip())) if v_col and row.get(v_col) else 0
            ts_raw = str(row[t_col]).strip()
            if close <= 0 or not ts_raw:
                continue
            out.append({
                "ts": ts_raw,
                "open": open_px,
                "high": high_px,
                "low": low_px,
                "close": close,
                "volume": vol,
            })
        except (TypeError, ValueError):
            continue
    return out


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
            for k in (
                "pe_ltp", "pe_iv", "pe_delta", "pe_gamma", "pe_theta", "pe_vega", "pe_rho", "pe_oi", "pe_oi_change"
            ):
                out[k] = None
        elif option_type == "PE":
            for k in (
                "ce_ltp", "ce_iv", "ce_delta", "ce_gamma", "ce_theta", "ce_vega", "ce_rho", "ce_oi", "ce_oi_change"
            ):
                out[k] = None
        return out

    filtered_strikes = [shape_row(r) for r in rows if float(r["strike"]) in allowed_strikes]
    filtered_smile = [
        s for s in (gv["iv_smile_and_skew"].get("smile") or []) if float(s["strike"]) in allowed_strikes
    ]
    filtered_skew = [
        s for s in (gv["iv_smile_and_skew"].get("skew_curve") or []) if float(s["strike"]) in allowed_strikes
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
            "iv_smile_and_skew": {
                **gv["iv_smile_and_skew"],
                "smile": filtered_smile,
                "skew_curve": filtered_skew,
            },
            "gamma_exposure": gex_copy,
            "oi_heatmap": oi_heatmap,
        },
        "geek_score": snapshot.get("geek_score"),
        "geek_score_history": snapshot.get("geek_score_history", []),
        "greeks_validation": snapshot["greeks_validation"],
    }


def _causal_backtest_signal(history: pd.DataFrame) -> str:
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
        version="4.0.0",
        description="Institutional Indian Financial Research Engine powered by Upstox Market Data API v2/v3 & Independent BSM Greeks.",
        lifespan=lifespan,
    )
    app.include_router(intelligence_router)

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
        upstox_status = orch.upstox_auth.get_status()
        mkt_connected = upstox_status["auth_status"] == "CONNECTED" or orch.alt_adapter.has_active_provider()
        latest_snap = next(iter(orch._latest_snapshots.values()), None)
        greeks_status = (
            (latest_snap or {}).get("greeks_validation", {}).get("engine_status")
            or ("VALID" if mkt_connected else "INVALID INPUTS")
        )
        return {
            "status": "ok",
            "service": cfg.app_name,
            "model_version": cfg.model_version,
            "data_source": "upstox",
            "upstox_configured": orch.upstox_auth.is_configured(),
            "indicators": {
                "market_data_provider": "CONNECTED" if mkt_connected else "DISCONNECTED",
                "quant_engine": "RUNNING" if getattr(orch, "_running", True) else "STOPPED",
                "greeks_engine": greeks_status,
            },
            "upstox": upstox_status,
            "scheduler": orch.scheduler.get_status(),
            "allowlist": {
                "permitted_rest_paths": list(ALLOWED_UPSTOX_REST_PATHS),
                "prohibited_keywords": list(PROHIBITED_UPSTOX_PATH_KEYWORDS),
                "personal_data_blocked": True,
            },
            "session": {"phase": phase.value, "description": pdesc},
            "health": {
                **orch.ws_feed.get_status(),
                "redis_connected": orch.cache.is_redis_connected,
                "db_connected": orch.db.is_connected,
            },
            "timestamp": datetime.now(IST).isoformat(),
        }

    @app.get("/api/upstox/status")
    async def get_upstox_status() -> dict[str, Any]:
        """Returns strict non-secret Upstox auth & market-data subscription status."""
        return {
            "ok": True,
            "upstox": orch.upstox_auth.get_status(),
            "feed": orch.ws_feed.get_status(),
            "scheduler": orch.scheduler.get_status(),
            "data_quality": orch.validator.get_quality_summary(),
        }

    @app.post("/api/upstox/connect")
    async def connect_upstox_backend(req: UpstoxConnectRequest) -> dict[str, Any]:
        orch.upstox_auth.update_credentials(
            api_key=req.api_key or "",
            api_secret=req.api_secret or "",
            redirect_uri=req.redirect_uri or "",
            analytics_token=req.analytics_token or "",
            access_token=req.access_token or "",
        )
        ok, msg = await orch.upstox_auth.validate_token_and_subscription(force_refresh=True)
        return {"ok": ok, "message": msg, "upstox": orch.upstox_auth.get_status()}

    @app.post("/api/upstox/disconnect")
    async def disconnect_upstox_backend() -> dict[str, Any]:
        orch.upstox_auth.clear_credentials()
        orch.ws_feed.stop()
        return {"ok": True, "message": "Upstox market-data credentials cleared.", "upstox": orch.upstox_auth.get_status()}

    @app.get("/api/quant/data-accuracy")
    async def get_data_accuracy() -> dict[str, Any]:
        return {
            "ok": True,
            "validator": orch.validator.get_quality_summary(),
            "feed": orch.ws_feed.get_status(),
            "upstox": orch.upstox_auth.get_status(),
        }

    @app.get("/api/stocks/intelligence")
    async def get_stock_intel(
        symbol: str = Query(..., min_length=1, max_length=32),
        exchange: str = Query(default="NSE"),
        timeframe: str = Query(default="15m"),
    ) -> dict[str, Any]:
        phase, _ = orch.session_engine.get_phase()
        mkt_open = phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)
        return await orch.stock_intel.get_stock_intelligence(symbol, exchange=exchange, timeframe=timeframe, market_open=mkt_open)

    @app.get("/api/stocks/screener")
    async def get_stock_screener() -> dict[str, Any]:
        phase, _ = orch.session_engine.get_phase()
        mkt_open = phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)
        return await orch.stock_intel.compute_sector_and_screener(market_open=mkt_open)

    @app.get("/api/ipos/live")
    async def get_ipos_live() -> dict[str, Any]:
        return await orch.ipo_provider.fetch_live_ipos()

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

    @app.get("/api/quant/geek-score")
    async def get_geek_score(
        underlying: str = Query(default="NIFTY"),
        expiry: Optional[date] = Query(default=None),
        refresh: bool = Query(default=False),
    ) -> dict[str, Any]:
        snap = await orch.get_latest_snapshot(underlying, force_refresh=refresh, expiry_date=expiry)
        if not snap.get("available"):
            return snap
        return {
            "available": True,
            "status": snap["status"],
            "underlying": snap["underlying"],
            "expiry_date": snap["expiry_date"],
            "spot_price": snap["spot_price"],
            "updated_at": snap["updated_at"],
            "source": snap["source"],
            "geek_score": snap.get("geek_score"),
            "geek_score_history": snap.get("geek_score_history", []),
        }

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
            "geek_score": snap.get("geek_score"),
            "geek_score_history": snap.get("geek_score_history", []),
            "candidates": candidates,
            "top_candidate": candidates[0] if candidates else None,
            "technicals": snap["technicals"],
            "flow_and_macro": snap["flow_and_macro"],
            "execution_enabled": bool(cfg.execution_enabled),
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
        Disabled by default (`ORDER_EXECUTION_ENABLED=false`) and NEVER auto-executes.
        """
        if not cfg.execution_enabled:
            raise HTTPException(
                status_code=403,
                detail="EXECUTION_DISABLED: InvestIQ Research Terminal keeps automatic trade execution disabled.",
            )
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
            raise HTTPException(status_code=503, detail="Live market snapshot unavailable from Upstox.")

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
            df = pd.DataFrame(bars)
        else:
            if not orch.upstox_auth.is_configured():
                raise HTTPException(
                    status_code=503,
                    detail="UPSTOX_UNAVAILABLE: Upstox credentials missing and no historical candles supplied.",
                )
            df = await orch.historical.get_candles_df(req.instrument, timeframe="1d", days=req.days_back)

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

    @app.post("/api/quant/backtest/csv")
    async def run_csv_backtest(req: CsvBacktestRequest) -> dict[str, Any]:
        bars = _parse_ohlcv_csv_text(req.csv_text)
        df = pd.DataFrame(bars)
        if df.empty or len(df) < 30:
            return {
                "available": False,
                "source": "HISTORICAL_CSV_IMPORT",
                "reason": "Need at least 30 valid OHLCV CSV rows (date/timestamp, open, high, low, close) for walk-forward backtesting.",
            }
        df["is_completed"] = True
        bt_cfg = BacktestConfig(initial_capital=req.initial_capital, lot_size=req.lot_size)
        result = run_walk_forward_backtest(df, _causal_backtest_signal, config=bt_cfg)
        run_id = f"BT_CSV_{req.instrument.upper()}_{datetime.now(IST).strftime('%Y%m%d_%H%M%S')}"
        return {
            "run_id": run_id,
            "instrument": req.instrument.upper(),
            "strategy": req.strategy,
            "source": "HISTORICAL_CSV_IMPORT",
            "bars_imported": len(df),
            **result,
        }

    @app.post("/api/quant/stress-simulator")
    async def run_stress_simulator_endpoint(req: StressSimRequest) -> dict[str, Any]:
        """Full non-linear Black-76 / BSM repricing across Spot/Futures, IV, and Time Decay shocks."""
        canonical = [
            {"id": "scen_1", "name": "Scenario 1: Underlying +1%, IV 0", "spot_pct": 1.0, "iv_pp": 0.0, "days": 0.0},
            {"id": "scen_2", "name": "Scenario 2: Underlying -2%, IV +5pp", "spot_pct": -2.0, "iv_pp": 5.0, "days": 0.0},
            {"id": "scen_3", "name": "Scenario 3: Underlying 0%, IV -3pp (T+1d)", "spot_pct": 0.0, "iv_pp": -3.0, "days": 1.0},
            {"id": "scen_4", "name": "Scenario 4: Underlying -5%, IV +10pp", "spot_pct": -5.0, "iv_pp": 10.0, "days": 0.0},
            {
                "id": "custom",
                "name": f"Custom ({req.spotChangePct:+.1f}% Spot, {req.ivChangePctPoints:+.1f}pp IV, T+{req.daysElapsed}d)",
                "spot_pct": req.spotChangePct,
                "iv_pp": req.ivChangePctPoints,
                "days": req.daysElapsed,
            },
        ]
        basis = 252 if req.dteBasis == 252 else 365
        scenarios_out: list[dict[str, Any]] = []
        for sc in canonical:
            shocked_spot = round(req.underlyingSpot * (1.0 + sc["spot_pct"] / 100.0), 2)
            shocked_fut = (
                round(req.futuresPrice * (1.0 + sc["spot_pct"] / 100.0), 2)
                if req.futuresPrice
                else None
            )
            rem_days = max(0.01, req.daysToExpiry - sc["days"])
            t_new = rem_days / float(basis)
            gross_pnl = 0.0
            leg_rows: list[dict[str, Any]] = []
            for leg in req.legs:
                opt_t = OptionType.CE if leg.type == "CE" else OptionType.PE
                new_vol = max(0.01, (leg.iv + sc["iv_pp"]) / 100.0)
                repriced = bsm_price_and_greeks(
                    S=shocked_spot,
                    K=leg.strike,
                    T=t_new,
                    r=req.riskFreeRate,
                    q=req.dividendYield,
                    sigma=new_vol,
                    option_type=opt_t,
                    pricing_model=req.pricingModel,
                    futures_price=shocked_fut,
                    dte_basis=basis,
                )
                sign = 1.0 if leg.action == "BUY" else -1.0
                diff = repriced["price"] - leg.entryPrice
                pnl = round(sign * diff * leg.quantity, 2)
                gross_pnl += pnl
                leg_rows.append(
                    {
                        "legId": leg.id,
                        "strike": leg.strike,
                        "type": leg.type,
                        "originalPrice": leg.entryPrice,
                        "newPrice": round(repriced["price"], 2),
                        "grossPnl": pnl,
                        "delta": round(repriced["delta"], 5),
                        "gamma": round(repriced["gamma"], 6),
                        "theta": round(repriced["theta"], 4),
                        "vega": round(repriced["vega"], 4),
                    }
                )
            scenarios_out.append(
                {
                    "id": sc["id"],
                    "name": sc["name"],
                    "simulatedSpot": shocked_spot,
                    "simulatedDaysToExpiry": round(rem_days, 2),
                    "grossPnl": round(gross_pnl, 2),
                    "legs": leg_rows,
                }
            )
        return {
            "ok": True,
            "pricingModelUsed": req.pricingModel,
            "theoreticalSimulationDisclaimer": "Theoretical Black-76/BSM repricing simulation — NOT executable market P&L.",
            "scenarios": scenarios_out,
        }

    @app.post("/api/quant/reload-credentials")
    async def reload_upstox_credentials(reason: str = "webhook") -> dict[str, Any]:
        return await orch.reload_credentials(reason=reason)

    @app.websocket("/ws/live")
    async def live_quant_ws(websocket: WebSocket, underlying: str = "NIFTY") -> None:
        await websocket.accept()
        clean = orch.instruments.normalize_underlying(underlying)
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
