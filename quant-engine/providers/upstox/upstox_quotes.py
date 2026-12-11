from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from .allowlist import ProhibitedUpstoxEndpointError
from .upstox_auth import UpstoxAuthManager
from .upstox_instruments import UpstoxInstrumentsService
from .upstox_validator import UpstoxDataValidator, ValidatedDataPoint

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

UPSTOX_QUOTES_URL = "https://api.upstox.com/v2/market-quote/quotes"
UPSTOX_LTP_URL = "https://api.upstox.com/v2/market-quote/ltp"
UPSTOX_OHLC_URL = "https://api.upstox.com/v2/market-quote/ohlc"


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


def _lookup_quote_entry(data_map: dict[str, Any], instrument_key: str) -> Optional[dict[str, Any]]:
    """Matches Upstox response entries regardless of `NSE_EQ|...` vs `NSE_EQ:...` key notation."""
    if not isinstance(data_map, dict):
        return None
    colon_key = instrument_key.replace("|", ":")
    direct = data_map.get(instrument_key) or data_map.get(colon_key)
    if isinstance(direct, dict):
        return direct
    for v in data_map.values():
        if isinstance(v, dict) and str(v.get("instrument_token") or "") == instrument_key:
            return v
    return None


class UpstoxQuotesService:
    """Fetches live Quotes, LTP, and OHLC strictly via allowlisted Upstox Market Data endpoints."""

    def __init__(
        self,
        auth: UpstoxAuthManager,
        instruments: UpstoxInstrumentsService,
        validator: UpstoxDataValidator,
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
        client = self._auth.get_http_client()
        if client is None:
            return None

        ex, ts, ikey = await self._instruments.resolve_instrument_key_async(symbol, exchange)
        try:
            status_code, body = await client.get_json(
                UPSTOX_QUOTES_URL,
                headers=self._auth.get_headers(),
                params={"instrument_key": ikey},
            )
            ok, err = self._validator.validate_api_envelope(body, "/v2/market-quote/quotes")
            if status_code != 200 or not ok:
                self._auth.mark_auth_failure(err or f"HTTP {status_code}", status_code=status_code)
                return None

            row = _lookup_quote_entry(body.get("data") or {}, ikey)
            if not row:
                return None
            return self._normalize_quote_payload(
                row, instrument=ts, exchange=ex, segment=segment.upper(), market_open=market_open
            )
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            logger.warning("Upstox get_quote failed for %s (%s): %s", ts, ikey, exc)
            return None

    async def get_ltp_batch(
        self,
        symbols: list[str],
        exchange: str = "NSE",
        segment: str = "CASH",
        market_open: bool = True,
    ) -> dict[str, ValidatedDataPoint]:
        client = self._auth.get_http_client()
        if client is None or not symbols:
            return {}

        rev_map: dict[str, str] = {}
        keys: list[str] = []
        for sym in symbols[:250]:
            _, _, ikey = await self._instruments.resolve_instrument_key_async(sym, exchange)
            keys.append(ikey)
            rev_map[ikey] = sym

        try:
            status_code, body = await client.get_json(
                UPSTOX_LTP_URL,
                headers=self._auth.get_headers(),
                params={"instrument_key": ",".join(keys)},
            )
            ok, err = self._validator.validate_api_envelope(body, "/v2/market-quote/ltp")
            if status_code != 200 or not ok:
                self._auth.mark_auth_failure(err or f"HTTP {status_code}", status_code=status_code)
                return {}
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            self._auth.mark_auth_failure(str(exc))
            return {}

        data_map = body.get("data") or {}
        now = datetime.now(IST)
        out: dict[str, ValidatedDataPoint] = {}
        for ikey, orig_sym in rev_map.items():
            entry = _lookup_quote_entry(data_map, ikey) or {}
            ltp_val = entry.get("last_price") or entry.get("ltp")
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
        client = self._auth.get_http_client()
        if client is None or not symbols:
            return {}

        rev_map: dict[str, str] = {}
        keys: list[str] = []
        for sym in symbols[:250]:
            _, _, ikey = await self._instruments.resolve_instrument_key_async(sym, exchange)
            keys.append(ikey)
            rev_map[ikey] = sym

        try:
            status_code, body = await client.get_json(
                UPSTOX_OHLC_URL,
                headers=self._auth.get_headers(),
                params={"instrument_key": ",".join(keys), "interval": "1d"},
            )
            ok, _ = self._validator.validate_api_envelope(body, "/v2/market-quote/ohlc")
            if status_code != 200 or not ok:
                return {}
        except Exception as exc:
            logger.warning("Upstox get_ohlc failed: %s", exc)
            return {}

        data_map = body.get("data") or {}
        out: dict[str, dict[str, float]] = {}
        for ikey, orig_sym in rev_map.items():
            row = _lookup_quote_entry(data_map, ikey)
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

        best_bid = _to_float(buy_levels[0].get("price")) if buy_levels and isinstance(buy_levels[0], dict) else None
        best_ask = _to_float(sell_levels[0].get("price")) if sell_levels and isinstance(sell_levels[0], dict) else None

        ltp = _to_float(raw.get("last_price") or raw.get("ltp"))
        net_chg = _to_float(raw.get("net_change"))
        raw_close = _to_float(ohlc.get("close"))
        prev_close = (
            round(ltp - net_chg, 2)
            if ltp is not None and net_chg is not None and net_chg != 0
            else (raw_close if raw_close is not None else ltp)
        )
        ex_ts = raw.get("last_trade_time") or raw.get("timestamp")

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
        oi = _to_int(raw.get("oi"))
        prev_oi = _to_int(raw.get("oi_day_low"))
        return {
            "provider": "upstox",
            "instrument": instrument,
            "exchange": exchange,
            "segment": segment,
            "ltp": float(vp.value),
            "open": _to_float(ohlc.get("open")),
            "high": _to_float(ohlc.get("high")),
            "low": _to_float(ohlc.get("low")),
            "prev_close": prev_close,
            "volume": _to_int(raw.get("volume")) or 0,
            "oi": oi,
            "prev_oi": prev_oi,
            "oi_change": (oi - prev_oi) if (oi is not None and prev_oi is not None) else None,
            "bid": best_bid,
            "ask": best_ask,
            "total_buy_quantity": _to_int(raw.get("total_buy_quantity")),
            "total_sell_quantity": _to_int(raw.get("total_sell_quantity")),
            "depth_buy": buy_levels[:5],
            "depth_sell": sell_levels[:5],
            "exchange_timestamp": vp.exchange_timestamp,
            "receive_timestamp": vp.receive_timestamp,
            "validation_status": vp.validation_status,
            "data_age_seconds": vp.data_age_seconds,
            "issues": vp.issues,
        }
