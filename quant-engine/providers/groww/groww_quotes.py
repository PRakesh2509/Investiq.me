from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from .allowlist import ProhibitedGrowwEndpointError
from .groww_auth import GrowwAuthManager
from .groww_instruments import GrowwInstrumentsService
from .groww_validator import GrowwDataValidator, ValidatedDataPoint

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")


def _to_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        f = float(val)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _to_int(val: Any) -> Optional[int]:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


class GrowwQuotesService:
    """
    Fetches live Market Quotes, LTP, OHLC, and Depth strictly through the
    allowlisted Groww market-data client and validates every incoming field.
    """

    def __init__(
        self,
        auth: GrowwAuthManager,
        instruments: GrowwInstrumentsService,
        validator: GrowwDataValidator,
    ) -> None:
        self._auth = auth
        self._instruments = instruments
        self._validator = validator

    async def get_quote(
        self,
        symbol: str,
        exchange: str = "NSE",
        segment: str = "CASH",
        market_open: bool = True,
    ) -> Optional[dict[str, Any]]:
        client = self._auth.get_allowlisted_client()
        if client is None:
            return None

        ex, ts, _ = self._instruments.resolve_cash_symbol(symbol, exchange)
        if segment.upper() == "FNO":
            ex, ts = exchange.upper(), symbol.strip().upper()

        def _call() -> dict[str, Any]:
            return client.get_quote(trading_symbol=ts, exchange=ex, segment=segment.upper())

        for attempt in range(3):
            try:
                raw = await asyncio.to_thread(_call)
                ok, err = self._validator.validate_api_envelope(raw, "/v1/live-data/quote")
                if not ok:
                    self._auth.mark_auth_failure(err or "Quote rejected")
                    return None
                return self._normalize_quote_payload(
                    raw, instrument=symbol, exchange=ex, segment=segment.upper(), market_open=market_open
                )
            except ProhibitedGrowwEndpointError:
                raise
            except Exception as exc:
                msg = str(exc)
                if "401" in msg or "403" in msg or "auth" in msg.lower():
                    self._auth.mark_auth_failure(msg)
                    return None
                if attempt < 2:
                    await asyncio.sleep(0.4 * (2**attempt))
                else:
                    logger.warning("Groww get_quote failed for %s:%s (%s)", ex, ts, msg)
        return None

    async def get_ltp_batch(
        self,
        symbols: list[str],
        exchange: str = "NSE",
        segment: str = "CASH",
        market_open: bool = True,
    ) -> dict[str, ValidatedDataPoint]:
        client = self._auth.get_allowlisted_client()
        if client is None or not symbols:
            return {}

        ex_syms: list[str] = []
        rev_map: dict[str, str] = {}
        for sym in symbols[:50]:
            ex, ts, _ = self._instruments.resolve_cash_symbol(sym, exchange)
            key = f"{ex}_{ts}"
            ex_syms.append(key)
            rev_map[key] = sym

        def _call() -> dict[str, Any]:
            return client.get_ltp(exchange_trading_symbols=tuple(ex_syms), segment=segment.upper())

        try:
            raw = await asyncio.to_thread(_call)
        except ProhibitedGrowwEndpointError:
            raise
        except Exception as exc:
            self._auth.mark_auth_failure(str(exc))
            return {}

        ok, err = self._validator.validate_api_envelope(raw, "/v1/live-data/ltp")
        if not ok or not isinstance(raw, dict):
            self._auth.mark_auth_failure(err or "LTP batch failed")
            return {}

        now = datetime.now(IST)
        out: dict[str, ValidatedDataPoint] = {}
        for key, orig_sym in rev_map.items():
            entry = raw.get(key)
            ltp_val = entry.get("ltp") if isinstance(entry, dict) else entry
            vp = self._validator.validate_tick(
                instrument=orig_sym,
                exchange=exchange,
                segment=segment.upper(),
                ltp=ltp_val,
                exchange_timestamp=now,
                market_open=market_open,
                now=now,
            )
            if vp.validation_status in ("VALID", "WARNING"):
                self._auth.mark_market_data_success(now)
            out[orig_sym] = vp
        return out

    async def get_ohlc_batch(
        self,
        symbols: list[str],
        exchange: str = "NSE",
        segment: str = "CASH",
    ) -> dict[str, dict[str, float]]:
        client = self._auth.get_allowlisted_client()
        if client is None or not symbols:
            return {}

        ex_syms: list[str] = []
        rev_map: dict[str, str] = {}
        for sym in symbols[:50]:
            ex, ts, _ = self._instruments.resolve_cash_symbol(sym, exchange)
            key = f"{ex}_{ts}"
            ex_syms.append(key)
            rev_map[key] = sym

        def _call() -> dict[str, Any]:
            return client.get_ohlc(exchange_trading_symbols=tuple(ex_syms), segment=segment.upper())

        try:
            raw = await asyncio.to_thread(_call)
        except Exception as exc:
            logger.warning("Groww get_ohlc failed: %s", exc)
            return {}

        ok, _ = self._validator.validate_api_envelope(raw, "/v1/live-data/ohlc")
        if not ok or not isinstance(raw, dict):
            return {}

        out: dict[str, dict[str, float]] = {}
        for key, orig_sym in rev_map.items():
            row = raw.get(key)
            if not isinstance(row, dict):
                continue
            ohlc = row.get("ohlc") if isinstance(row.get("ohlc"), dict) else row
            o = _to_float(ohlc.get("open"))
            h = _to_float(ohlc.get("high"))
            low_p = _to_float(ohlc.get("low"))
            c = _to_float(ohlc.get("close"))
            if o and h and low_p and c and h >= low_p:
                out[orig_sym] = {"open": o, "high": h, "low": low_p, "close": c}
        return out

    def _normalize_quote_payload(
        self,
        raw: dict[str, Any],
        *,
        instrument: str,
        exchange: str,
        segment: str,
        market_open: bool,
    ) -> Optional[dict[str, Any]]:
        ohlc = raw.get("ohlc") if isinstance(raw.get("ohlc"), dict) else {}
        depth = raw.get("depth") if isinstance(raw.get("depth"), dict) else {}
        buy_levels = depth.get("buy") if isinstance(depth.get("buy"), list) else []
        sell_levels = depth.get("sell") if isinstance(depth.get("sell"), list) else []

        best_bid = _to_float(buy_levels[0].get("price")) if buy_levels and isinstance(buy_levels[0], dict) else _to_float(raw.get("bid_price"))
        best_ask = _to_float(sell_levels[0].get("price")) if sell_levels and isinstance(sell_levels[0], dict) else _to_float(raw.get("ask_price") or raw.get("offer_price"))

        ltp = _to_float(raw.get("last_price") or raw.get("ltp") or raw.get("close"))
        prev_close = _to_float(ohlc.get("close") or raw.get("close") or raw.get("prev_close"))
        ex_ts = raw.get("last_trade_time") or raw.get("timestamp") or raw.get("tsInMillis")

        vp = self._validator.validate_tick(
            instrument=instrument,
            exchange=exchange,
            segment=segment,
            ltp=ltp,
            exchange_timestamp=ex_ts,
            bid=best_bid,
            ask=best_ask,
            prev_close=prev_close,
            market_open=market_open,
        )
        if vp.validation_status in ("INVALID", "OUT_OF_ORDER") or vp.value is None:
            return None

        self._auth.mark_market_data_success()
        oi = _to_int(raw.get("open_interest") or raw.get("oi"))
        prev_oi = _to_int(raw.get("prev_oi") or raw.get("previous_open_interest"))
        oi_change = _to_int(raw.get("oi_day_change"))
        if oi_change is None and oi is not None and prev_oi is not None:
            oi_change = oi - prev_oi

        return {
            "provider": "groww",
            "instrument": instrument,
            "exchange": exchange,
            "segment": segment,
            "ltp": float(vp.value),
            "open": _to_float(ohlc.get("open") or raw.get("open")),
            "high": _to_float(ohlc.get("high") or raw.get("high")),
            "low": _to_float(ohlc.get("low") or raw.get("low")),
            "prev_close": prev_close,
            "volume": _to_int(raw.get("volume")) or 0,
            "oi": oi,
            "prev_oi": prev_oi,
            "oi_change": oi_change,
            "bid": best_bid,
            "ask": best_ask,
            "total_buy_quantity": _to_int(raw.get("total_buy_quantity") or raw.get("bid_qty")),
            "total_sell_quantity": _to_int(raw.get("total_sell_quantity") or raw.get("offer_qty")),
            "depth_buy": buy_levels[:5],
            "depth_sell": sell_levels[:5],
            "exchange_timestamp": vp.exchange_timestamp,
            "receive_timestamp": vp.receive_timestamp,
            "validation_status": vp.validation_status,
            "data_age_seconds": vp.data_age_seconds,
            "issues": vp.issues,
        }
