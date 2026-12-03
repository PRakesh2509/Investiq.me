from __future__ import annotations

import asyncio
import logging
import zlib
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx
import pandas as pd

from .allowlist import assert_allowed_groww_url
from .groww_auth import GrowwAuthManager

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

GROWW_INSTRUMENT_CSV_URL = "https://growwapi-assets.groww.in/instruments/instrument.csv"


def _stable_id(symbol: str) -> int:
    return int(zlib.crc32(symbol.encode("utf-8")) & 0x7FFFFFFF)


@dataclass
class GrowwInstrumentSpec:
    exchange: str
    segment: str
    trading_symbol: str
    groww_symbol: str
    exchange_token: str
    underlying_symbol: str
    instrument_type: str
    lot_size: int = 1
    tick_size: float = 0.05
    expiry_date: Optional[str] = None
    strike_price: Optional[float] = None
    isin: Optional[str] = None


# Canonical index specifications (static metadata; never fabricates prices or option chains)
KNOWN_INDICES: dict[str, dict[str, Any]] = {
    "NIFTY": {
        "exchange": "NSE",
        "segment": "CASH",
        "trading_symbol": "NIFTY",
        "groww_symbol": "NSE-NIFTY",
        "lot_size": 75,
        "step": 50.0,
    },
    "BANKNIFTY": {
        "exchange": "NSE",
        "segment": "CASH",
        "trading_symbol": "BANKNIFTY",
        "groww_symbol": "NSE-BANKNIFTY",
        "lot_size": 30,
        "step": 100.0,
    },
    "FINNIFTY": {
        "exchange": "NSE",
        "segment": "CASH",
        "trading_symbol": "FINNIFTY",
        "groww_symbol": "NSE-FINNIFTY",
        "lot_size": 65,
        "step": 50.0,
    },
    "MIDCPNIFTY": {
        "exchange": "NSE",
        "segment": "CASH",
        "trading_symbol": "MIDCPNIFTY",
        "groww_symbol": "NSE-MIDCPNIFTY",
        "lot_size": 120,
        "step": 25.0,
    },
    "SENSEX": {
        "exchange": "BSE",
        "segment": "CASH",
        "trading_symbol": "SENSEX",
        "groww_symbol": "BSE-SENSEX",
        "lot_size": 20,
        "step": 100.0,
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
    "MIDCPNIFTY": "MIDCPNIFTY",
    "MIDCAP NIFTY": "MIDCPNIFTY",
    "SENSEX": "SENSEX",
    "INDIA VIX": "INDIAVIX",
    "INDIAVIX": "INDIAVIX",
}


class GrowwInstrumentsService:
    """
    Loads and validates Groww's official instrument master CSV (`instrument.csv`)
    for NSE and BSE CASH + FNO contracts.
    """

    def __init__(self, auth: GrowwAuthManager) -> None:
        self._auth = auth
        self._df: Optional[pd.DataFrame] = None
        self._loaded_at: Optional[datetime] = None
        self._by_symbol: dict[tuple[str, str, str], GrowwInstrumentSpec] = {}
        self._fno_underlyings: set[str] = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX"}

    @property
    def is_loaded(self) -> bool:
        return self._df is not None and not self._df.empty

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
        """Returns `(exchange, trading_symbol, groww_symbol)` validated against CSV when loaded."""
        norm = self.normalize_underlying(symbol)
        ex = exchange.upper()
        if norm in KNOWN_INDICES and ex == KNOWN_INDICES[norm]["exchange"]:
            cfg = KNOWN_INDICES[norm]
            return cfg["exchange"], cfg["trading_symbol"], cfg["groww_symbol"]
        if (ex, "CASH", norm) in self._by_symbol:
            s = self._by_symbol[(ex, "CASH", norm)]
            return s.exchange, s.trading_symbol, s.groww_symbol
        if (ex, "CASH", f"{norm}-EQ") in self._by_symbol:
            s = self._by_symbol[(ex, "CASH", f"{norm}-EQ")]
            return s.exchange, s.trading_symbol, s.groww_symbol
        return ex, norm, f"{ex}-{norm}"

    async def sync_instruments(self, force: bool = False) -> int:
        """Downloads and parses `instrument.csv` from `growwapi-assets.groww.in`."""
        if not force and self._df is not None and self._loaded_at is not None:
            age = (datetime.now(IST) - self._loaded_at).total_seconds()
            if age < 6 * 3600:
                return len(self._df)

        assert_allowed_groww_url(GROWW_INSTRUMENT_CSV_URL)

        def _read_csv_from_sdk_or_http() -> pd.DataFrame:
            client = self._auth.get_allowlisted_client()
            if client is not None:
                df = client.get_all_instruments()
                if isinstance(df, pd.DataFrame) and not df.empty:
                    return df
            import io

            r = httpx.get(GROWW_INSTRUMENT_CSV_URL, timeout=30.0)
            r.raise_for_status()
            return pd.read_csv(io.StringIO(r.text), dtype=str)

        df = await asyncio.to_thread(_read_csv_from_sdk_or_http)
        if df.empty:
            return 0

        self._df = df
        self._loaded_at = datetime.now(IST)
        self._index_dataframe(df)
        logger.info("Groww instrument master synced: %d rows indexed=%d", len(df), len(self._by_symbol))
        return len(df)

    def _index_dataframe(self, df: pd.DataFrame) -> None:
        by_sym: dict[tuple[str, str, str], GrowwInstrumentSpec] = {}
        underlyings: set[str] = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX"}
        cols = set(df.columns)
        for row in df.to_dict(orient="records"):
            ex = str(row.get("exchange") or "").strip().upper()
            seg = str(row.get("segment") or "").strip().upper()
            ts = str(row.get("trading_symbol") or "").strip().upper()
            gs = str(row.get("groww_symbol") or f"{ex}-{ts}").strip()
            tok = str(row.get("exchange_token") or "").strip()
            und = str(row.get("underlying_symbol") or ts).strip().upper()
            itype = str(row.get("instrument_type") or "").strip().upper()
            if not ex or not seg or not ts:
                continue
            try:
                lot = int(float(row.get("lot_size") or 1))
            except (TypeError, ValueError):
                lot = 1
            try:
                tick = float(row.get("tick_size") or 0.05)
            except (TypeError, ValueError):
                tick = 0.05
            strike = None
            if "strike_price" in cols and row.get("strike_price") not in (None, "", "nan", "NaN"):
                try:
                    strike = float(row["strike_price"])
                except (TypeError, ValueError):
                    strike = None
            exp = str(row.get("expiry_date") or "").strip()[:10] or None
            spec = GrowwInstrumentSpec(
                exchange=ex,
                segment=seg,
                trading_symbol=ts,
                groww_symbol=gs,
                exchange_token=tok or str(_stable_id(gs)),
                underlying_symbol=und,
                instrument_type=itype,
                lot_size=max(1, lot),
                tick_size=max(0.01, tick),
                expiry_date=exp,
                strike_price=strike,
                isin=str(row.get("isin") or "").strip() or None,
            )
            by_sym[(ex, seg, ts)] = spec
            if seg == "FNO" and und:
                underlyings.add(und)

        self._by_symbol = by_sym
        self._fno_underlyings = underlyings

    def get_lot_size(self, symbol: str, exchange: str = "NSE") -> int:
        norm = self.normalize_underlying(symbol)
        if self._df is not None and not self._df.empty:
            sub = self._df[
                (self._df.get("segment") == "FNO")
                & (
                    (self._df.get("underlying_symbol") == norm)
                    | (self._df.get("trading_symbol").astype(str).str.startswith(norm))
                )
            ]
            if not sub.empty:
                try:
                    return max(1, int(float(sub.iloc[0]["lot_size"])))
                except Exception:
                    pass
        if norm in KNOWN_INDICES:
            return int(KNOWN_INDICES[norm]["lot_size"])
        return 1

    def get_feed_token_for_symbol(
        self, symbol: str, exchange: str = "NSE", segment: str = "CASH"
    ) -> Optional[dict[str, str]]:
        norm = self.normalize_underlying(symbol)
        for cand in (norm, f"{norm}-EQ"):
            spec = self._by_symbol.get((exchange.upper(), segment.upper(), cand))
            if spec and spec.exchange_token:
                return {
                    "exchange": spec.exchange,
                    "segment": spec.segment,
                    "exchange_token": spec.exchange_token,
                    "trading_symbol": spec.trading_symbol,
                    "groww_symbol": spec.groww_symbol,
                }
        return None

    def list_eligible_fno_stocks(self) -> list[str]:
        index_names = {"NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BANKEX"}
        return sorted(u for u in self._fno_underlyings if u not in index_names)

    def get_futures_contracts_for_underlying(self, symbol: str, exchange: str = "NSE") -> list[GrowwInstrumentSpec]:
        norm = self.normalize_underlying(symbol)
        out = [
            spec
            for spec in self._by_symbol.values()
            if spec.exchange == exchange.upper()
            and spec.segment == "FNO"
            and spec.underlying_symbol == norm
            and "FUT" in spec.instrument_type
        ]
        out.sort(key=lambda s: s.expiry_date or "9999-99-99")
        return out
