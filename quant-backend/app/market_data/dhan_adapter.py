from __future__ import annotations

import asyncio
import csv
import io
import time
from datetime import date, datetime, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from app.config import Settings, get_settings
from app.models.schemas import (
    DepthLevel,
    InstrumentRecord,
    MarketTick,
    OptionContractQuote,
    OptionType,
)

IST = ZoneInfo("Asia/Kolkata")

DHAN_INDEX_TARGETS: dict[str, tuple[int, str, str]] = {
    "NIFTY": (13, "IDX_I", "INDEX"),
    "NIFTY 50": (13, "IDX_I", "INDEX"),
    "BANKNIFTY": (25, "IDX_I", "INDEX"),
    "BANK NIFTY": (25, "IDX_I", "INDEX"),
    "FINNIFTY": (27, "IDX_I", "INDEX"),
    "FIN NIFTY": (27, "IDX_I", "INDEX"),
    "MIDCPNIFTY": (44, "IDX_I", "INDEX"),
    "MIDCAP NIFTY": (44, "IDX_I", "INDEX"),
    "SENSEX": (51, "IDX_I", "INDEX"),
}


class MarketDataHealth:
    def __init__(self) -> None:
        self.authenticated: bool = False
        self.last_auth_check: Optional[datetime] = None
        self.last_quote_at: Optional[datetime] = None
        self.last_chain_at: Optional[datetime] = None
        self.ws_connected: bool = False
        self.ws_reconnect_count: int = 0
        self.observed_update_intervals_ms: list[float] = []
        self.missing_field_events: list[str] = []
        self.last_error: Optional[str] = None

    def record_tick_interval(self, interval_ms: float) -> None:
        self.observed_update_intervals_ms.append(round(interval_ms, 2))
        if len(self.observed_update_intervals_ms) > 500:
            self.observed_update_intervals_ms.pop(0)

    def snapshot(self, stale_threshold_sec: float = 15.0) -> dict[str, Any]:
        now = datetime.now(IST)
        quote_age = (now - self.last_quote_at).total_seconds() if self.last_quote_at else None
        chain_age = (now - self.last_chain_at).total_seconds() if self.last_chain_at else None
        avg_freq = (
            round(sum(self.observed_update_intervals_ms) / len(self.observed_update_intervals_ms), 2)
            if self.observed_update_intervals_ms
            else None
        )
        is_stale = quote_age is not None and quote_age > stale_threshold_sec
        return {
            "authenticated": self.authenticated,
            "ws_connected": self.ws_connected,
            "ws_reconnect_count": self.ws_reconnect_count,
            "quote_age_sec": round(quote_age, 2) if quote_age is not None else None,
            "chain_age_sec": round(chain_age, 2) if chain_age is not None else None,
            "is_stale": is_stale,
            "avg_ws_interval_ms": avg_freq,
            "missing_field_count": len(self.missing_field_events),
            "recent_missing_fields": self.missing_field_events[-10:],
            "last_error": self.last_error,
        }


class DhanMarketDataAdapter:
    """
    Official DhanHQ v2 Market Data Adapter.
    Respects rate limits (~1 req / 3s on optionchain), tracks actual update timestamps,
    resolves instrument master records dynamically, and keeps credentials strictly backend-side.
    """

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()
        self.health = MarketDataHealth()
        self.instruments_by_id: dict[int, InstrumentRecord] = {}
        self.options_by_underlying: dict[str, list[InstrumentRecord]] = {}
        self.futures_by_underlying: dict[str, list[InstrumentRecord]] = {}
        self._last_chain_call_mono: float = 0.0
        self._last_quote_call_mono: float = 0.0
        self._rate_lock = asyncio.Lock()

    def _headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "client-id": self.settings.dhan_client_id.strip(),
            "access-token": self.settings.dhan_access_token.strip(),
        }

    def has_credentials(self) -> bool:
        return bool(
            self.settings.dhan_client_id.strip() and self.settings.dhan_access_token.strip()
        )

    async def validate_authentication(self) -> bool:
        if not self.has_credentials():
            self.health.authenticated = False
            self.health.last_error = "DHAN_CLIENT_ID or DHAN_ACCESS_TOKEN missing"
            return False
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                r = await client.get(
                    f"{self.settings.dhan_base_url}/v2/fundlimit",
                    headers=self._headers(),
                )
            self.health.last_auth_check = datetime.now(IST)
            self.health.authenticated = r.status_code == 200
            if not self.health.authenticated:
                self.health.last_error = f"Dhan auth check HTTP {r.status_code}"
            else:
                self.health.last_error = None
            return self.health.authenticated
        except Exception as exc:  # noqa: BLE001
            self.health.authenticated = False
            self.health.last_error = str(exc)
            return False

    def parse_scrip_master_csv(self, csv_text: str) -> int:
        reader = csv.DictReader(io.StringIO(csv_text))
        count = 0
        self.instruments_by_id.clear()
        self.options_by_underlying.clear()
        self.futures_by_underlying.clear()

        for row in reader:
            raw_id = row.get("SEM_SMST_SECURITY_ID") or row.get("SECURITY_ID") or ""
            if not raw_id.isdigit():
                continue
            sec_id = int(raw_id)
            exch = (row.get("SEM_EXM_EXCH_ID") or "NSE").strip().upper()
            seg_code = (row.get("SEM_SEGMENT") or "D").strip().upper()
            inst_type = (row.get("SEM_INSTRUMENT_NAME") or row.get("INSTRUMENT") or "").strip().upper()
            symbol = (row.get("SEM_TRADING_SYMBOL") or "").strip().upper()
            underlying = (row.get("SEM_CUSTOM_SYMBOL") or symbol.split("-")[0]).strip().upper()
            lot_raw = row.get("SEM_LOT_UNITS") or "1"
            tick_raw = row.get("SEM_TICK_SIZE") or "0.05"
            strike_raw = row.get("SEM_STRIKE_PRICE") or ""
            opt_raw = (row.get("SEM_OPTION_TYPE") or "").strip().upper()
            exp_raw = (row.get("SEM_EXPIRY_DATE") or "").strip()[:10]

            segment = "NSE_FNO" if seg_code == "D" and exch == "NSE" else (
                "IDX_I" if inst_type == "INDEX" else f"{exch}_EQ"
            )
            expiry_dt: Optional[date] = None
            if len(exp_raw) == 10:
                try:
                    expiry_dt = date.fromisoformat(exp_raw)
                except ValueError:
                    expiry_dt = None

            opt_type: Optional[OptionType] = (
                OptionType(opt_raw) if opt_raw in ("CE", "PE") else None
            )
            strike: Optional[float] = None
            try:
                val = float(strike_raw) if strike_raw else None
                if val is not None and val > 0:
                    strike = val
            except ValueError:
                strike = None

            try:
                lot_size = max(1, int(float(lot_raw)))
            except ValueError:
                lot_size = 1

            try:
                tick_size = max(0.01, float(tick_raw))
            except ValueError:
                tick_size = 0.05

            rec = InstrumentRecord(
                security_id=sec_id,
                exchange_segment=segment,
                symbol=symbol,
                underlying_symbol=underlying,
                instrument_type=inst_type,
                strike_price=strike,
                option_type=opt_type,
                expiry_date=expiry_dt,
                lot_size=lot_size,
                tick_size=tick_size,
            )
            self.instruments_by_id[sec_id] = rec
            if inst_type in ("OPTIDX", "OPTSTK"):
                self.options_by_underlying.setdefault(underlying, []).append(rec)
            elif inst_type in ("FUTIDX", "FUTSTK"):
                self.futures_by_underlying.setdefault(underlying, []).append(rec)
            count += 1
        return count

    async def load_instrument_master(self) -> int:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(self.settings.dhan_scrip_master_url)
            resp.raise_for_status()
            return self.parse_scrip_master_csv(resp.text)

    def resolve_underlying(self, symbol: str) -> tuple[int, str, str]:
        clean = symbol.strip().upper().replace(".NS", "")
        if clean in DHAN_INDEX_TARGETS:
            return DHAN_INDEX_TARGETS[clean]
        for rec in self.instruments_by_id.values():
            if rec.symbol == clean and rec.exchange_segment in ("IDX_I", "NSE_EQ"):
                return (rec.security_id, rec.exchange_segment, rec.instrument_type)
        raise KeyError(f"Unknown Dhan underlying: {symbol}")

    async def fetch_expiry_list(self, underlying: str) -> list[date]:
        if not self.has_credentials():
            raise RuntimeError("Dhan credentials missing")
        sec_id, seg, _ = self.resolve_underlying(underlying)
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.post(
                f"{self.settings.dhan_base_url}/v2/optionchain/expirylist",
                headers=self._headers(),
                json={"UnderlyingScrip": sec_id, "UnderlyingSeg": seg},
            )
            r.raise_for_status()
            payload = r.json()
        raw_list = payload.get("data", []) if isinstance(payload, dict) else []
        out: list[date] = []
        for item in raw_list:
            try:
                out.append(date.fromisoformat(str(item)[:10]))
            except ValueError:
                continue
        return sorted(out)

    async def fetch_option_chain(
        self, underlying: str, expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        if not self.has_credentials():
            raise RuntimeError("Dhan credentials missing")
        sec_id, seg, _ = self.resolve_underlying(underlying)
        if expiry_date is None:
            expiries = await self.fetch_expiry_list(underlying)
            today = datetime.now(IST).date()
            upcoming = [e for e in expiries if e >= today]
            if not upcoming and not expiries:
                raise ValueError(f"No expiries returned from Dhan for {underlying}")
            expiry_date = upcoming[0] if upcoming else expiries[0]

        async with self._rate_lock:
            elapsed = time.monotonic() - self._last_chain_call_mono
            wait = self.settings.dhan_option_chain_min_interval_sec - elapsed
            if wait > 0:
                await asyncio.sleep(wait)
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.post(
                    f"{self.settings.dhan_base_url}/v2/optionchain",
                    headers=self._headers(),
                    json={
                        "UnderlyingScrip": sec_id,
                        "UnderlyingSeg": seg,
                        "Expiry": expiry_date.isoformat(),
                    },
                )
            self._last_chain_call_mono = time.monotonic()
            r.raise_for_status()
            raw = r.json()

        self.health.last_chain_at = datetime.now(IST)
        return self.parse_option_chain_payload(raw, expiry_date)

    def parse_option_chain_payload(self, raw: dict[str, Any], expiry_date: date) -> dict[str, Any]:
        data = raw.get("data", {}) if isinstance(raw, dict) else {}
        spot = float(data.get("last_price") or 0.0)
        oc_map = data.get("oc", {}) or {}
        contracts: list[OptionContractQuote] = []
        missing: list[str] = []

        for strike_str, pair in oc_map.items():
            try:
                strike = float(strike_str)
            except ValueError:
                continue
            for leg_key, opt_type in (("ce", OptionType.CE), ("pe", OptionType.PE)):
                leg = pair.get(leg_key)
                if not isinstance(leg, dict):
                    continue
                greeks = leg.get("greeks") or {}
                ltp = float(leg.get("last_price") or 0.0)
                bid = _opt_float(leg.get("top_bid_price") or leg.get("bid_price"))
                ask = _opt_float(leg.get("top_ask_price") or leg.get("ask_price"))
                if bid is None or ask is None:
                    missing.append(f"{strike}{opt_type.value}:bid_ask")
                contracts.append(
                    OptionContractQuote(
                        security_id=_opt_int(leg.get("security_id")),
                        strike_price=strike,
                        expiry_date=expiry_date,
                        option_type=opt_type,
                        ltp=ltp,
                        bid=bid,
                        ask=ask,
                        bid_qty=_opt_int(leg.get("top_bid_quantity") or leg.get("bid_qty")),
                        ask_qty=_opt_int(leg.get("top_ask_quantity") or leg.get("ask_qty")),
                        volume=int(leg.get("volume") or 0),
                        oi=int(leg.get("oi") or 0),
                        prev_oi=int(leg.get("previous_oi") or 0),
                        prev_close=_opt_float(leg.get("previous_close_price")),
                        dhan_iv=_opt_float(leg.get("implied_volatility")),
                        dhan_delta=_opt_float(greeks.get("delta")),
                        dhan_gamma=_opt_float(greeks.get("gamma")),
                        dhan_theta=_opt_float(greeks.get("theta")),
                        dhan_vega=_opt_float(greeks.get("vega")),
                        exchange_timestamp=datetime.now(IST),
                    )
                )

        if missing:
            self.health.missing_field_events.extend(missing[:5])
        return {
            "spot_price": spot,
            "expiry_date": expiry_date,
            "contracts": contracts,
            "timestamp": datetime.now(IST),
        }

    async def fetch_market_quotes_with_depth(
        self, instruments: dict[str, list[int]]
    ) -> list[MarketTick]:
        if not self.has_credentials():
            raise RuntimeError("Dhan credentials missing")
        async with self._rate_lock:
            elapsed = time.monotonic() - self._last_quote_call_mono
            wait = self.settings.dhan_quote_min_interval_sec - elapsed
            if wait > 0:
                await asyncio.sleep(wait)
            async with httpx.AsyncClient(timeout=8.0) as client:
                r = await client.post(
                    f"{self.settings.dhan_base_url}/v2/marketfeed/quote",
                    headers=self._headers(),
                    json=instruments,
                )
            self._last_quote_call_mono = time.monotonic()
            r.raise_for_status()
            payload = r.json()

        now = datetime.now(IST)
        self.health.last_quote_at = now
        return self.parse_market_quote_payload(payload, now)

    def parse_market_quote_payload(
        self, payload: dict[str, Any], received_at: Optional[datetime] = None
    ) -> list[MarketTick]:
        now = received_at or datetime.now(IST)
        data = payload.get("data", {}) if isinstance(payload, dict) else {}
        ticks: list[MarketTick] = []
        for segment, by_id in data.items():
            if not isinstance(by_id, dict):
                continue
            for sec_id_str, row in by_id.items():
                if not isinstance(row, dict):
                    continue
                sec_id = int(sec_id_str)
                ohlc = row.get("ohlc") or {}
                depth = row.get("depth") or {}
                buys = [
                    DepthLevel(
                        price=float(d.get("price") or 0),
                        quantity=int(d.get("quantity") or 0),
                        orders=int(d.get("orders") or 0),
                    )
                    for d in (depth.get("buy") or [])
                ]
                sells = [
                    DepthLevel(
                        price=float(d.get("price") or 0),
                        quantity=int(d.get("quantity") or 0),
                        orders=int(d.get("orders") or 0),
                    )
                    for d in (depth.get("sell") or [])
                ]
                ltt = row.get("last_trade_time")
                ex_ts: Optional[datetime] = None
                if isinstance(ltt, (int, float)) and ltt > 0:
                    ex_ts = datetime.fromtimestamp(float(ltt), tz=timezone.utc).astimezone(IST)
                rec = self.instruments_by_id.get(sec_id)
                ticks.append(
                    MarketTick(
                        security_id=sec_id,
                        symbol=rec.symbol if rec else str(sec_id),
                        exchange_segment=segment,
                        ltp=float(row.get("last_price") or ohlc.get("close") or 0.0),
                        prev_close=_opt_float(ohlc.get("close")),
                        open=_opt_float(ohlc.get("open")),
                        high=_opt_float(ohlc.get("high")),
                        low=_opt_float(ohlc.get("low")),
                        volume=int(row.get("volume") or 0),
                        oi=_opt_int(row.get("oi")),
                        prev_oi=_opt_int(row.get("oi_day_low")),
                        bid=buys[0].price if buys else None,
                        ask=sells[0].price if sells else None,
                        bid_qty=buys[0].quantity if buys else None,
                        ask_qty=sells[0].quantity if sells else None,
                        depth_buy=buys,
                        depth_sell=sells,
                        exchange_timestamp=ex_ts,
                        received_at=now,
                        data_source="dhan_quote_api",
                    )
                )
        return ticks

    async def fetch_historical_candles(
        self,
        symbol: str,
        interval: str = "5",
        days_back: int = 5,
    ) -> list[dict[str, Any]]:
        if not self.has_credentials():
            raise RuntimeError("Dhan credentials missing")
        sec_id, seg, inst = self.resolve_underlying(symbol)
        is_intraday = interval in ("1", "5", "15", "25", "60")
        now_ist = datetime.now(IST)
        from_dt = datetime.fromtimestamp(
            now_ist.timestamp() - days_back * 86400, tz=IST
        ).date()
        to_dt = now_ist.date()

        if is_intraday:
            endpoint = "/v2/charts/intraday"
            body = {
                "securityId": str(sec_id),
                "exchangeSegment": seg,
                "instrument": inst,
                "interval": interval,
                "fromDate": f"{from_dt.isoformat()} 09:15:00",
                "toDate": f"{to_dt.isoformat()} 15:30:00",
            }
        else:
            endpoint = "/v2/charts/historical"
            body = {
                "securityId": str(sec_id),
                "exchangeSegment": seg,
                "instrument": inst,
                "expiryCode": 0,
                "fromDate": from_dt.isoformat(),
                "toDate": datetime.fromtimestamp(now_ist.timestamp() + 86400, tz=IST)
                .date()
                .isoformat(),
            }

        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.post(
                f"{self.settings.dhan_base_url}{endpoint}",
                headers=self._headers(),
                json=body,
            )
            r.raise_for_status()
            payload = r.json()

        timestamps = payload.get("timestamp") or []
        opens = payload.get("open") or []
        highs = payload.get("high") or []
        lows = payload.get("low") or []
        closes = payload.get("close") or []
        volumes = payload.get("volume") or []

        candles = []
        for idx, ts in enumerate(timestamps):
            if idx >= len(closes) or closes[idx] is None:
                continue
            epoch_s = int(ts / 1000) if ts > 1e11 else int(ts)
            candles.append(
                {
                    "ts": datetime.fromtimestamp(epoch_s, tz=timezone.utc).astimezone(IST),
                    "open": float(opens[idx] if idx < len(opens) and opens[idx] is not None else closes[idx]),
                    "high": float(highs[idx] if idx < len(highs) and highs[idx] is not None else closes[idx]),
                    "low": float(lows[idx] if idx < len(lows) and lows[idx] is not None else closes[idx]),
                    "close": float(closes[idx]),
                    "volume": int(volumes[idx] if idx < len(volumes) and volumes[idx] is not None else 0),
                }
            )
        return candles


def _opt_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _opt_int(val: Any) -> Optional[int]:
    if val is None or val == "":
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None
