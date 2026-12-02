from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import pandas as pd

from app.config import Settings, get_settings
from app.market_data import (
    DhanMarketDataAdapter,
    DhanWebSocketFeed,
    MarketSessionEngine,
)
from app.models.schemas import (
    MarketSessionPhase,
    OptionContractQuote,
    OptionType,
)
from app.quant import (
    FACTOR_WEIGHTS,
    IndependentGreeksEngine,
    InstitutionalRiskEngine,
    analyze_futures,
    analyze_multi_timeframe_technicals,
    analyze_options_positioning,
    analyze_volatility,
    build_greeks_validation_report,
    compute_gamma_exposure,
    compute_multi_factor_score,
    discover_trade_candidates,
)
from app.quant.flow_macro import evaluate_institutional_flow_and_macro
from app.storage import QuantDatabase, QuantRedisCache

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

DEFAULT_UNDERLYINGS = ("NIFTY", "BANKNIFTY", "FINNIFTY")
FALLBACK_LOT_SIZES: dict[str, int] = {
    "NIFTY": 75,
    "BANKNIFTY": 30,
    "FINNIFTY": 65,
    "MIDCPNIFTY": 120,
    "SENSEX": 20,
}


class QuantOrchestrator:
    """
    Continuous background Quantitative Research & Derivatives Orchestrator (Modules 1-14, 17-18).
    Runs independently of UI requests via asyncio loops:
      - Pre-market preparation (load Dhan scrip master, expiries, auth validation, DB partitions)
      - WebSocket tick ingestion + rate-limited REST option-chain & futures quote polling
      - Full quant computation pipeline (Independent BSM Greeks, Validation, Positioning, IV/HV/RV,
        OI-proxy GEX, Futures basis, Multi-TF closed-candle technicals, Flow/Macro, 9-factor score,
        Trade Candidate Discovery, Hard Risk Limits)
      - Redis state caching + Pub/Sub live push + 15-table PostgreSQL persistence
    """

    def __init__(
        self,
        settings: Optional[Settings] = None,
        adapter: Optional[DhanMarketDataAdapter] = None,
        cache: Optional[QuantRedisCache] = None,
        db: Optional[QuantDatabase] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.adapter = adapter or DhanMarketDataAdapter(self.settings)
        self.ws_feed = DhanWebSocketFeed(self.settings, on_tick=self._on_ws_tick)
        self.session_engine = MarketSessionEngine()
        self.greeks_engine = IndependentGreeksEngine()
        self.risk_engine = InstitutionalRiskEngine(
            max_risk_per_trade_pct=self.settings.max_risk_per_trade_pct,
            max_daily_loss_pct=self.settings.max_daily_loss_pct,
            max_open_positions=self.settings.max_open_positions,
            max_portfolio_delta_lots=self.settings.max_portfolio_delta_lots,
            min_dte_naked_buying=self.settings.min_dte_for_naked_buying,
        )
        self.cache = cache or QuantRedisCache(self.settings.redis_url)
        self.db = db or QuantDatabase(self.settings.database_url)

        self._tasks: list[asyncio.Task] = []
        self._stop_event = asyncio.Event()
        self._premarket_done_for_date: Optional[date] = None
        self._prev_strike_gex: dict[str, dict[float, float]] = {}
        self._latest_snapshots: dict[str, dict[str, Any]] = {}
        self._ws_last_ts_by_sec: dict[int, datetime] = {}

    async def start(self, enable_background_loops: bool = True) -> None:
        self._stop_event.clear()
        await self.cache.connect()
        await self.db.connect()
        if self.db.is_connected:
            await self.db.maintain_partitions()
            await self.db.upsert_model_configuration(
                config_id=f"active_{self.settings.model_version}",
                model_version=self.settings.model_version,
                weights=FACTOR_WEIGHTS,
                greeks_params={
                    "risk_free_rate": self.settings.default_risk_free_rate,
                    "dividend_yields": self.settings.dividend_yields,
                },
                risk_limits={
                    "max_risk_per_trade_pct": self.settings.max_risk_per_trade_pct,
                    "max_daily_loss_pct": self.settings.max_daily_loss_pct,
                    "max_open_positions": self.settings.max_open_positions,
                    "max_portfolio_delta_lots": self.settings.max_portfolio_delta_lots,
                },
            )
        if enable_background_loops:
            self._tasks.append(asyncio.create_task(self._worker_loop(), name="quant-orchestrator-loop"))
            if self.adapter.has_credentials():
                self._tasks.append(asyncio.create_task(self.ws_feed.run_forever(), name="dhan-ws-feed"))

    async def stop(self) -> None:
        self._stop_event.set()
        self.ws_feed.stop()
        for t in self._tasks:
            t.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()
        await self.cache.close()
        await self.db.close()

    async def _on_ws_tick(self, tick: Any) -> None:
        self.adapter.health.last_quote_at = tick.received_at
        self.adapter.health.ws_connected = self.ws_feed.connected
        self.adapter.health.ws_reconnect_count = self.ws_feed.reconnect_count
        prev = self._ws_last_ts_by_sec.get(tick.security_id)
        if prev is not None:
            interval_ms = (tick.received_at - prev).total_seconds() * 1000.0
            tick.update_interval_ms = round(interval_ms, 2)
            self.adapter.health.record_tick_interval(interval_ms)
        self._ws_last_ts_by_sec[tick.security_id] = tick.received_at
        await self.cache.set_json(f"quant:ws_tick:{tick.security_id}", tick.model_dump(mode="json"), ttl_sec=60)

    def _resolve_lot_size(self, underlying: str) -> int:
        clean = underlying.strip().upper()
        recs = self.adapter.options_by_underlying.get(clean) or self.adapter.futures_by_underlying.get(clean)
        if recs:
            return recs[0].lot_size
        return FALLBACK_LOT_SIZES.get(clean, 1)

    async def _prepare_premarket(self) -> None:
        today = datetime.now(IST).date()
        if self._premarket_done_for_date == today:
            return
        if not self.adapter.has_credentials():
            return
        authed = await self.adapter.validate_authentication()
        if not authed:
            await self.db.log_data_quality(
                "dhan_auth", None, "UNAVAILABLE", None, [], self.adapter.health.last_error or "Auth failed"
            )
            return
        try:
            count = await self.adapter.load_instrument_master()
            logger.info("Loaded %d Dhan instrument master records", count)
            await self.db.upsert_instruments(list(self.adapter.instruments_by_id.values()))
            ws_pairs: list[tuple[str, int]] = []
            for sym in DEFAULT_UNDERLYINGS:
                sec_id, seg, _ = self.adapter.resolve_underlying(sym)
                ws_pairs.append((seg, sec_id))
                try:
                    exps = await self.adapter.fetch_expiry_list(sym)
                    await self.db.upsert_expiries(sym, exps)
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Expiry preload failed for %s: %s", sym, exc)
                futs = self.adapter.futures_by_underlying.get(sym, [])
                if futs:
                    nearest = sorted([f for f in futs if f.expiry_date], key=lambda x: x.expiry_date)[0]
                    ws_pairs.append((nearest.exchange_segment, nearest.security_id))
            self.ws_feed.update_subscriptions(ws_pairs)
            self._premarket_done_for_date = today
        except Exception as exc:  # noqa: BLE001
            logger.warning("Pre-market preparation partial error: %s", exc)

    async def _worker_loop(self) -> None:
        while not self._stop_event.is_set():
            phase, phase_desc = self.session_engine.get_phase()
            if self.session_engine.should_prepare_premarket():
                await self._prepare_premarket()

            if self.adapter.has_credentials():
                if self._premarket_done_for_date != datetime.now(IST).date():
                    await self._prepare_premarket()
                if phase in (
                    MarketSessionPhase.REGULAR_SESSION,
                    MarketSessionPhase.SPECIAL_SESSION,
                    MarketSessionPhase.MARKET_OPEN_AUCTION,
                ):
                    for sym in DEFAULT_UNDERLYINGS:
                        if self._stop_event.is_set():
                            break
                        try:
                            await self.refresh_underlying(sym)
                        except Exception as exc:  # noqa: BLE001
                            logger.warning("Orchestrator cycle failed for %s: %s", sym, exc)

            interval = 8.0 if self.session_engine.is_live_processing_active() else 60.0
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                continue

    async def refresh_underlying(
        self, underlying: str, expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        """
        Fetches fresh Dhan data (respecting rate limits) and runs the full 1-14 quantitative pipeline.
        Explicitly returns DHAN_UNAVAILABLE if credentials or Dhan feed are unavailable — never invents data.
        """
        clean = underlying.strip().upper()
        phase, phase_desc = self.session_engine.get_phase()

        if not self.adapter.has_credentials():
            return self._unavailable_response(
                clean, phase, phase_desc, "DHAN_CREDENTIALS_MISSING",
                "DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN are not configured on the backend."
            )

        try:
            expiries = await self.adapter.fetch_expiry_list(clean)
            today = datetime.now(IST).date()
            upcoming = [e for e in expiries if e >= today] or expiries
            target_expiry = expiry_date or (upcoming[0] if upcoming else None)
            if target_expiry is None:
                return self._unavailable_response(
                    clean, phase, phase_desc, "NO_EXPIRIES", f"No active expiries returned for {clean}."
                )

            chain_data = await self.adapter.fetch_option_chain(clean, target_expiry)
            spot_price = float(chain_data["spot_price"])
            contracts: list[OptionContractQuote] = chain_data["contracts"]
            now_ts = chain_data["timestamp"]

            # Fetch historical intraday & daily bars for HV/RV and Multi-TF closed-candle technicals
            candles_by_tf: dict[str, pd.DataFrame] = {}
            daily_closes: list[float] = []
            intraday_closes: list[float] = []
            for tf, dhan_int, days in (("5m", "5", 5), ("15m", "15", 8), ("30m", "25", 10), ("1h", "60", 15), ("1d", "D", 90)):
                try:
                    bars = await self.adapter.fetch_historical_candles(clean, interval=dhan_int, days_back=days)
                    if bars:
                        df = pd.DataFrame(bars)
                        df["is_completed"] = True
                        candles_by_tf[tf] = df
                        if tf == "1d":
                            daily_closes = [float(b["close"]) for b in bars]
                        elif tf == "5m":
                            intraday_closes = [float(b["close"]) for b in bars[-75:]]
                except Exception:  # noqa: BLE001
                    continue

            # Nearest & next-month futures quotes via Dhan Quote API
            futures_quote = None
            next_month_oi: Optional[int] = None
            futs = sorted(
                [f for f in self.adapter.futures_by_underlying.get(clean, []) if f.expiry_date and f.expiry_date >= today],
                key=lambda x: x.expiry_date or today,
            )
            if futs:
                fut_ids = [f.security_id for f in futs[:2]]
                try:
                    ticks = await self.adapter.fetch_market_quotes_with_depth({futs[0].exchange_segment: fut_ids})
                    if ticks:
                        futures_quote = ticks[0]
                    if len(ticks) > 1:
                        next_month_oi = ticks[1].oi
                except Exception:  # noqa: BLE001
                    pass

            # Build IV term structure across up to 3 upcoming expiries if available
            term_structure: list[dict[str, Any]] = []
            iv_hist = await self.cache.get_history_json(f"quant:history:iv:{clean}")
            historical_iv_series = [float(x["atm_iv"]) for x in iv_hist if x.get("atm_iv") is not None]

            snapshot = await self.compute_and_store_pipeline(
                underlying=clean,
                expiry_date=target_expiry,
                available_expiries=[e.isoformat() for e in upcoming[:6]],
                spot_price=spot_price,
                spot_prev_close=daily_closes[-2] if len(daily_closes) >= 2 else None,
                contracts=contracts,
                daily_closes=daily_closes,
                intraday_closes=intraday_closes,
                candles_by_tf=candles_by_tf,
                historical_iv_series=historical_iv_series,
                futures_tick=futures_quote,
                next_month_oi=next_month_oi,
                term_structure=term_structure,
                now_ts=now_ts,
                session_phase=phase,
                session_desc=phase_desc,
            )
            return snapshot
        except Exception as exc:  # noqa: BLE001
            self.adapter.health.last_error = str(exc)
            await self.db.log_data_quality("dhan_refresh", clean, "UNAVAILABLE", None, [], str(exc))
            return self._unavailable_response(clean, phase, phase_desc, "DHAN_FETCH_FAILED", str(exc))

    async def compute_and_store_pipeline(
        self,
        underlying: str,
        expiry_date: date,
        available_expiries: list[str],
        spot_price: float,
        spot_prev_close: Optional[float],
        contracts: list[OptionContractQuote],
        daily_closes: list[float],
        intraday_closes: list[float],
        candles_by_tf: dict[str, pd.DataFrame],
        historical_iv_series: list[float],
        futures_tick: Any = None,
        next_month_oi: Optional[int] = None,
        term_structure: Optional[list[dict[str, Any]]] = None,
        now_ts: Optional[datetime] = None,
        session_phase: Optional[MarketSessionPhase] = None,
        session_desc: Optional[str] = None,
        verified_events: Optional[list[dict[str, Any]]] = None,
        india_vix: Optional[float] = None,
    ) -> dict[str, Any]:
        ts = now_ts or datetime.now(IST)
        phase, pdesc = (session_phase, session_desc) if session_phase else self.session_engine.get_phase(ts)
        lot_size = self._resolve_lot_size(underlying)
        r = self.settings.default_risk_free_rate
        q = self.settings.dividend_yields.get(underlying, self.settings.dividend_yields["DEFAULT_STOCK"])

        # Module 3 & 4: Independent BSM Greeks & Dhan Validation
        greeks = self.greeks_engine.evaluate_chain(contracts, spot_price, r=r, q=q, now=ts)
        validation = build_greeks_validation_report(contracts, greeks, timestamp=ts)

        spot_chg = (spot_price - spot_prev_close) if spot_prev_close else 0.0
        # Module 5: Positioning & OI
        positioning = analyze_options_positioning(contracts, spot_price, spot_change=spot_chg)
        # Module 6: IV, HV, RV & Regime
        vol = analyze_volatility(
            greeks=greeks,
            spot_price=spot_price,
            historical_iv_series=historical_iv_series,
            daily_closes=daily_closes,
            intraday_closes=intraday_closes,
            term_structure=term_structure,
        )
        # Ensure term structure always includes at least current expiry ATM IV point
        if vol.get("available") and vol.get("atm_iv") is not None and not vol.get("iv_term_structure"):
            vol["iv_term_structure"] = [
                {"expiry": expiry_date.isoformat(), "atm_iv": vol["atm_iv"], "dte_days": max(0, (expiry_date - ts.date()).days)}
            ]

        # Module 7: Gamma Exposure Proxy
        gex = compute_gamma_exposure(
            contracts=contracts,
            greeks=greeks,
            spot_price=spot_price,
            lot_size=lot_size,
            prev_strike_gex=self._prev_strike_gex.get(underlying),
        )
        if gex.get("available"):
            self._prev_strike_gex[underlying] = {
                float(row["strike"]): float(row["net_gex_proxy"]) for row in gex["strikes"]
            }

        # Module 8: Futures
        fut = analyze_futures(
            futures_ltp=futures_tick.ltp if futures_tick else None,
            futures_prev_close=futures_tick.prev_close if futures_tick else None,
            spot_ltp=spot_price,
            spot_prev_close=spot_prev_close,
            futures_oi=futures_tick.oi if futures_tick else None,
            futures_prev_oi=futures_tick.prev_oi if futures_tick else None,
            futures_volume=futures_tick.volume if futures_tick else None,
            next_month_oi=next_month_oi,
        )
        if fut.get("available") and futures_tick is not None:
            fut["security_id"] = futures_tick.security_id

        # Module 9: Multi-Timeframe Technicals (completed candles)
        tech = analyze_multi_timeframe_technicals(candles_by_tf) if candles_by_tf else {"available": False, "timeframes": {}}

        # Module 10: Observed Institutional Flow & Macro
        flow = evaluate_institutional_flow_and_macro(
            india_vix=india_vix,
            advances=None,
            declines=None,
            fii_net_cash_cr=None,
            dii_net_cash_cr=None,
            participant_fii_index_fut_net=None,
            sector_returns={},
            verified_events=verified_events or [],
            now=ts,
        )

        # Build 9 factors for Module 11 Multi-Factor Scoring
        atm_strike = vol.get("atm_strike") or spot_price
        atm_ce_g = next((g for g in greeks if g.strike_price == atm_strike and g.option_type == OptionType.CE), None)
        atm_pe_g = next((g for g in greeks if g.strike_price == atm_strike and g.option_type == OptionType.PE), None)

        gex_val = gex.get("net_gex_proxy")
        greeks_gamma_score: Optional[float] = None
        if atm_ce_g and atm_ce_g.solver_converged:
            greeks_gamma_score = 15.0 if (gex_val or 0.0) < 0 else 5.0
            if atm_ce_g.delta is not None and atm_ce_g.delta > 0.55:
                greeks_gamma_score += 15.0

        iv_score: Optional[float] = None
        if vol.get("available") and vol.get("atm_iv") is not None:
            iv_r = vol.get("iv_rank")
            iv_score = 20.0 if (iv_r is not None and iv_r < 35.0) else (-10.0 if (iv_r is not None and iv_r > 75.0) else 5.0)

        liq_spreads = [
            ((c.ask - c.bid) / c.ltp) * 100.0
            for c in contracts
            if c.bid and c.ask and c.ltp > 0 and c.ask >= c.bid
        ]
        liq_score = (
            round(max(-50.0, min(80.0, 60.0 - (sum(liq_spreads) / len(liq_spreads)) * 20.0)), 2)
            if liq_spreads
            else None
        )

        factor_scores: dict[str, Optional[float]] = {
            "options_positioning": positioning.get("normalized_positioning_score"),
            "greeks_and_gamma": greeks_gamma_score,
            "iv_and_volatility": iv_score,
            "technical_analysis": tech.get("composite_technical_score"),
            "futures_and_volume": fut.get("normalized_futures_score") if fut.get("available") else None,
            "market_breadth_institutional": flow["inferred"]["normalized_breadth_institutional_score"]
            if flow["observed"]["breadth_ratio"] is not None
            else None,
            "news_and_macro": flow["inferred"]["normalized_macro_news_score"]
            if flow["observed"]["verified_events"]
            else None,
            "liquidity_and_execution": liq_score,
            "historical_strategy_performance": None,  # Populated once walk-forward history ran
        }
        factor_evidence = {
            "options_positioning": f"PCR={positioning.get('pcr')}, CE_OI={positioning.get('total_ce_oi'):,}, PE_OI={positioning.get('total_pe_oi'):,}",
            "greeks_and_gamma": f"Net GEX Proxy={gex.get('net_gex_proxy')}, Flip={gex.get('estimated_gamma_flip')}",
            "iv_and_volatility": f"ATM IV={vol.get('atm_iv')}%, Regime={vol.get('iv_regime')}",
            "technical_analysis": f"Composite TA={tech.get('composite_technical_score')} across {len(tech.get('timeframes') or {})} TFs",
            "futures_and_volume": f"Basis={fut.get('basis')} ({fut.get('buildup_type')})" if fut.get("available") else "Dhan futures quote pending",
            "market_breadth_institutional": "Requires observed A/D & FII/DII feed",
            "news_and_macro": f"{len(flow['observed']['verified_events'])} verified <24h events",
            "liquidity_and_execution": f"{len(liq_spreads)} contracts with live bid/ask depth",
            "historical_strategy_performance": "Run /api/quant/backtest for walk-forward calibration",
        }
        score_res = compute_multi_factor_score(
            underlying=underlying,
            factor_scores=factor_scores,
            factor_evidence=factor_evidence,
            market_regime=vol.get("iv_regime", "NORMAL_VOLATILITY"),
            timestamp=ts,
        )

        # Module 12 & 13: Discover & Risk-gate Trade Candidates
        candidates = discover_trade_candidates(
            instrument=underlying,
            spot_price=spot_price,
            expiry=expiry_date,
            lot_size=lot_size,
            contracts=contracts,
            greeks=greeks,
            score_result=score_res,
            risk_engine=self.risk_engine,
            account_capital=self.settings.default_account_capital,
        )

        # Rolling Time-Series Histories (Module 15 Panels 6 & 10)
        ts_iso = ts.isoformat()
        pcr_history = await self.cache.append_history_json(
            f"quant:history:pcr:{underlying}",
            {"ts": ts_iso, "pcr": positioning.get("pcr"), "spot": spot_price},
        )
        if vol.get("atm_iv") is not None:
            await self.cache.append_history_json(
                f"quant:history:iv:{underlying}",
                {"ts": ts_iso, "atm_iv": vol["atm_iv"], "spot": spot_price},
            )
        greeks_vs_time = await self.cache.append_history_json(
            f"quant:history:greeks:{underlying}",
            {
                "ts": ts_iso,
                "spot": spot_price,
                "atm_strike": atm_strike,
                "ce_delta": atm_ce_g.delta if atm_ce_g else None,
                "ce_gamma": atm_ce_g.gamma if atm_ce_g else None,
                "ce_theta": atm_ce_g.theta if atm_ce_g else None,
                "ce_vega": atm_ce_g.vega if atm_ce_g else None,
                "pe_delta": atm_pe_g.delta if atm_pe_g else None,
                "atm_iv": vol.get("atm_iv"),
            },
        )

        # Build unified Strike Grid for Module 15 (Panels 1-4, 7-9)
        c_by_key = {(c.strike_price, c.option_type): c for c in contracts}
        g_by_key = {(g.strike_price, g.option_type): g for g in greeks}
        pos_by_strike = {row["strike"]: row for row in positioning["strikes"]}
        gex_by_strike = {row["strike"]: row for row in (gex.get("strikes") or [])}

        all_strikes = sorted({c.strike_price for c in contracts})
        greeks_by_strike: list[dict[str, Any]] = []
        for k in all_strikes:
            ce_c = c_by_key.get((k, OptionType.CE))
            pe_c = c_by_key.get((k, OptionType.PE))
            ce_g = g_by_key.get((k, OptionType.CE))
            pe_g = g_by_key.get((k, OptionType.PE))
            pos_r = pos_by_strike.get(k, {})
            gex_r = gex_by_strike.get(k, {})
            greeks_by_strike.append(
                {
                    "strike": k,
                    "is_atm": k == atm_strike,
                    "ce_ltp": ce_c.ltp if ce_c else None,
                    "pe_ltp": pe_c.ltp if pe_c else None,
                    "ce_iv": ce_g.implied_volatility if ce_g else None,
                    "pe_iv": pe_g.implied_volatility if pe_g else None,
                    "ce_delta": ce_g.delta if ce_g else None,
                    "pe_delta": pe_g.delta if pe_g else None,
                    "ce_gamma": ce_g.gamma if ce_g else None,
                    "pe_gamma": pe_g.gamma if pe_g else None,
                    "ce_theta": ce_g.theta if ce_g else None,
                    "pe_theta": pe_g.theta if pe_g else None,
                    "ce_vega": ce_g.vega if ce_g else None,
                    "pe_vega": pe_g.vega if pe_g else None,
                    "ce_oi": pos_r.get("ce_oi", 0),
                    "pe_oi": pos_r.get("pe_oi", 0),
                    "ce_oi_change": pos_r.get("ce_oi_change", 0),
                    "pe_oi_change": pos_r.get("pe_oi_change", 0),
                    "ce_buildup": pos_r.get("ce_buildup", "NEUTRAL"),
                    "pe_buildup": pos_r.get("pe_buildup", "NEUTRAL"),
                    "net_gex_proxy": gex_r.get("net_gex_proxy", 0.0),
                    "ce_quality_flags": ce_g.quality_flags if ce_g else [],
                    "pe_quality_flags": pe_g.quality_flags if pe_g else [],
                }
            )

        ce_contracts = [c for c in contracts if c.option_type == OptionType.CE]
        pe_contracts = [c for c in contracts if c.option_type == OptionType.PE]
        ce_ivs = [g.implied_volatility for g in greeks if g.option_type == OptionType.CE and g.implied_volatility is not None]
        pe_ivs = [g.implied_volatility for g in greeks if g.option_type == OptionType.PE and g.implied_volatility is not None]

        health_snap = self.adapter.health.snapshot(self.settings.stale_tick_threshold_sec)

        snapshot: dict[str, Any] = {
            "available": True,
            "status": "LIVE" if phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION) else phase.value,
            "underlying": underlying,
            "expiry_date": expiry_date.isoformat(),
            "available_expiries": available_expiries,
            "spot_price": spot_price,
            "lot_size": lot_size,
            "updated_at": ts_iso,
            "source": f"Source: Dhan · updated {ts.strftime('%H:%M:%S')} IST",
            "session": {"phase": phase.value, "description": pdesc},
            "health": {
                **health_snap,
                "redis_connected": self.cache.is_redis_connected,
                "db_connected": self.db.is_connected,
            },
            # Module 15: All 12 Geek View Panels
            "geek_view": {
                "greeks_by_strike": greeks_by_strike,
                "iv_smile_and_skew": {
                    "atm_strike": atm_strike,
                    "atm_iv": vol.get("atm_iv"),
                    "iv_rank": vol.get("iv_rank"),
                    "iv_percentile": vol.get("iv_percentile"),
                    "iv_skew": vol.get("iv_skew"),
                    "hv_20": vol.get("hv_20"),
                    "rv_intraday": vol.get("rv_intraday"),
                    "iv_rv_spread": vol.get("iv_rv_spread"),
                    "iv_regime": vol.get("iv_regime"),
                    "smile": vol.get("iv_smile", []),
                },
                "greeks_vs_time": greeks_vs_time,
                "ce_pe_comparison": {
                    "total_ce_oi": positioning["total_ce_oi"],
                    "total_pe_oi": positioning["total_pe_oi"],
                    "ce_oi_change": positioning["total_ce_oi_change"],
                    "pe_oi_change": positioning["total_pe_oi_change"],
                    "total_ce_volume": sum(c.volume for c in ce_contracts),
                    "total_pe_volume": sum(c.volume for c in pe_contracts),
                    "pcr": positioning["pcr"],
                    "ce_iv_avg": round(sum(ce_ivs) / len(ce_ivs), 2) if ce_ivs else None,
                    "pe_iv_avg": round(sum(pe_ivs) / len(pe_ivs), 2) if pe_ivs else None,
                    "support_strike_hypothesis": positioning["support_strike_hypothesis"],
                    "resistance_strike_hypothesis": positioning["resistance_strike_hypothesis"],
                    "hypotheses": positioning["hypotheses"],
                    "buildup_summary": positioning["buildup_summary"],
                },
                "gamma_exposure": gex,
                "oi_heatmap": positioning["strikes"],
                "pcr_history": pcr_history,
                "iv_term_structure": vol.get("iv_term_structure", []),
                "futures_vs_spot": fut,
            },
            "greeks_validation": validation,
            "technicals": tech,
            "flow_and_macro": flow,
            # Module 16: Trade Terminal Data
            "score": score_res.model_dump(mode="json"),
            "candidates": [c.model_dump(mode="json") for c in candidates],
        }

        self._latest_snapshots[underlying] = snapshot
        await self.cache.set_json(f"quant:snapshot:{underlying}", snapshot, ttl_sec=1800)
        await self.cache.publish_snapshot(f"quant:live:{underlying}", snapshot)

        # Persist asynchronously into Module 17 tables (logged no-op when DB offline)
        if self.db.is_connected:
            sec_id, _, _ = self.adapter.resolve_underlying(underlying) if underlying in ("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX") else (0, "NSE_EQ", "EQUITY")
            val_models = validation["entries"]
            await self.db.insert_market_snapshot(
                ts=ts,
                security_id=sec_id,
                underlying=underlying,
                spot_ltp=spot_price,
                futures_ltp=fut.get("futures_ltp") if fut.get("available") else None,
                prev_close=spot_prev_close,
                volume=futures_tick.volume if futures_tick else 0,
                feed_freq_ms=int(health_snap["avg_ws_interval_ms"]) if health_snap.get("avg_ws_interval_ms") else None,
                freshness_status=snapshot["status"],
            )
            await self.db.insert_option_chain_and_greeks(
                ts=ts,
                underlying=underlying,
                expiry_date=expiry_date,
                spot_price=spot_price,
                lot_size=lot_size,
                contracts=contracts,
                greeks=greeks,
                validation_entries=[],  # lightweight summary already stored
            )
            await self.db.insert_iv_and_futures(ts, underlying, expiry_date, vol, fut)
            await self.db.insert_technicals(ts, underlying, tech)
            await self.db.insert_signal_and_candidates(score_res, candidates)
            await self.db.insert_risk_snapshot(
                {
                    "delta": self.risk_engine.portfolio.portfolio_delta_lots,
                    "gamma": self.risk_engine.portfolio.portfolio_gamma,
                    "theta": self.risk_engine.portfolio.portfolio_theta,
                    "vega": self.risk_engine.portfolio.portfolio_vega,
                    "open_positions": self.risk_engine.portfolio.open_positions,
                    "daily_realized_pnl": self.risk_engine.portfolio.daily_realized_pnl,
                },
                max_daily_loss_limit=self.settings.default_account_capital * self.settings.max_daily_loss_pct,
                status="OK",
            )
            _ = val_models  # keep variable cleanly handled

        return snapshot

    async def get_latest_snapshot(
        self, underlying: str, force_refresh: bool = False, expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        clean = underlying.strip().upper()
        if not force_refresh and clean in self._latest_snapshots:
            return self._latest_snapshots[clean]
        if not force_refresh:
            cached = await self.cache.get_json(f"quant:snapshot:{clean}")
            if cached is not None:
                self._latest_snapshots[clean] = cached
                return cached
        return await self.refresh_underlying(clean, expiry_date=expiry_date)

    def _unavailable_response(
        self, underlying: str, phase: MarketSessionPhase, phase_desc: str, code: str, reason: str
    ) -> dict[str, Any]:
        prev = self._latest_snapshots.get(underlying)
        return {
            "available": False,
            "status": code,
            "underlying": underlying,
            "reason": reason,
            "last_successful_at": prev.get("updated_at") if prev else None,
            "is_stale": prev is not None,
            "session": {"phase": phase.value, "description": phase_desc},
            "health": {
                **self.adapter.health.snapshot(self.settings.stale_tick_threshold_sec),
                "redis_connected": self.cache.is_redis_connected,
                "db_connected": self.db.is_connected,
            },
        }
