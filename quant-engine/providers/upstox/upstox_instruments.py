from __future__ import annotations

import asyncio
import gzip
import json
import logging
import zlib
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from .allowlist import assert_allowed_upstox_url
from .upstox_auth import UpstoxAuthManager

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

UPSTOX_NSE_INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz"
UPSTOX_BSE_INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz"
UPSTOX_SEARCH_INSTRUMENTS_URL = "https://api.upstox.com/v2/search/instruments"


def _stable_id(symbol: str) -> int:
    return int(zlib.crc32(symbol.encode("utf-8")) & 0x7FFFFFFF)


@dataclass
class UpstoxInstrumentSpec:
    exchange: str
    segment: str
    trading_symbol: str
    instrument_key: str
    exchange_token: str
    underlying_symbol: str
    instrument_type: str
    lot_size: int = 1
    tick_size: float = 0.05
    expiry_date: Optional[str] = None
    strike_price: Optional[float] = None
    isin: Optional[str] = None


KNOWN_INDICES: dict[str, dict[str, Any]] = {
    "NIFTY": {
        "exchange": "NSE",
        "segment": "NSE_INDEX",
        "trading_symbol": "Nifty 50",
        "instrument_key": "NSE_INDEX|Nifty 50",
        "lot_size": 75,
        "step": 50.0,
    },
    "BANKNIFTY": {
        "exchange": "NSE",
        "segment": "NSE_INDEX",
        "trading_symbol": "Nifty Bank",
        "instrument_key": "NSE_INDEX|Nifty Bank",
        "lot_size": 30,
        "step": 100.0,
    },
    "FINNIFTY": {
        "exchange": "NSE",
        "segment": "NSE_INDEX",
        "trading_symbol": "Nifty Fin Service",
        "instrument_key": "NSE_INDEX|Nifty Fin Service",
        "lot_size": 65,
        "step": 50.0,
    },
    "MIDCPNIFTY": {
        "exchange": "NSE",
        "segment": "NSE_INDEX",
        "trading_symbol": "NIFTY MID SELECT",
        "instrument_key": "NSE_INDEX|NIFTY MID SELECT",
        "lot_size": 120,
        "step": 25.0,
    },
    "SENSEX": {
        "exchange": "BSE",
        "segment": "BSE_INDEX",
        "trading_symbol": "SENSEX",
        "instrument_key": "BSE_INDEX|SENSEX",
        "lot_size": 20,
        "step": 100.0,
    },
    "INDIAVIX": {
        "exchange": "NSE",
        "segment": "NSE_INDEX",
        "trading_symbol": "India VIX",
        "instrument_key": "NSE_INDEX|India VIX",
        "lot_size": 1,
        "step": 1.0,
    },
}

ALIAS_TO_UNDERLYING: dict[str, str] = {
    "NIFTY": "NIFTY",
    "NIFTY 50": "NIFTY",
    "NIFTY50": "NIFTY",
    "BANKNIFTY": "BANKNIFTY",
    "BANK NIFTY": "BANKNIFTY",
    "NIFTY BANK": "BANKNIFTY",
    "FINNIFTY": "FINNIFTY",
    "FIN NIFTY": "FINNIFTY",
    "NIFTY FIN SERVICE": "FINNIFTY",
    "MIDCPNIFTY": "MIDCPNIFTY",
    "MIDCAP NIFTY": "MIDCPNIFTY",
    "NIFTY MID SELECT": "MIDCPNIFTY",
    "SENSEX": "SENSEX",
    "INDIA VIX": "INDIAVIX",
    "INDIAVIX": "INDIAVIX",
}

KNOWN_NSE_EQUITY_KEYS: dict[str, str] = {
    "RELIANCE": "NSE_EQ|INE002A01018",
    "TCS": "NSE_EQ|INE467B01029",
    "HDFCBANK": "NSE_EQ|INE040A01034",
    "ICICIBANK": "NSE_EQ|INE090A01021",
    "INFY": "NSE_EQ|INE009A01021",
    "SBIN": "NSE_EQ|INE062A01020",
    "BHARTIARTL": "NSE_EQ|INE397D01024",
    "ITC": "NSE_EQ|INE154A01025",
    "KOTAKBANK": "NSE_EQ|INE237A01028",
    "LT": "NSE_EQ|INE018A01030",
    "AXISBANK": "NSE_EQ|INE238A01034",
    "HINDUNILVR": "NSE_EQ|INE030A01027",
    "BAJFINANCE": "NSE_EQ|INE296A01024",
    "MARUTI": "NSE_EQ|INE585B01010",
    "SUNPHARMA": "NSE_EQ|INE044A01036",
    "WIPRO": "NSE_EQ|INE075A01022",
    "HCLTECH": "NSE_EQ|INE860A01027",
    "TECHM": "NSE_EQ|INE669C01036",
    "LTIM": "NSE_EQ|INE214T01019",
    "TATAMOTORS": "NSE_EQ|INE155A01022",
    "M&M": "NSE_EQ|INE101A01026",
    "BAJAJ-AUTO": "NSE_EQ|INE917I01010",
    "EICHERMOT": "NSE_EQ|INE066A01021",
    "DRREDDY": "NSE_EQ|INE089A01023",
    "CIPLA": "NSE_EQ|INE059A01026",
    "DIVISLAB": "NSE_EQ|INE361B01024",
    "LUPIN": "NSE_EQ|INE326A01037",
    "NESTLEIND": "NSE_EQ|INE239A01024",
    "BRITANNIA": "NSE_EQ|INE216A01030",
    "TATACONSUM": "NSE_EQ|INE192A01025",
    "TATASTEEL": "NSE_EQ|INE081A01020",
    "JSWSTEEL": "NSE_EQ|INE019A01038",
    "HINDALCO": "NSE_EQ|INE038A01020",
    "COALINDIA": "NSE_EQ|INE522F01014",
    "VEDL": "NSE_EQ|INE205A01025",
    "ONGC": "NSE_EQ|INE213A01029",
    "BPCL": "NSE_EQ|INE029A01011",
    "IOC": "NSE_EQ|INE242A01010",
    "GAIL": "NSE_EQ|INE129A01019",
    "NTPC": "NSE_EQ|INE733E01010",
    "POWERGRID": "NSE_EQ|INE752E01010",
    "TITAN": "NSE_EQ|INE280A01028",
    "ADANIENT": "NSE_EQ|INE423A01024",
    "ADANIPORTS": "NSE_EQ|INE742F01042",
    "ASIANPAINT": "NSE_EQ|INE021A01026",
}


class UpstoxInstrumentsService:
    """
    Resolves NSE/BSE Cash and F&O `instrument_key`s using curated static specs,
    Upstox's official NSE.json.gz master file, and allowlisted `/v2/search/instruments`.
    """

    def __init__(self, auth: UpstoxAuthManager) -> None:
        self._auth = auth
        self._rows: list[dict[str, Any]] = []
        self._loaded_at: Optional[datetime] = None
        self._by_symbol: dict[tuple[str, str, str], UpstoxInstrumentSpec] = {}
        self._eq_key_cache: dict[str, str] = dict(KNOWN_NSE_EQUITY_KEYS)
        self._fno_underlyings: set[str] = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX"}

    @property
    def is_loaded(self) -> bool:
        return bool(self._rows)

    @property
    def loaded_at(self) -> Optional[str]:
        return self._loaded_at.isoformat() if self._loaded_at else None

    @staticmethod
    def normalize_underlying(symbol: str) -> str:
        raw = (symbol or "").strip().upper()
        for suffix in (".NS", ".BO", "-EQ"):
            if raw.endswith(suffix):
                raw = raw[: -len(suffix)]
        return ALIAS_TO_UNDERLYING.get(raw, raw)

    def get_index_exchange(self, symbol: str) -> str:
        norm = self.normalize_underlying(symbol)
        if norm in KNOWN_INDICES:
            return str(KNOWN_INDICES[norm]["exchange"])
        return "NSE"

    def resolve_cash_symbol(self, symbol: str, exchange: str = "NSE") -> tuple[str, str, str]:
        """Returns `(exchange, trading_symbol, instrument_key)` from static cache or synced master."""
        raw = (symbol or "").strip()
        if "|" in raw:
            seg = raw.split("|", 1)[0].upper()
            ex_out = "BSE" if seg.startswith("BSE") else "NSE"
            return ex_out, raw.split("|", 1)[1], raw

        norm = self.normalize_underlying(raw)
        ex = exchange.upper()
        if norm in KNOWN_INDICES and (ex == KNOWN_INDICES[norm]["exchange"] or norm == "SENSEX"):
            cfg = KNOWN_INDICES[norm]
            return str(cfg["exchange"]), str(cfg["trading_symbol"]), str(cfg["instrument_key"])

        for seg in ("NSE_EQ", "BSE_EQ", "CASH"):
            spec = self._by_symbol.get((ex, seg, norm))
            if spec:
                return spec.exchange, spec.trading_symbol, spec.instrument_key

        if ex == "NSE" and norm in self._eq_key_cache:
            return "NSE", norm, self._eq_key_cache[norm]

        prefix = f"{ex}_EQ"
        return ex, norm, f"{prefix}|{norm}"

    async def resolve_instrument_key_async(self, symbol: str, exchange: str = "NSE") -> tuple[str, str, str]:
        """Resolves `instrument_key`, querying `/v2/search/instruments` when not yet cached."""
        ex, ts, key = self.resolve_cash_symbol(symbol, exchange)
        if not key.endswith(f"|{ts}") or "|" in symbol:
            return ex, ts, key

        client = self._auth.get_http_client()
        if client is None:
            return ex, ts, key

        try:
            status_code, body = await client.get_json(
                UPSTOX_SEARCH_INSTRUMENTS_URL,
                headers=self._auth.get_headers(),
                params={"query": ts, "exchanges": ex, "segments": "EQ", "records": 5},
            )
            if status_code == 200 and isinstance(body, dict):
                data = body.get("data") or []
                for row in data:
                    if not isinstance(row, dict):
                        continue
                    rt = str(row.get("trading_symbol") or "").strip().upper()
                    rkey = str(row.get("instrument_key") or "").strip()
                    if rt == ts and rkey:
                        self._eq_key_cache[ts] = rkey
                        return ex, rt, rkey
                if data and isinstance(data[0], dict) and data[0].get("instrument_key"):
                    rkey = str(data[0]["instrument_key"]).strip()
                    self._eq_key_cache[ts] = rkey
                    return ex, ts, rkey
        except Exception as exc:
            logger.debug("Upstox search instruments lookup skipped for %s: %s", ts, exc)
        return ex, ts, key

    async def sync_instruments(self, force: bool = False) -> int:
        """Downloads and parses official Upstox `NSE.json.gz` from `assets.upstox.com`."""
        if not force and self._rows and self._loaded_at is not None:
            if (datetime.now(IST) - self._loaded_at).total_seconds() < 6 * 3600:
                return len(self._rows)

        assert_allowed_upstox_url(UPSTOX_NSE_INSTRUMENTS_URL)

        def _download_parse() -> list[dict[str, Any]]:
            r = httpx.get(UPSTOX_NSE_INSTRUMENTS_URL, timeout=45.0)
            r.raise_for_status()
            raw_bytes = gzip.decompress(r.content)
            parsed = json.loads(raw_bytes.decode("utf-8"))
            return parsed if isinstance(parsed, list) else []

        rows = await asyncio.to_thread(_download_parse)
        if not rows:
            return 0
        self._rows = rows
        self._loaded_at = datetime.now(IST)
        self._index_rows(rows)
        logger.info("Upstox NSE instrument master synced: %d rows indexed=%d", len(rows), len(self._by_symbol))
        return len(rows)

    def _index_rows(self, rows: list[dict[str, Any]]) -> None:
        by_sym: dict[tuple[str, str, str], UpstoxInstrumentSpec] = {}
        underlyings: set[str] = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX"}
        for row in rows:
            if not isinstance(row, dict):
                continue
            seg = str(row.get("segment") or "").strip().upper()
            ex = "BSE" if seg.startswith("BSE") else "NSE"
            ts = str(row.get("trading_symbol") or row.get("name") or "").strip().upper()
            ikey = str(row.get("instrument_key") or "").strip()
            if not seg or not ts or not ikey:
                continue
            tok = str(row.get("exchange_token") or "").strip()
            und = str(row.get("underlying_symbol") or row.get("asset_symbol") or ts).strip().upper()
            itype = str(row.get("instrument_type") or "").strip().upper()
            lot = max(1, int(float(row.get("lot_size") or 1)))
            tick = max(0.01, float(row.get("tick_size") or 0.05))
            exp_raw = row.get("expiry")
            exp_iso: Optional[str] = None
            if isinstance(exp_raw, (int, float)) and exp_raw > 0:
                sec = float(exp_raw) / 1000.0 if exp_raw > 1e11 else float(exp_raw)
                exp_iso = datetime.fromtimestamp(sec, tz=IST).date().isoformat()
            elif isinstance(exp_raw, str) and len(exp_raw.strip()) >= 10:
                exp_iso = exp_raw.strip()[:10]
            strike = None
            if row.get("strike_price") not in (None, ""):
                try:
                    strike = float(row["strike_price"])
                except (TypeError, ValueError):
                    strike = None
            spec = UpstoxInstrumentSpec(
                exchange=ex,
                segment=seg,
                trading_symbol=ts,
                instrument_key=ikey,
                exchange_token=tok or str(_stable_id(ikey)),
                underlying_symbol=und,
                instrument_type=itype,
                lot_size=lot,
                tick_size=tick,
                expiry_date=exp_iso,
                strike_price=strike,
                isin=str(row.get("isin") or "").strip() or None,
            )
            by_sym[(ex, seg, ts)] = spec
            if seg.endswith("_EQ"):
                self._eq_key_cache[ts] = ikey
            if seg.endswith("_FO") and und:
                underlyings.add(und)
        self._by_symbol = by_sym
        self._fno_underlyings = underlyings

    def get_lot_size(self, symbol: str, exchange: str = "NSE") -> int:
        norm = self.normalize_underlying(symbol)
        for spec in self._by_symbol.values():
            if spec.segment.endswith("_FO") and spec.underlying_symbol == norm and spec.lot_size > 1:
                return spec.lot_size
        if norm in KNOWN_INDICES:
            return int(KNOWN_INDICES[norm]["lot_size"])
        return 1

    def get_feed_token_for_symbol(
        self, symbol: str, exchange: str = "NSE", segment: str = "CASH"
    ) -> Optional[dict[str, str]]:
        ex, ts, ikey = self.resolve_cash_symbol(symbol, exchange)
        if not ikey or ikey.endswith(f"|{ts}"):
            spec = self._by_symbol.get((ex, f"{ex}_EQ", ts))
            if not spec:
                return None
            ikey = spec.instrument_key
            tok = spec.exchange_token
        else:
            tok = str(_stable_id(ikey))
        return {
            "exchange": ex,
            "segment": segment,
            "exchange_token": tok,
            "trading_symbol": ts,
            "instrument_key": ikey,
        }

    def list_eligible_fno_stocks(self) -> list[str]:
        index_names = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BANKEX"}
        return sorted(u for u in self._fno_underlyings if u not in index_names)

    def get_futures_contracts_for_underlying(self, symbol: str, exchange: str = "NSE") -> list[UpstoxInstrumentSpec]:
        norm = self.normalize_underlying(symbol)
        out = [
            spec
            for spec in self._by_symbol.values()
            if spec.exchange == exchange.upper()
            and spec.segment.endswith("_FO")
            and spec.underlying_symbol == norm
            and "FUT" in spec.instrument_type
        ]
        out.sort(key=lambda s: s.expiry_date or "9999-99-99")
        return out
