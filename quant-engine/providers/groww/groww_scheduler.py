from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any, Callable, Coroutine, Optional
from zoneinfo import ZoneInfo

from app.market_data.session_engine import MarketSessionEngine
from app.models.schemas import MarketSessionPhase
from .groww_auth import GrowwAuthManager
from .groww_instruments import GrowwInstrumentsService

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")


class GrowwMarketScheduler:
    """
    Phase 9 Automatic Market Scheduler anchored strictly to `Asia/Kolkata` timezone
    and the official NSE/BSE exchange calendar (including holidays and special sessions).

    Lifecycle responsibilities:
      - Pre-market (08:30–09:15 IST): validate/refresh Groww authentication, sync instrument
        master, resolve active F&O contracts & expiries, prepare WebSocket subscriptions,
        and initialize quantitative state.
      - Live Market Hours (09:15–15:30 IST or special Muhurat/budget sessions): drive live
        stream consumption, option-chain polls (respecting Groww quota limits), independent
        Greeks, positioning, chart updates, and multi-factor scoring.
      - Market Close & Post-Close (15:30+ IST): save EOD snapshots, compute daily accuracy
        & summary reports, and pause regular-session calculations until the next session.
    """

    def __init__(
        self,
        auth: GrowwAuthManager,
        instruments: GrowwInstrumentsService,
        session_engine: Optional[MarketSessionEngine] = None,
    ) -> None:
        self._auth = auth
        self._instruments = instruments
        self._session = session_engine or MarketSessionEngine()

        self._last_premarket_date: Optional[str] = None
        self._last_postmarket_date: Optional[str] = None
        self._last_phase: Optional[MarketSessionPhase] = None
        self._premarket_ready: bool = False
        self._eod_report_generated: bool = False
        self._daily_reports: dict[str, dict[str, Any]] = {}
        self._last_run_at: Optional[datetime] = None

    def get_phase_info(self, dt: Optional[datetime] = None) -> tuple[MarketSessionPhase, str]:
        return self._session.get_phase(dt)

    def get_status(self, dt: Optional[datetime] = None) -> dict[str, Any]:
        now = (dt or datetime.now(IST)).astimezone(IST)
        phase, desc = self.get_phase_info(now)
        return {
            "timezone": "Asia/Kolkata",
            "current_ist_time": now.isoformat(),
            "phase": phase.value,
            "description": desc,
            "premarket_prepared_for": self._last_premarket_date,
            "premarket_ready": self._premarket_ready,
            "postmarket_eod_for": self._last_postmarket_date,
            "eod_report_generated": self._eod_report_generated,
            "last_scheduler_tick": self._last_run_at.isoformat() if self._last_run_at else None,
        }

    async def run_premarket_preparation(
        self,
        active_underlyings: list[str],
        option_chain_fetcher: Optional[Any] = None,
        now: Optional[datetime] = None,
    ) -> dict[str, Any]:
        ref = (now or datetime.now(IST)).astimezone(IST)
        today_str = ref.date().isoformat()
        auth_ok, auth_msg = await self._auth.validate_token_and_subscription(force_refresh=True)
        instr_count = 0
        if self._auth.is_configured():
            try:
                instr_count = await self._instruments.sync_instruments(force=True)
            except Exception as exc:
                logger.warning("Pre-market instrument sync deferred: %s", exc)

        expiries_loaded: dict[str, list[str]] = {}
        if auth_ok and option_chain_fetcher is not None:
            for u in active_underlyings:
                try:
                    exps = await option_chain_fetcher.get_expiries(u)
                    if exps:
                        expiries_loaded[u] = exps[:4]
                except Exception as exc:
                    logger.warning("Pre-market expiries failed for %s: %s", u, exc)

        self._last_premarket_date = today_str
        self._premarket_ready = True
        self._eod_report_generated = False
        return {
            "date": today_str,
            "auth_ok": auth_ok,
            "auth_message": auth_msg,
            "instruments_synced": instr_count,
            "expiries_loaded": expiries_loaded,
        }

    async def run_postclose_routine(
        self,
        snapshot_saver: Optional[Callable[[], Coroutine[Any, Any, dict[str, Any]]]] = None,
        now: Optional[datetime] = None,
    ) -> dict[str, Any]:
        ref = (now or datetime.now(IST)).astimezone(IST)
        today_str = ref.date().isoformat()
        report_payload: dict[str, Any] = {
            "date": today_str,
            "completed_at": ref.isoformat(),
            "regular_session_stopped": True,
        }
        if snapshot_saver is not None:
            try:
                extra = await snapshot_saver()
                report_payload.update(extra)
            except Exception as exc:
                report_payload["error"] = str(exc)

        self._daily_reports[today_str] = report_payload
        self._last_postmarket_date = today_str
        self._eod_report_generated = True
        return report_payload

    async def step(
        self,
        *,
        active_underlyings: list[str],
        option_chain_fetcher: Optional[Any] = None,
        live_tick_fn: Optional[Callable[[], Coroutine[Any, Any, None]]] = None,
        postclose_fn: Optional[Callable[[], Coroutine[Any, Any, dict[str, Any]]]] = None,
        now: Optional[datetime] = None,
    ) -> str:
        ref = (now or datetime.now(IST)).astimezone(IST)
        today_str = ref.date().isoformat()
        phase, _ = self.get_phase_info(ref)
        self._last_phase = phase
        self._last_run_at = ref

        if phase in (MarketSessionPhase.CLOSED_HOLIDAY, MarketSessionPhase.CLOSED_WEEKEND):
            return "HOLIDAY_OR_WEEKEND_IDLE"

        if phase in (MarketSessionPhase.PRE_MARKET, MarketSessionPhase.MARKET_OPEN_AUCTION):
            if self._last_premarket_date != today_str:
                await self.run_premarket_preparation(
                    active_underlyings=active_underlyings,
                    option_chain_fetcher=option_chain_fetcher,
                    now=ref,
                )
            return "PRE_MARKET_PREPARED"

        if phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION):
            if self._last_premarket_date != today_str and self._auth.is_configured():
                await self.run_premarket_preparation(
                    active_underlyings=active_underlyings,
                    option_chain_fetcher=option_chain_fetcher,
                    now=ref,
                )
            if live_tick_fn is not None:
                await live_tick_fn()
            return "LIVE_MARKET_CYCLE"

        if phase == MarketSessionPhase.POST_CLOSE:
            if self._last_postmarket_date != today_str:
                await self.run_postclose_routine(snapshot_saver=postclose_fn, now=ref)
            return "POST_CLOSE_EOD_COMPLETE"

        return "IDLE"
