from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import pandas as pd

from app.config import Settings, get_settings, read_shared_market_data_store
from app.market_data.alternative_provider import AlternativeMarketDataAdapter
from app.market_data.session_engine import MarketSessionEngine
from app.models.schemas import MarketSessionPhase, MarketTick, OptionContractQuote, OptionType
from app.quant.bsm_greeks import (
    IndependentGreeksEngine,
    bsm_price_and_greeks,
    compute_time_to_expiry_years,
    summarize_greeks_input_validation,
)
from app.quant.discovery import discover_trade_candidates
from app.quant.flow_macro import evaluate_institutional_flow_and_macro
from app.quant.futures import analyze_futures
from app.quant.gamma_exposure import compute_gamma_exposure
from app.quant.geek_score import compute_geek_score_analysis
from app.quant.greeks_validation import build_greeks_validation_report
from app.quant.positioning import analyze_options_positioning
from app.quant.risk_engine import InstitutionalRiskEngine
from app.quant.scoring import compute_multi_factor_score
from app.quant.technical import analyze_multi_timeframe_technicals
from app.quant.volatility import analyze_volatility
from app.storage.database import QuantDatabase
from app.storage.redis_cache import QuantRedisCache
from providers.upstox import (
    UpstoxAuthManager,
    UpstoxDataValidator,
    UpstoxHistoricalService,
    UpstoxInstrumentsService,
    UpstoxLiveFeedClient,
    UpstoxMarketScheduler,
    UpstoxOptionChainService,
    UpstoxQuotesService,
)
from providers.upstox.upstox_instruments import _stable_id
from providers.ipo_provider import IndependentIpoDataProvider
from providers.stock_intelligence import StockIntelligenceService

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

PRIMARY_INDICES = ("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX")


class QuantOrchestrator:
    """
    Central Asia/Kolkata Quantitative Derivatives & Market Intelligence Orchestrator.
    Operates strictly over authorized Upstox Market Data APIs (never accessing personal
    portfolio, holdings, profile, funds, or order endpoints) and runs InvestIQ's
    independent BSM-Dividend / IV solver, GEX, Volatility, Technicals, Multi-Factor
    Scoring, and Risk Gates autonomously.
    """

    def __init__(
        self,
        settings: Optional[Settings] = None,
        cache: Optional[QuantRedisCache] = None,
        db: Optional[QuantDatabase] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.session_engine = MarketSessionEngine()
        self.validator = UpstoxDataValidator(
            max_live_age_seconds=90.0,
            max_delayed_age_seconds=1200.0,
        )
        self.upstox_auth = UpstoxAuthManager(
            api_key=self.settings.upstox_api_key,
            api_secret=self.settings.upstox_api_secret,
            redirect_uri=self.settings.upstox_redirect_uri,
            analytics_token=self.settings.upstox_analytics_token,
            access_token=self.settings.upstox_access_token,
        )
        self.instruments = UpstoxInstrumentsService(self.upstox_auth)
        self.quotes = UpstoxQuotesService(self.upstox_auth, self.instruments, self.validator)
        self.option_chain = UpstoxOptionChainService(self.upstox_auth, self.instruments, self.validator)
        self.historical = UpstoxHistoricalService(self.upstox_auth, self.instruments, self.validator)
        self.ws_feed = UpstoxLiveFeedClient(
            self.upstox_auth,
            self.instruments,
            self.validator,
            stale_threshold_sec=self.settings.stale_tick_threshold_sec,
        )
        self.ws_feed.set_tick_callback(self._on_ws_tick)
        self.scheduler = UpstoxMarketScheduler(self.upstox_auth, self.instruments, self.session_engine)

        self.alt_adapter = AlternativeMarketDataAdapter(self.settings)
        self.stock_intel = StockIntelligenceService(self.quotes, self.historical, self.instruments)
        self.ipo_provider = IndependentIpoDataProvider()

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

        self._latest_snapshots: dict[str, dict[str, Any]] = {}
        self._prev_strike_gex: dict[str, dict[float, float]] = {}
        self._tasks: list[asyncio.Task[Any]] = []
        self._running: bool = False
        self._last_store_generation: int = 0

    def _apply_store_config(self) -> None:
        shared = read_shared_market_data_store(self.settings)
        self._last_store_generation = int(shared.get("generation") or 0)
        provider = str(shared.get("provider") or "upstox").lower()
        if shared.get("disconnected") or provider == "none":
            self.upstox_auth.clear_credentials()
        elif provider == "upstox":
            self.upstox_auth.update_credentials(
                api_key=shared.get("api_key", ""),
                api_secret=shared.get("api_secret", ""),
                redirect_uri=shared.get("redirect_uri", ""),
                analytics_token=shared.get("analytics_token", ""),
                access_token=shared.get("access_token", ""),
            )

    def _on_ws_tick(self, tick: MarketTick) -> None:
        # In-memory reactive cache update happens inside UpstoxLiveFeedClient; trigger downstream hooks if needed.
        _ = tick

    async def reload_credentials(self, reason: str = "webhook") -> dict[str, Any]:
        self._apply_store_config()
        ok, msg = await self.upstox_auth.validate_token_and_subscription(force_refresh=True)
        logger.info("Reloaded Upstox credentials (reason=%s, ok=%s, msg=%s)", reason, ok, msg)
        return {
            "ok": ok,
            "reason": reason,
            "message": msg,
            "upstox": self.upstox_auth.get_status(),
        }

    async def start(self, enable_background_loops: bool = True) -> None:
        self._running = True
        self._apply_store_config()
        await self.cache.connect()
        await self.db.connect()
        if enable_background_loops:
            self._tasks.append(asyncio.create_task(self._scheduler_loop(), name="upstox-scheduler-loop"))
            self._tasks.append(
                asyncio.create_task(
                    self.ws_feed.start_stream(
                        index_symbols=list(PRIMARY_INDICES),
                        equity_symbols=["RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "SBIN"],
                    ),
                    name="upstox-live-feed",
                )
            )
            self._tasks.append(asyncio.create_task(self._option_chain_poll_loop(), name="upstox-oc-poll"))

    async def stop(self) -> None:
        self._running = False
        self.ws_feed.stop()
        for t in self._tasks:
            t.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()
        await self.cache.close()
        await self.db.close()

    async def _scheduler_loop(self) -> None:
        while self._running:
            try:
                shared = read_shared_market_data_store(self.settings)
                gen = int(shared.get("generation") or 0)
                if gen != self._last_store_generation:
                    await self.reload_credentials(reason=f"store_generation_{gen}")

                async def _postclose() -> dict[str, Any]:
                    await self.db.maintain_partitions(90)
                    return {
                        "accuracy": self.validator.get_quality_summary(),
                        "snapshots_cached": len(self._latest_snapshots),
                    }

                await self.scheduler.step(
                    active_underlyings=list(PRIMARY_INDICES),
                    option_chain_fetcher=self.option_chain,
                    postclose_fn=_postclose,
                )
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning("Scheduler loop tick error: %s", exc)
            await asyncio.sleep(30.0)

    async def _option_chain_poll_loop(self) -> None:
        while self._running:
            try:
                if self.session_engine.is_live_processing_active() and (
                    self.upstox_auth.is_configured() or self.alt_adapter.has_active_provider()
                ):
                    for und in ("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY"):
                        if not self._running:
                            break
                        await self.refresh_underlying(und)
                        await asyncio.sleep(self.settings.upstox_option_chain_min_interval_sec)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.debug("Option chain poll loop error: %s", exc)
            await asyncio.sleep(10.0)

    def _resolve_lot_size(self, underlying: str) -> int:
        return self.instruments.get_lot_size(underlying)

    async def refresh_underlying(
        self, underlying: str = "NIFTY", expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        clean = self.instruments.normalize_underlying(underlying)
        phase, phase_desc = self.session_engine.get_phase()
        market_open = phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)

        use_alt = not self.upstox_auth.is_configured() and self.alt_adapter.has_active_provider()
        if not self.upstox_auth.is_configured() and not use_alt:
            return self._unavailable_response(
                clean,
                phase,
                phase_desc,
                "UPSTOX_CREDENTIALS_MISSING",
                "Upstox Market Data API credentials not configured on backend.",
            )

        if self.upstox_auth.is_configured() and not self.upstox_auth.get_access_token_value():
            ok, msg = await self.upstox_auth.validate_token_and_subscription()
            if not ok and not use_alt:
                return self._unavailable_response(clean, phase, phase_desc, "UPSTOX_OAUTH_REQUIRED", msg)

        try:
            expiries: list[str] = []
            chain_data: Optional[dict[str, Any]] = None
            provider_label = "Upstox Market Data API"

            if use_alt:
                provider_label = self.alt_adapter.provider_name()
                expiries = await self.alt_adapter.fetch_expiries(clean)
                chosen_exp = expiry_date.isoformat() if expiry_date else (expiries[0] if expiries else "")
                if not chosen_exp:
                    return self._unavailable_response(clean, phase, phase_desc, "NO_ACTIVE_EXPIRY", f"No expiries for {clean}.")
                chain_data = await self.alt_adapter.fetch_option_chain(clean, chosen_exp)
            else:
                expiries = await self.option_chain.get_expiries(clean)
                chosen_exp = expiry_date.isoformat() if expiry_date else (expiries[0] if expiries else "")
                if not chosen_exp:
                    status = self.upstox_auth.get_status()
                    return self._unavailable_response(
                        clean,
                        phase,
                        phase_desc,
                        "UPSTOX_EXPIRIES_UNAVAILABLE",
                        status.get("last_error") or f"No active expiries returned by Upstox for {clean}.",
                    )
                chain_data = await self.option_chain.get_option_chain(clean, chosen_exp, market_open=market_open)

            if not chain_data or not chain_data.get("contracts"):
                return self._unavailable_response(
                    clean,
                    phase,
                    phase_desc,
                    "UPSTOX_OPTION_CHAIN_UNAVAILABLE",
                    f"Option chain unavailable for {clean} ({chosen_exp}).",
                )

            contracts: list[OptionContractQuote] = chain_data["contracts"]
            spot_price = float(chain_data["spot_price"])
            ws_tick = self.ws_feed.get_latest_tick(clean)
            if ws_tick and not self.ws_feed.is_tick_stale(clean) and ws_tick.ltp > 0:
                spot_price = ws_tick.ltp

            candles_by_tf: dict[str, pd.DataFrame] = {}
            if not use_alt:
                for tf, days in (("5m", 5), ("15m", 8), ("30m", 10), ("1h", 15), ("1d", 90)):
                    df_tf = await self.historical.get_candles_df(clean, timeframe=tf, days=days)
                    if not df_tf.empty:
                        candles_by_tf[tf] = df_tf
            else:
                for tf, alt_int, days in (("5m", "5", 5), ("15m", "15", 8), ("30m", "25", 10), ("1h", "60", 15), ("1d", "D", 90)):
                    bars = await self.alt_adapter.fetch_historical_candles(clean, interval=alt_int, days_back=days)
                    if bars:
                        candles_by_tf[tf] = pd.DataFrame(bars)

            daily_closes = (
                candles_by_tf["1d"]["close"].astype(float).tolist()
                if "1d" in candles_by_tf and not candles_by_tf["1d"].empty
                else []
            )
            intraday_closes = (
                candles_by_tf["5m"]["close"].astype(float).tolist()
                if "5m" in candles_by_tf and not candles_by_tf["5m"].empty
                else []
            )
            spot_prev_close = daily_closes[-2] if len(daily_closes) >= 2 else None

            iv_rows = await self.cache.get_history_json(f"quant:history:iv:{clean}")
            hist_ivs = [float(x["atm_iv"]) for x in iv_rows if x.get("atm_iv") is not None]

            vix_tick = self.ws_feed.get_latest_tick("INDIAVIX")
            india_vix = vix_tick.ltp if vix_tick and vix_tick.ltp > 0 else None

            # Optional futures quote via Upstox allowlisted F&O quotes
            futures_tick = None
            next_month_oi = None
            if not use_alt and self.instruments.is_loaded:
                futs = self.instruments.get_futures_contracts_for_underlying(clean)
                if futs:
                    fq = await self.quotes.get_quote(futs[0].instrument_key, exchange=futs[0].exchange, segment="FNO", market_open=market_open)
                    if fq and fq.get("ltp"):
                        futures_tick = MarketTick(
                            security_id=_stable_id(futs[0].instrument_key),
                            symbol=futs[0].trading_symbol,
                            exchange_segment=f"{futs[0].exchange}_FO",
                            ltp=float(fq["ltp"]),
                            prev_close=fq.get("prev_close"),
                            volume=int(fq.get("volume") or 0),
                            oi=fq.get("oi"),
                            prev_oi=fq.get("prev_oi"),
                            received_at=datetime.now(IST),
                            data_source="upstox",
                        )

            return await self.compute_and_store_pipeline(
                underlying=clean,
                expiry_date=date.fromisoformat(chosen_exp),
                available_expiries=expiries,
                spot_price=spot_price,
                spot_prev_close=spot_prev_close,
                contracts=contracts,
                daily_closes=daily_closes,
                intraday_closes=intraday_closes,
                candles_by_tf=candles_by_tf,
                historical_iv_series=hist_ivs,
                futures_tick=futures_tick,
                next_month_oi=next_month_oi,
                now_ts=datetime.now(IST),
                session_phase=phase,
                session_desc=phase_desc,
                india_vix=india_vix,
                provider_label=provider_label,
            )
        except Exception as exc:
            logger.exception("Upstox pipeline failed for %s", clean)
            await self.db.log_data_quality("upstox_refresh", clean, "UNAVAILABLE", None, [], str(exc))
            return self._unavailable_response(clean, phase, phase_desc, "MARKET_DATA_FETCH_FAILED", str(exc))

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
        provider_label: str = "Upstox",
    ) -> dict[str, Any]:
        ts = now_ts or datetime.now(IST)
        phase, pdesc = (session_phase, session_desc) if session_phase else self.session_engine.get_phase(ts)
        lot_size = self._resolve_lot_size(underlying)
        r = self.settings.default_risk_free_rate
        q = self.settings.dividend_yields.get(underlying, self.settings.dividend_yields["DEFAULT_STOCK"])

        # Independent BSM Greeks (Delta, Gamma, Theta, Vega, Rho, IV + 2nd-order) & Provider Comparison
        greeks = self.greeks_engine.evaluate_chain(contracts, spot_price, r=r, q=q, now=ts)
        input_validation = summarize_greeks_input_validation(greeks, spot_price)
        validation = build_greeks_validation_report(contracts, greeks, timestamp=ts)
        validation["engine_status"] = input_validation["status"]
        validation["input_validation"] = input_validation

        spot_chg = (spot_price - spot_prev_close) if spot_prev_close else 0.0
        positioning = analyze_options_positioning(contracts, spot_price, spot_change=spot_chg)
        vol = analyze_volatility(
            greeks=greeks,
            spot_price=spot_price,
            historical_iv_series=historical_iv_series,
            daily_closes=daily_closes,
            intraday_closes=intraday_closes,
            term_structure=term_structure,
        )
        if vol.get("available") and vol.get("atm_iv") is not None and not vol.get("iv_term_structure"):
            vol["iv_term_structure"] = [
                {"expiry": expiry_date.isoformat(), "atm_iv": vol["atm_iv"], "dte_days": max(0, (expiry_date - ts.date()).days)}
            ]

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

        tech = analyze_multi_timeframe_technicals(candles_by_tf) if candles_by_tf else {"available": False, "timeframes": {}}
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
            "historical_strategy_performance": None,
        }
        factor_evidence = {
            "options_positioning": f"PCR={positioning.get('pcr')}, CE_OI={positioning.get('total_ce_oi'):,}, PE_OI={positioning.get('total_pe_oi'):,}",
            "greeks_and_gamma": f"Net GEX Proxy={gex.get('net_gex_proxy')}, Flip={gex.get('estimated_gamma_flip')}",
            "iv_and_volatility": f"ATM IV={vol.get('atm_iv')}%, Regime={vol.get('iv_regime')}",
            "technical_analysis": f"Composite TA={tech.get('composite_technical_score')} across {len(tech.get('timeframes') or {})} TFs",
            "futures_and_volume": f"Basis={fut.get('basis')} ({fut.get('buildup_type')})" if fut.get("available") else "Upstox futures quote pending",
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
                "ce_rho": atm_ce_g.rho if atm_ce_g else None,
                "pe_delta": atm_pe_g.delta if atm_pe_g else None,
                "atm_iv": vol.get("atm_iv"),
            },
        )

        c_by_key = {(c.strike_price, c.option_type): c for c in contracts}
        g_by_key = {(g.strike_price, g.option_type): g for g in greeks}
        pos_by_strike = {row["strike"]: row for row in positioning["strikes"]}
        gex_by_strike = {row["strike"]: row for row in (gex.get("strikes") or [])}

        all_strikes = sorted({c.strike_price for c in contracts})
        greeks_by_strike: list[dict[str, Any]] = []
        skew_curve: list[dict[str, Any]] = []
        for k in all_strikes:
            ce_c = c_by_key.get((k, OptionType.CE))
            pe_c = c_by_key.get((k, OptionType.PE))
            ce_g = g_by_key.get((k, OptionType.CE))
            pe_g = g_by_key.get((k, OptionType.PE))
            pos_r = pos_by_strike.get(k, {})
            gex_r = gex_by_strike.get(k, {})
            ce_iv_val = ce_g.implied_volatility if ce_g else None
            pe_iv_val = pe_g.implied_volatility if pe_g else None
            skew_val = round(pe_iv_val - ce_iv_val, 3) if (ce_iv_val is not None and pe_iv_val is not None) else None
            if ce_iv_val is not None or pe_iv_val is not None:
                skew_curve.append({"strike": k, "ce_iv": ce_iv_val, "pe_iv": pe_iv_val, "iv_skew": skew_val})
            greeks_by_strike.append(
                {
                    "strike": k,
                    "is_atm": k == atm_strike,
                    "ce_ltp": ce_c.ltp if ce_c else None,
                    "pe_ltp": pe_c.ltp if pe_c else None,
                    "ce_iv": ce_iv_val,
                    "pe_iv": pe_iv_val,
                    "provider_ce_iv": ce_c.provider_iv if ce_c else None,
                    "provider_pe_iv": pe_c.provider_iv if pe_c else None,
                    "ce_delta": ce_g.delta if ce_g else None,
                    "pe_delta": pe_g.delta if pe_g else None,
                    "ce_gamma": ce_g.gamma if ce_g else None,
                    "pe_gamma": pe_g.gamma if pe_g else None,
                    "ce_theta": ce_g.theta if ce_g else None,
                    "pe_theta": pe_g.theta if pe_g else None,
                    "ce_vega": ce_g.vega if ce_g else None,
                    "pe_vega": pe_g.vega if pe_g else None,
                    "ce_rho": ce_g.rho if ce_g else None,
                    "pe_rho": pe_g.rho if pe_g else None,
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

        # Panel 14: Expiry-wise Greeks across available expiries evaluated at ATM sigma
        atm_sigma = (vol.get("atm_iv") or 14.0) / 100.0
        expiries_for_curve = available_expiries[:5] or [expiry_date.isoformat()]
        expiry_wise_greeks: list[dict[str, Any]] = []
        for exp_str in expiries_for_curve:
            try:
                ed = date.fromisoformat(exp_str[:10])
                t_yrs = max(1.0 / 365.0, compute_time_to_expiry_years(ed, ts))
                ce_e = bsm_price_and_greeks(spot_price, atm_strike, t_yrs, r, q, atm_sigma, OptionType.CE)
                pe_e = bsm_price_and_greeks(spot_price, atm_strike, t_yrs, r, q, atm_sigma, OptionType.PE)
                expiry_wise_greeks.append(
                    {
                        "expiry": ed.isoformat(),
                        "dte_days": round(t_yrs * 365.0, 2),
                        "atm_iv": round(atm_sigma * 100.0, 2),
                        "ce_delta": round(ce_e["delta"], 4),
                        "pe_delta": round(pe_e["delta"], 4),
                        "ce_gamma": round(ce_e["gamma"], 6),
                        "ce_theta": round(ce_e["theta"], 2),
                        "ce_vega": round(ce_e["vega"], 2),
                        "ce_rho": round(ce_e["rho"], 4),
                        "pe_rho": round(pe_e["rho"], 4),
                    }
                )
            except Exception:
                continue

        ce_contracts = [c for c in contracts if c.option_type == OptionType.CE]
        pe_contracts = [c for c in contracts if c.option_type == OptionType.PE]
        ce_ivs = [g.implied_volatility for g in greeks if g.option_type == OptionType.CE and g.implied_volatility is not None]
        pe_ivs = [g.implied_volatility for g in greeks if g.option_type == OptionType.PE and g.implied_volatility is not None]

        freshness_label, _ = self.validator.classify_freshness(
            ts,
            now=ts,
            market_open=(phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)),
            feed_disconnected=(self.upstox_auth.is_configured() and not self.ws_feed.is_connected and phase == MarketSessionPhase.REGULAR_SESSION),
        )
        dte_days_val = max(0.0, (expiry_date - ts.date()).days) + (
            max(0.0, (15.5 - (ts.hour + ts.minute / 60.0)) / 24.0) if expiry_date == ts.date() else 0.0
        )
        mom_pct = (
            ((spot_price - spot_prev_close) / spot_prev_close) * 100.0
            if spot_prev_close and spot_prev_close > 0
            else None
        )
        geek_score = compute_geek_score_analysis(
            instrument=underlying,
            expiry=expiry_date.isoformat(),
            spot_price=spot_price,
            lot_size=lot_size,
            days_to_expiry=dte_days_val,
            contracts=contracts,
            greeks=greeks,
            positioning=positioning,
            gex=gex,
            vol=vol,
            tech=tech,
            fut=fut,
            high_impact_events=len(flow["observed"]["verified_events"]),
            is_stale=(freshness_label == "STALE"),
            data_timestamp=ts_iso,
            calculation_timestamp=ts_iso,
            momentum_pct=mom_pct,
        )
        if geek_score["data_quality"]["status"] != "STALE" and geek_score["eligibility_status"] != "NOT_ASSESSED_INSUFFICIENT_DATA":
            geek_score_history = await self.cache.append_history_json(
                f"quant:history:geek_score:{underlying}",
                {
                    "ts": ts_iso,
                    "spot": spot_price,
                    "ce_score": geek_score["CE_score"],
                    "pe_score": geek_score["PE_score"],
                    "market_regime": geek_score["market_regime"],
                    "eligibility_status": geek_score["eligibility_status"],
                },
            )
        else:
            geek_score_history = await self.cache.get_history_json(f"quant:history:geek_score:{underlying}")

        health_snap = {
            **self.ws_feed.get_status(),
            "upstox_auth": self.upstox_auth.get_status(),
            "redis_connected": self.cache.is_redis_connected,
            "db_connected": self.db.is_connected,
        }

        snapshot: dict[str, Any] = {
            "available": True,
            "status": freshness_label,
            "underlying": underlying,
            "expiry_date": expiry_date.isoformat(),
            "available_expiries": available_expiries,
            "spot_price": spot_price,
            "lot_size": lot_size,
            "updated_at": ts_iso,
            "source": f"Source: {provider_label} · updated {ts.strftime('%H:%M:%S')} IST",
            "session": {"phase": phase.value, "description": pdesc},
            "health": health_snap,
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
                    "skew_curve": skew_curve,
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
                "expiry_wise_greeks": expiry_wise_greeks,
                "futures_vs_spot": fut,
            },
            "greeks_validation": validation,
            "technicals": tech,
            "flow_and_macro": flow,
            "data_quality": self.validator.get_quality_summary(),
            "score": score_res.model_dump(mode="json"),
            "geek_score": geek_score,
            "geek_score_history": geek_score_history,
            "candidates": [c.model_dump(mode="json") for c in candidates],
        }

        self._latest_snapshots[underlying] = snapshot
        await self.cache.set_json(f"quant:snapshot:{underlying}", snapshot, ttl_sec=1800)
        await self.cache.publish_snapshot(f"quant:live:{underlying}", snapshot)

        if self.db.is_connected:
            sec_id = _stable_id(underlying)
            await self.db.insert_market_snapshot(
                ts=ts,
                security_id=sec_id,
                underlying=underlying,
                spot_ltp=spot_price,
                futures_ltp=fut.get("futures_ltp") if fut.get("available") else None,
                prev_close=spot_prev_close,
                volume=futures_tick.volume if futures_tick else 0,
                feed_freq_ms=None,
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
                validation_entries=[],
            )
            await self.db.insert_iv_and_futures(ts, underlying, expiry_date, vol, fut)
            await self.db.insert_technicals(ts, underlying, tech)
            await self.db.insert_signal_and_candidates(score_res, candidates)

        return snapshot

    async def get_latest_snapshot(
        self, underlying: str, force_refresh: bool = False, expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        clean = self.instruments.normalize_underlying(underlying)
        if not force_refresh and clean in self._latest_snapshots:
            snap = dict(self._latest_snapshots[clean])
            # Never emit LIVE if stored snapshot has aged past live threshold
            phase, _ = self.session_engine.get_phase()
            mkt_open = phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)
            updated_dt = self.validator.parse_exchange_timestamp(snap.get("updated_at"))
            freshness, _ = self.validator.classify_freshness(
                updated_dt,
                market_open=mkt_open,
                feed_disconnected=False,
            )
            snap["status"] = freshness
            snap["is_stale"] = freshness == "STALE"
            return snap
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
            "status": "STALE" if prev is not None else code,
            "underlying": underlying,
            "reason": reason,
            "last_successful_at": prev.get("updated_at") if prev else None,
            "last_known_snapshot": prev if prev is not None else None,
            "is_stale": prev is not None,
            "session": {"phase": phase.value, "description": phase_desc},
            "health": {
                **self.ws_feed.get_status(),
                "upstox_auth": self.upstox_auth.get_status(),
                "redis_connected": self.cache.is_redis_connected,
                "db_connected": self.db.is_connected,
            },
        }
