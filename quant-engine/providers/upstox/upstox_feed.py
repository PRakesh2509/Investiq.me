from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime
from typing import Any, Callable, Optional
from zoneinfo import ZoneInfo

from app.models.schemas import DepthLevel, MarketTick
from .allowlist import ProhibitedUpstoxEndpointError, assert_allowed_upstox_url, assert_allowed_ws_mode
from .upstox_auth import UpstoxAuthManager
from .upstox_instruments import UpstoxInstrumentsService
from .upstox_validator import UpstoxDataValidator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

UPSTOX_FEED_AUTH_URL = "https://api.upstox.com/v3/feed/market-data-feed/authorize"
MAX_UPSTOX_FEED_SUBSCRIPTIONS = 1000


class UpstoxLiveFeedClient:
    """
    Upstox Market Data WebSocket feed client strictly limited by `assert_allowed_ws_mode`
    to public market data topics (`ltpc`, `full`, `option_greeks`, `full_d30`).

    Never subscribes to personal order or position update topics.
    On disconnect or silence, retains the last valid snapshot tagged STALE rather than
    fabricating live ticks.
    """

    def __init__(
        self,
        auth: UpstoxAuthManager,
        instruments: UpstoxInstrumentsService,
        validator: UpstoxDataValidator,
        stale_threshold_sec: float = 15.0,
    ) -> None:
        self._auth = auth
        self._instruments = instruments
        self._validator = validator
        self._stale_threshold_sec = stale_threshold_sec

        self._latest_ticks: dict[str, MarketTick] = {}
        self._last_rx_monotonic: dict[str, float] = {}
        self._connected: bool = False
        self._last_tick_at: Optional[datetime] = None
        self._last_error: Optional[str] = None
        self._reconnect_attempts: int = 0
        self._subscribed_keys: list[str] = []
        self._tick_callback: Optional[Callable[[MarketTick], None]] = None
        self._stop_event = asyncio.Event()

    def set_tick_callback(self, cb: Callable[[MarketTick], None]) -> None:
        self._tick_callback = cb

    @property
    def is_connected(self) -> bool:
        return self._connected

    @property
    def last_tick_at(self) -> Optional[datetime]:
        return self._last_tick_at

    def get_latest_tick(self, symbol: str) -> Optional[MarketTick]:
        norm = self._instruments.normalize_underlying(symbol)
        return self._latest_ticks.get(norm) or self._latest_ticks.get(symbol.upper())

    def is_tick_stale(self, symbol: str) -> bool:
        norm = self._instruments.normalize_underlying(symbol)
        last_mono = self._last_rx_monotonic.get(norm)
        if last_mono is None or not self._connected:
            return True
        return (time.monotonic() - last_mono) > self._stale_threshold_sec

    def get_status(self) -> dict[str, Any]:
        return {
            "provider": "upstox_feed",
            "connected": self._connected,
            "subscribed_count": len(self._subscribed_keys),
            "subscription_limit": MAX_UPSTOX_FEED_SUBSCRIPTIONS,
            "last_tick_at": self._last_tick_at.isoformat() if self._last_tick_at else None,
            "reconnect_attempts": self._reconnect_attempts,
            "last_error": self._last_error,
        }

    def ingest_feed_snapshot(
        self,
        *,
        feeds_map: Optional[dict[str, Any]] = None,
        market_open: bool = True,
    ) -> list[MarketTick]:
        """Normalizes Upstox WebSocket `feeds` dict messages through `UpstoxDataValidator`."""
        emitted: list[MarketTick] = []
        if not isinstance(feeds_map, dict):
            return emitted

        now = datetime.now(IST)
        mono_now = time.monotonic()

        for ikey, payload in feeds_map.items():
            if not isinstance(payload, dict):
                continue
            full_feed = payload.get("fullFeed") or {}
            ltpc = (
                payload.get("ltpc")
                or (full_feed.get("marketFF") or {}).get("ltpc")
                or (full_feed.get("indexFF") or {}).get("ltpc")
                or {}
            )
            ltp_raw = ltpc.get("ltp") if isinstance(ltpc, dict) else payload.get("ltp")
            ex_ts = ltpc.get("ltt") if isinstance(ltpc, dict) else payload.get("currentTs")
            sym_part = ikey.split("|", 1)[-1] if "|" in ikey else ikey
            sym_norm = self._instruments.normalize_underlying(sym_part)
            ex = "BSE" if ikey.startswith("BSE") else "NSE"

            vp = self._validator.validate_tick(
                instrument=sym_norm,
                exchange=ex,
                segment="INDEX" if "INDEX" in ikey else "CASH",
                ltp=ltp_raw,
                exchange_timestamp=ex_ts,
                market_open=market_open,
                now=now,
            )
            if vp.validation_status in ("INVALID", "OUT_OF_ORDER") or vp.value is None:
                continue

            prev_mono = self._last_rx_monotonic.get(sym_norm)
            interval_ms = int((mono_now - prev_mono) * 1000) if prev_mono else None
            self._last_rx_monotonic[sym_norm] = mono_now
            self._last_tick_at = now
            self._connected = True
            self._auth.mark_market_data_success(now)

            mff = full_feed.get("marketFF") or {}
            depth_data = (mff.get("marketLevel") or {}).get("bidAskQuote") or []
            buys: list[DepthLevel] = []
            sells: list[DepthLevel] = []
            if isinstance(depth_data, list):
                for lvl in depth_data[:5]:
                    if not isinstance(lvl, dict):
                        continue
                    try:
                        bp, bq = float(lvl.get("bidP") or 0), int(float(lvl.get("bidQ") or 0))
                        sp, sq = float(lvl.get("askP") or 0), int(float(lvl.get("askQ") or 0))
                        if bp > 0:
                            buys.append(DepthLevel(price=bp, quantity=bq))
                        if sp > 0:
                            sells.append(DepthLevel(price=sp, quantity=sq))
                    except (TypeError, ValueError):
                        continue

            tick = MarketTick(
                security_id=abs(hash(ikey)) & 0x7FFFFFFF,
                symbol=sym_norm,
                exchange_segment=ikey.split("|", 1)[0] if "|" in ikey else f"{ex}_EQ",
                ltp=float(vp.value),
                prev_close=float(ltpc["cp"]) if isinstance(ltpc, dict) and ltpc.get("cp") else None,
                volume=int(float(mff.get("vtt") or 0)) if mff.get("vtt") else 0,
                oi=int(float(mff.get("oi") or 0)) if mff.get("oi") else None,
                bid=buys[0].price if buys else None,
                ask=sells[0].price if sells else None,
                bid_qty=buys[0].quantity if buys else None,
                ask_qty=sells[0].quantity if sells else None,
                depth_buy=buys,
                depth_sell=sells,
                exchange_timestamp=self._validator.parse_exchange_timestamp(ex_ts),
                received_at=now,
                update_interval_ms=interval_ms,
                data_source="upstox_feed",
            )
            self._latest_ticks[sym_norm] = tick
            emitted.append(tick)
            if self._tick_callback:
                self._tick_callback(tick)

        return emitted

    async def start_stream(self, index_symbols: list[str], equity_symbols: list[str]) -> None:
        self._stop_event.clear()
        backoff = 1.0
        mode = assert_allowed_ws_mode("full")

        while not self._stop_event.is_set():
            client = self._auth.get_http_client()
            if client is None or self._auth.is_token_expired():
                self._connected = False
                await asyncio.sleep(5.0)
                continue

            try:
                assert_allowed_upstox_url(UPSTOX_FEED_AUTH_URL)
                status_code, body = await client.get_json(UPSTOX_FEED_AUTH_URL, headers=self._auth.get_headers())
                ws_uri = str(((body.get("data") or {}).get("authorized_redirect_uri") or "")).strip()
                if status_code != 200 or not ws_uri:
                    self._last_error = f"Feed authorize HTTP {status_code}"
                    self._connected = False
                    await asyncio.sleep(backoff)
                    backoff = min(backoff * 2.0, 30.0)
                    continue

                keys: list[str] = []
                for sym in [*index_symbols, *equity_symbols]:
                    _, _, ikey = await self._instruments.resolve_instrument_key_async(
                        sym, self._instruments.get_index_exchange(sym)
                    )
                    if ikey not in keys:
                        keys.append(ikey)
                self._subscribed_keys = keys[:MAX_UPSTOX_FEED_SUBSCRIPTIONS]

                import websockets

                async with websockets.connect(ws_uri, ping_interval=20, ping_timeout=10) as ws:
                    sub_frame = {
                        "guid": "investiq-quant-feed",
                        "method": "sub",
                        "data": {"mode": mode, "instrumentKeys": self._subscribed_keys},
                    }
                    await ws.send(json.dumps(sub_frame).encode("utf-8"))
                    self._connected = True
                    self._last_error = None
                    backoff = 1.0

                    while not self._stop_event.is_set():
                        msg = await asyncio.wait_for(ws.recv(), timeout=20.0)
                        if isinstance(msg, str):
                            parsed = json.loads(msg)
                            if isinstance(parsed, dict) and isinstance(parsed.get("feeds"), dict):
                                self.ingest_feed_snapshot(feeds_map=parsed["feeds"])
            except ProhibitedUpstoxEndpointError:
                raise
            except Exception as exc:
                self._connected = False
                self._reconnect_attempts += 1
                self._last_error = str(exc)[:220]
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2.0, 30.0)

    def stop(self) -> None:
        self._stop_event.set()
        self._connected = False
