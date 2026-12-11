from __future__ import annotations

import json
import logging
from datetime import date, datetime
from typing import Any, Optional

import asyncpg

from app.models.schemas import (
    BsmGreeksResult,
    GreeksValidationEntry,
    InstrumentRecord,
    MultiFactorScoreResult,
    OptionContractQuote,
    TradeCandidateCard,
)

logger = logging.getLogger(__name__)


class QuantDatabase:
    """
    Async PostgreSQL / TimescaleDB storage layer for all 15 Module 17 tables.
    Operates as a logged no-op when DATABASE_URL is omitted or temporarily unreachable
    so core quantitative analytics can run uninterrupted and re-sync cleanly.
    """

    def __init__(self, database_url: str = "") -> None:
        self._database_url = database_url.strip()
        self._pool: Optional[asyncpg.Pool] = None
        self._connected: bool = False

    @property
    def is_connected(self) -> bool:
        return self._connected and self._pool is not None

    async def connect(self) -> bool:
        if not self._database_url:
            self._connected = False
            return False
        try:
            self._pool = await asyncpg.create_pool(
                dsn=self._database_url,
                min_size=1,
                max_size=6,
                command_timeout=10.0,
            )
            async with self._pool.acquire() as conn:
                await conn.execute("SELECT 1")
            self._connected = True
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("PostgreSQL unavailable (%s); DB persistence in standby.", exc)
            self._pool = None
            self._connected = False
            return False

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None
        self._connected = False

    async def maintain_partitions(self, retention_days: int = 90) -> None:
        if not self.is_connected or self._pool is None:
            return
        try:
            async with self._pool.acquire() as conn:
                await conn.execute("SELECT public.maintain_quant_partitions($1)", retention_days)
        except Exception as exc:  # noqa: BLE001
            logger.debug("Partition maintenance skipped (%s)", exc)

    async def upsert_instruments(self, records: list[InstrumentRecord], limit: int = 2000) -> int:
        if not self.is_connected or self._pool is None or not records:
            return 0
        batch = [
            (
                r.security_id,
                r.exchange_segment,
                r.symbol,
                r.underlying_symbol,
                r.instrument_type,
                r.strike_price,
                r.option_type.value if r.option_type else None,
                r.expiry_date,
                r.lot_size,
                r.tick_size,
            )
            for r in records[:limit]
        ]
        sql = """
            INSERT INTO public.instruments (
              security_id, exchange_segment, symbol, underlying_symbol,
              instrument_type, strike_price, option_type, expiry_date, lot_size, tick_size
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (security_id) DO UPDATE SET
              symbol = EXCLUDED.symbol,
              lot_size = EXCLUDED.lot_size,
              tick_size = EXCLUDED.tick_size,
              is_active = true,
              updated_at = now()
        """
        async with self._pool.acquire() as conn:
            await conn.executemany(sql, batch)
        return len(batch)

    async def upsert_expiries(self, underlying: str, expiries: list[date]) -> None:
        if not self.is_connected or self._pool is None or not expiries:
            return
        rows = [(underlying, d, True, idx == len(expiries) - 1) for idx, d in enumerate(expiries)]
        sql = """
            INSERT INTO public.expiries (underlying_symbol, expiry_date, is_weekly, is_monthly)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (underlying_symbol, expiry_date) DO UPDATE SET
              is_active = true, updated_at = now()
        """
        async with self._pool.acquire() as conn:
            await conn.executemany(sql, rows)

    async def insert_market_snapshot(
        self,
        ts: datetime,
        security_id: int,
        underlying: str,
        spot_ltp: float,
        futures_ltp: Optional[float],
        prev_close: Optional[float],
        volume: int,
        feed_freq_ms: Optional[int],
        freshness_status: str,
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        chg_pct = (
            round(((spot_ltp - prev_close) / prev_close) * 100.0, 4)
            if prev_close and prev_close > 0
            else None
        )
        sql = """
            INSERT INTO public.market_snapshots (
              ts, security_id, underlying_symbol, spot_ltp, futures_ltp,
              prev_close, volume, change_pct, feed_frequency_ms, data_source, freshness_status
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'upstox_feed',$10)
        """
        async with self._pool.acquire() as conn:
            await conn.execute(
                sql,
                ts,
                security_id,
                underlying,
                spot_ltp,
                futures_ltp,
                prev_close,
                volume,
                chg_pct,
                feed_freq_ms,
                freshness_status,
            )

    async def insert_option_chain_and_greeks(
        self,
        ts: datetime,
        underlying: str,
        expiry_date: date,
        spot_price: float,
        lot_size: int,
        contracts: list[OptionContractQuote],
        greeks: list[BsmGreeksResult],
        validation_entries: list[GreeksValidationEntry],
    ) -> None:
        if not self.is_connected or self._pool is None or not contracts:
            return
        oc_rows = [
            (
                ts,
                underlying,
                expiry_date,
                c.strike_price,
                c.option_type.value,
                c.security_id,
                c.ltp,
                c.bid,
                c.ask,
                c.bid_qty,
                c.ask_qty,
                c.volume,
                c.oi,
                c.prev_oi,
                round(((c.oi - c.prev_oi) / c.prev_oi) * 100.0, 2) if c.prev_oi > 0 else None,
                c.provider_iv,
                spot_price,
                lot_size,
            )
            for c in contracts
        ]
        val_map = {(v.strike_price, v.option_type): v for v in validation_entries}
        c_map = {(c.strike_price, c.option_type): c for c in contracts}
        g_rows = []
        for g in greeks:
            c = c_map.get((g.strike_price, g.option_type))
            v = val_map.get((g.strike_price, g.option_type))
            g_rows.append(
                (
                    ts,
                    underlying,
                    expiry_date,
                    g.strike_price,
                    g.option_type.value,
                    g.model_version,
                    spot_price,
                    g.time_to_expiry_years,
                    g.risk_free_rate,
                    g.dividend_yield,
                    g.implied_volatility,
                    g.delta,
                    g.gamma,
                    g.theta,
                    g.vega,
                    g.rho,
                    c.provider_iv if c else None,
                    c.provider_delta if c else None,
                    c.provider_gamma if c else None,
                    c.provider_theta if c else None,
                    c.provider_vega if c else None,
                    c.provider_rho if c else None,
                    v.iv_abs_diff if v else None,
                    v.iv_pct_diff if v else None,
                    v.delta_abs_diff if v else None,
                    v.gamma_abs_diff if v else None,
                    v.rho_abs_diff if v else None,
                    g.pricing_error,
                    g.solver_converged,
                    g.solver_method,
                    ",".join(g.quality_flags) if g.quality_flags else "OK",
                )
            )
        oc_sql = """
            INSERT INTO public.option_chain_snapshots (
              ts, underlying_symbol, expiry_date, strike_price, option_type, security_id,
              ltp, bid, ask, bid_qty, ask_qty, volume, oi, prev_oi, oi_change_pct,
              provider_iv, spot_price, lot_size
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        """
        g_sql = """
            INSERT INTO public.greeks_snapshots (
              ts, underlying_symbol, expiry_date, strike_price, option_type, model_version,
              spot_price, time_to_expiry, risk_free_rate, dividend_yield,
              calc_iv, calc_delta, calc_gamma, calc_theta, calc_vega, calc_rho,
              provider_iv, provider_delta, provider_gamma, provider_theta, provider_vega, provider_rho,
              iv_diff_abs, iv_diff_pct, delta_diff_abs, gamma_diff_abs, rho_diff_abs,
              pricing_error, solver_converged, solver_method, quality_flag
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)
        """
        async with self._pool.acquire() as conn:
            await conn.executemany(oc_sql, oc_rows)
            await conn.executemany(g_sql, g_rows)

    async def insert_iv_and_futures(
        self, ts: datetime, underlying: str, expiry_date: date, vol: dict[str, Any], fut: dict[str, Any]
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        async with self._pool.acquire() as conn:
            if vol.get("available") and vol.get("atm_iv") is not None:
                await conn.execute(
                    """
                    INSERT INTO public.iv_history (
                      ts, underlying_symbol, expiry_date, atm_iv, iv_rank, iv_percentile,
                      iv_skew, hv_20, rv_20, iv_rv_spread, iv_regime, term_structure_slope
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                    """,
                    ts,
                    underlying,
                    expiry_date,
                    vol["atm_iv"],
                    vol.get("iv_rank"),
                    vol.get("iv_percentile"),
                    vol.get("iv_skew"),
                    vol.get("hv_20"),
                    vol.get("rv_intraday"),
                    vol.get("iv_rv_spread"),
                    vol.get("iv_regime", "NORMAL_VOLATILITY"),
                    None,
                )
            if fut.get("available"):
                await conn.execute(
                    """
                    INSERT INTO public.futures_snapshots (
                      ts, underlying_symbol, expiry_date, security_id, futures_ltp, spot_ltp,
                      basis, basis_pct, oi, prev_oi, oi_change, volume, rollover_pct, buildup_type
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
                    """,
                    ts,
                    underlying,
                    expiry_date,
                    int(fut.get("security_id") or 0),
                    fut["futures_ltp"],
                    fut["spot_ltp"],
                    fut["basis"],
                    fut["basis_pct"],
                    fut.get("oi", 0),
                    fut.get("prev_oi", 0),
                    fut.get("oi_change", 0),
                    fut.get("volume", 0),
                    fut.get("rollover_pct"),
                    fut.get("buildup_type", "NEUTRAL"),
                )

    async def insert_technicals(self, ts: datetime, symbol: str, tech_report: dict[str, Any]) -> None:
        if not self.is_connected or self._pool is None or not tech_report.get("available"):
            return
        rows = []
        for tf, r in (tech_report.get("timeframes") or {}).items():
            if not r.get("available"):
                continue
            rows.append(
                (
                    ts,
                    symbol,
                    tf,
                    bool(r.get("is_candle_completed", True)),
                    r["candle_close"],
                    r.get("rsi_14"),
                    r.get("macd"),
                    r.get("macd_signal"),
                    r.get("macd_hist"),
                    r.get("vwap"),
                    r.get("ema_9"),
                    r.get("ema_21"),
                    r.get("ema_50"),
                    r.get("supertrend"),
                    r.get("supertrend_dir"),
                    r.get("atr_14"),
                    r.get("bb_upper"),
                    r.get("bb_mid"),
                    r.get("bb_lower"),
                    r.get("adx_14"),
                    r.get("patterns") or [],
                    bool(r.get("volume_breakout", False)),
                )
            )
        if not rows:
            return
        sql = """
            INSERT INTO public.technical_indicators (
              ts, symbol, timeframe, is_candle_completed, candle_close, rsi_14, macd,
              macd_signal, macd_hist, vwap, ema_9, ema_21, ema_50, supertrend,
              supertrend_dir, atr_14, bb_upper, bb_mid, bb_lower, adx_14, patterns, volume_breakout
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
        """
        async with self._pool.acquire() as conn:
            await conn.executemany(sql, rows)

    async def insert_signal_and_candidates(
        self, score: MultiFactorScoreResult, candidates: list[TradeCandidateCard]
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        top = next((c for c in candidates if c.risk_approved), candidates[0] if candidates else None)
        async with self._pool.acquire() as conn:
            if top:
                sig_id = f"SIG_{score.underlying}_{score.timestamp.strftime('%Y%m%d_%H%M%S')}"
                await conn.execute(
                    """
                    INSERT INTO public.trade_signals (
                      signal_id, ts, underlying_symbol, strategy, direction, option_type,
                      expiry_date, strike_price, ltp, factor_score, bullish_score, bearish_score,
                      market_regime, data_quality_score, confidence, is_calibrated, status, rationale
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
                    ON CONFLICT (signal_id) DO NOTHING
                    """,
                    sig_id,
                    score.timestamp,
                    score.underlying,
                    top.strategy,
                    top.tier,
                    top.option_type.value if top.option_type else None,
                    top.expiry,
                    top.strike,
                    top.ltp,
                    score.final_score,
                    score.bullish_score,
                    score.bearish_score,
                    score.market_regime,
                    score.data_quality_score,
                    top.confidence,
                    top.is_calibrated,
                    "ACTIVE" if top.risk_approved else "NO_TRADE",
                    score.note,
                )
            for c in candidates:
                await conn.execute(
                    """
                    INSERT INTO public.trade_candidates (
                      candidate_id, ts, underlying_symbol, tier, strategy, legs_json,
                      strike_price, expiry_date, option_type, entry_price, stop_loss, target,
                      reward_risk, max_loss, estimated_slippage, transaction_costs,
                      liquidity_score, bid_ask_spread_pct, factor_score, risk_approved,
                      rejection_reasons, reasons_for, reasons_against, invalidation_conditions
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
                    ON CONFLICT (candidate_id) DO NOTHING
                    """,
                    c.candidate_id,
                    score.timestamp,
                    c.instrument,
                    c.tier,
                    c.strategy,
                    json.dumps(c.legs),
                    c.strike,
                    c.expiry,
                    c.option_type.value if c.option_type else None,
                    c.ltp or 0.0,
                    c.stop_loss or 0.0,
                    c.target or 0.0,
                    c.reward_risk or 0.0,
                    c.max_loss or 0.0,
                    c.estimated_slippage,
                    c.transaction_costs,
                    100.0 - (c.bid_ask_spread_pct or 0.0) * 10.0,
                    c.bid_ask_spread_pct or 0.0,
                    c.factor_score,
                    c.risk_approved,
                    c.risk_rejection_reasons,
                    c.reasons_for,
                    c.reasons_against,
                    [c.trade_invalidation],
                )

    async def insert_news_events(self, events: list[dict[str, Any]]) -> None:
        if not self.is_connected or self._pool is None or not events:
            return
        rows = [
            (
                str(e.get("id") or f"{e.get('source')}_{e.get('published_at')}"),
                datetime.fromisoformat(str(e["published_at"]).replace("Z", "+00:00")),
                str(e.get("source") or "UNKNOWN"),
                str(e.get("headline") or ""),
                str(e.get("category") or "MACRO"),
                float(e.get("relevance") or 0.5),
                float(e.get("sentiment") or 0.0),
                str(e.get("event_impact") or "MEDIUM"),
                float(e.get("confidence") or 0.5),
                bool(e.get("is_verified", False)),
                e.get("url"),
            )
            for e in events
            if e.get("published_at")
        ]
        if not rows:
            return
        sql = """
            INSERT INTO public.news_events (
              id, published_at, source, headline, category, relevance_score,
              sentiment_score, event_impact, confidence, is_verified, url
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            ON CONFLICT (id) DO NOTHING
        """
        async with self._pool.acquire() as conn:
            await conn.executemany(sql, rows)

    async def insert_backtest_result(
        self, run_id: str, instrument: str, strategy: str, start_date: date, end_date: date, res: dict[str, Any]
    ) -> None:
        if not self.is_connected or self._pool is None or not res.get("available"):
            return
        sql = """
            INSERT INTO public.backtest_results (
              run_id, instrument, strategy, start_date, end_date, is_walk_forward, is_out_of_sample,
              win_rate, profit_factor, expectancy, avg_profit, avg_loss, max_drawdown_pct,
              sharpe_ratio, sortino_ratio, consecutive_losses, total_trades, total_net_pnl,
              regime_breakdown_json, config_json
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
            ON CONFLICT (run_id) DO NOTHING
        """
        async with self._pool.acquire() as conn:
            await conn.execute(
                sql,
                run_id,
                instrument,
                strategy,
                start_date,
                end_date,
                bool(res.get("is_walk_forward", True)),
                bool(res.get("is_out_of_sample", True)),
                res["win_rate"],
                res["profit_factor"],
                res["expectancy"],
                res["avg_profit"],
                res["avg_loss"],
                res["max_drawdown_pct"],
                res["sharpe_ratio"],
                res["sortino_ratio"],
                res["consecutive_losses"],
                res["total_trades"],
                res["total_net_pnl"],
                json.dumps(res.get("return_by_regime", {})),
                json.dumps(res.get("return_by_strategy", {})),
            )

    async def insert_risk_snapshot(
        self, portfolio_state: dict[str, Any], max_daily_loss_limit: float, status: str
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        sql = """
            INSERT INTO public.risk_metrics (
              portfolio_delta, portfolio_gamma, portfolio_theta, portfolio_vega,
              open_positions_count, daily_realized_pnl, daily_unrealized_pnl,
              max_daily_loss_limit, drawdown_pct, risk_status, details_json
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        """
        async with self._pool.acquire() as conn:
            await conn.execute(
                sql,
                portfolio_state.get("delta", 0.0),
                portfolio_state.get("gamma", 0.0),
                portfolio_state.get("theta", 0.0),
                portfolio_state.get("vega", 0.0),
                portfolio_state.get("open_positions", 0),
                portfolio_state.get("daily_realized_pnl", 0.0),
                0.0,
                max_daily_loss_limit,
                0.0,
                status,
                json.dumps(portfolio_state),
            )

    async def upsert_model_configuration(
        self, config_id: str, model_version: str, weights: dict[str, float], greeks_params: dict[str, Any], risk_limits: dict[str, Any]
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        sql = """
            INSERT INTO public.model_configurations (
              config_id, model_version, is_active, factor_weights_json, greeks_params_json, risk_limits_json
            ) VALUES ($1,$2,true,$3,$4,$5)
            ON CONFLICT (config_id) DO UPDATE SET
              model_version = EXCLUDED.model_version,
              factor_weights_json = EXCLUDED.factor_weights_json,
              greeks_params_json = EXCLUDED.greeks_params_json,
              risk_limits_json = EXCLUDED.risk_limits_json
        """
        async with self._pool.acquire() as conn:
            await conn.execute(
                sql,
                config_id,
                model_version,
                json.dumps(weights),
                json.dumps(greeks_params),
                json.dumps(risk_limits),
            )

    async def log_data_quality(
        self, component: str, underlying: Optional[str], status: str, stale_seconds: Optional[float], missing_fields: list[str], message: str
    ) -> None:
        if not self.is_connected or self._pool is None:
            return
        sql = """
            INSERT INTO public.data_quality_logs (
              component, underlying_symbol, status, latency_ms, stale_seconds, missing_fields, message
            ) VALUES ($1,$2,$3,NULL,$4,$5,$6)
        """
        async with self._pool.acquire() as conn:
            await conn.execute(sql, component, underlying, status, stale_seconds, missing_fields, message)
