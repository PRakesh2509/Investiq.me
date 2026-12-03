from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Any, Callable, Optional
from zoneinfo import ZoneInfo

from app.models.schemas import DepthLevel, MarketTick
from .allowlist import AllowlistedGrowwFeedClient, ProhibitedGrowwEndpointError
from .groww_auth import GrowwAuthManager
from .groww_instruments import GrowwInstrumentsService
from .groww_validator import GrowwDataValidator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

MAX_GROWW_FEED_SUBSCRIPTIONS = 1000


class GrowwLiveFeedClient:
    """
    Persistent NATS-backed GrowwFeed client strictly restricted by `AllowlistedGrowwFeedClient`
    to public market topics (index values, equity/F&O LTP, and market depth).

    Never subscribes to personal order or position update topics.
    On disconnect or silence, retains the last valid snapshot tagged STALE rather than
    fabricating live ticks.
    """

    def __init__(
        self,
        auth: GrowwAuthManager,
        instruments: GrowwInstrumentsService,
        validator: GrowwDataValidator,
        stale_threshold_sec: float = 15.0,
    ) -> None:
        self._auth = auth
        self._instruments = instruments
        self._validator = validator
        self._stale_threshold_sec = stale_threshold_sec

        self._latest_ticks: dict[str, MarketTick] = {}
        self._last_rx_monotonic: dict[str, float] = {}
        self._feed: Optional[AllowlistedGrowwFeedClient] = None
        self._connected: bool = False
        self._last_tick_at: Optional[datetime] = None
        self._last_error: Optional[str] = None
        self._reconnect_attempts: int = 0
        self._subscribed_instruments: list[dict[str, str]] = []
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
        if last_mono is None:
            return True
        if not self._connected:
            return True
        return (time.monotonic() - last_mono) > self._stale_threshold_sec

    def get_status(self) -> dict[str, Any]:
        return {
            "provider": "groww_feed",
            "connected": self._connected,
            "subscribed_count": len(self._subscribed_instruments),
            "subscription_limit": MAX_GROWW_FEED_SUBSCRIPTIONS,
            "last_tick_at": self._last_tick_at.isoformat() if self._last_tick_at else None,
            "reconnect_attempts": self._reconnect_attempts,
            "last_error": self._last_error,
        }

    def ingest_feed_snapshot(
        self,
        *,
        ltp_map: Optional[dict[str, Any]] = None,
        index_map: Optional[dict[str, Any]] = None,
        depth_map: Optional[dict[str, Any]] = None,
        market_open: bool = True,
    ) -> list[MarketTick]:
        """
        Normalizes GrowwFeed protobuf-converted dicts (`stockLivePrice`, `stocksLiveIndices`,
        `stocksMarketDepth`) through `GrowwDataValidator`, enforcing null/NaN/timestamp checks.
        """
        emitted: list[MarketTick] = []
        now = datetime.now(IST)
        mono_now = time.monotonic()

        def _process_segment_tree(tree: Optional[dict[str, Any]], is_index: bool) -> None:
            if not isinstance(tree, dict):
                return
            for exchange, seg_map in tree.items():
                if not isinstance(seg_map, dict):
                    continue
                for segment, tok_map in seg_map.items():
                    if not isinstance(tok_map, dict):
                        continue
                    for tok_key, payload in tok_map.items():
                        if not isinstance(payload, dict):
                            continue
                        price = payload.get("value") if is_index else payload.get("ltp")
                        ex_ts = payload.get("tsInMillis")
                        vp = self._validator.validate_tick(
                            instrument=str(tok_key),
                            exchange=str(exchange),
                            segment=str(segment),
                            ltp=price,
                            exchange_timestamp=ex_ts,
                            prev_close=payload.get("close"),
                            market_open=market_open,
                            now=now,
                        )
                        if vp.validation_status in ("INVALID", "OUT_OF_ORDER") or vp.value is None:
                            continue

                        sym_norm = self._instruments.normalize_underlying(str(tok_key))
                        prev_mono = self._last_rx_monotonic.get(sym_norm)
                        interval_ms = round((mono_now - prev_mono) * 1000.0, 2) if prev_mono else None
                        self._last_rx_monotonic[sym_norm] = mono_now
                        self._last_tick_at = now
                        self._auth.mark_market_data_success(now)

                        tick = MarketTick(
                            security_id=abs(hash(f"{exchange}:{segment}:{tok_key}")) & 0x7FFFFFFF,
                            symbol=sym_norm,
                            exchange_segment=f"{exchange}_{segment}",
                            ltp=float(vp.value),
                            prev_close=float(payload["close"]) if payload.get("close") else None,
                            open=float(payload["open"]) if payload.get("open") else None,
                            high=float(payload["high"]) if payload.get("high") else None,
                            low=float(payload["low"]) if payload.get("low") else None,
                            volume=int(float(payload.get("volume") or 0)),
                            oi=int(float(payload["openInterest"])) if payload.get("openInterest") else None,
                            bid_qty=int(float(payload["bidQty"])) if payload.get("bidQty") else None,
                            ask_qty=int(float(payload["offerQty"])) if payload.get("offerQty") else None,
                            exchange_timestamp=self._validator.parse_exchange_timestamp(ex_ts),
                            received_at=now,
                            update_interval_ms=interval_ms,
                            data_source="groww_feed",
                        )
                        self._latest_ticks[sym_norm] = tick
                        emitted.append(tick)
                        if self._tick_callback:
                            self._tick_callback(tick)

        _process_segment_tree(index_map, is_index=True)
        _process_segment_tree(ltp_map, is_index=False)

        if isinstance(depth_map, dict):
            for exchange, seg_map in depth_map.items():
                if not isinstance(seg_map, dict):
                    continue
                for segment, tok_map in seg_map.items():
                    if not isinstance(tok_map, dict):
                        continue
                    for tok_key, d_payload in tok_map.items():
                        if not isinstance(d_payload, dict):
                            continue
                        sym_norm = self._instruments.normalize_underlying(str(tok_key))
                        existing = self._latest_ticks.get(sym_norm)
                        if existing is None:
                            continue
                        buys = self._extract_depth(d_payload.get("buyBook"))
                        sells = self._extract_depth(d_payload.get("sellBook"))
                        if buys and sells and buys[0].price > sells[0].price:
                            continue  # Discard crossed market depth
                        existing.depth_buy = buys
                        existing.depth_sell = sells
                        if buys:
                            existing.bid = buys[0].price
                            existing.bid_qty = buys[0].quantity
                        if sells:
                            existing.ask = sells[0].price
                            existing.ask_qty = sells[0].quantity

        return emitted

    @staticmethod
    def _extract_depth(book: Any) -> list[DepthLevel]:
        out: list[DepthLevel] = []
        if isinstance(book, list):
            items = book[:5]
        elif isinstance(book, dict):
            items = list(book.values())[:5]
        else:
            return out
        for row in items:
            if not isinstance(row, dict):
                continue
            try:
                p = float(row.get("price") or 0.0)
                q = int(float(row.get("qty") or row.get("quantity") or 0))
                if p > 0 and q >= 0:
                    out.append(DepthLevel(price=p, quantity=q, orders=int(row.get("orders") or 0)))
            except (TypeError, ValueError):
                continue
        return out

    async def start_stream(self, index_symbols: list[str], equity_symbols: list[str]) -> None:
        self._stop_event.clear()
        backoff = 1.0
        while not self._stop_event.is_set():
            if not self._auth.get_access_token_value() or self._auth.is_token_expired():
                self._connected = False
                await asyncio.sleep(5.0)
                continue

            raw_sdk = self._auth.get_raw_sdk_for_feed_only()
            if raw_sdk is None:
                self._connected = False
                await asyncio.sleep(5.0)
                continue

            try:
                from growwapi import GrowwFeed

                feed_raw = await asyncio.to_thread(GrowwFeed, raw_sdk)
                feed = AllowlistedGrowwFeedClient(feed_raw)
                self._feed = feed

                idx_payloads: list[dict[str, str]] = []
                eq_payloads: list[dict[str, str]] = []
                for sym in index_symbols:
                    tok = self._instruments.get_feed_token_for_symbol(
                        sym, exchange=self._instruments.get_index_exchange(sym), segment="CASH"
                    )
                    if tok:
                        idx_payloads.append(
                            {
                                "exchange": tok["exchange"],
                                "segment": tok["segment"],
                                "exchange_token": tok["exchange_token"],
                            }
                        )
                for sym in equity_symbols:
                    if len(idx_payloads) + len(eq_payloads) >= MAX_GROWW_FEED_SUBSCRIPTIONS:
                        break
                    tok = self._instruments.get_feed_token_for_symbol(sym, exchange="NSE", segment="CASH")
                    if tok:
                        eq_payloads.append(
                            {
                                "exchange": tok["exchange"],
                                "segment": tok["segment"],
                                "exchange_token": tok["exchange_token"],
                            }
                        )

                self._subscribed_instruments = (idx_payloads + eq_payloads)[:MAX_GROWW_FEED_SUBSCRIPTIONS]
                if idx_payloads:
                    await asyncio.to_thread(feed.subscribe_index_value, idx_payloads)
                if eq_payloads:
                    await asyncio.to_thread(feed.subscribe_ltp, eq_payloads)
                    await asyncio.to_thread(feed.subscribe_market_depth, eq_payloads[:25])

                self._connected = True
                self._last_error = None
                backoff = 1.0

                while not self._stop_event.is_set():
                    if self._auth.is_token_expired():
                        raise RuntimeError("Groww daily access token expired (reconnect needed).")
                    idx_map = await asyncio.to_thread(feed.get_index_value) if idx_payloads else {}
                    ltp_map = await asyncio.to_thread(feed.get_ltp) if eq_payloads else {}
                    depth_map = await asyncio.to_thread(feed.get_market_depth) if eq_payloads else {}
                    self.ingest_feed_snapshot(
                        ltp_map=ltp_map, index_map=idx_map, depth_map=depth_map, market_open=True
                    )
                    await asyncio.sleep(1.0)
            except ProhibitedGrowwEndpointError as exc:
                self._connected = False
                self._last_error = str(exc)
                logger.error("Prohibited feed action blocked: %s", exc)
                break
            except Exception as exc:
                self._connected = False
                self._reconnect_attempts += 1
                self._last_error = str(exc)[:240]
                logger.warning("GrowwFeed stream interrupted (%s); retrying in %.1fs", exc, backoff)
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 2.0)

    def stop(self) -> None:
        self._connected = False
        self._stop_event.set()
