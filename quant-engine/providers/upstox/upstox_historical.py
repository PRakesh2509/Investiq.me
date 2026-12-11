from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any, Optional
from urllib.parse import quote
from zoneinfo import ZoneInfo

import pandas as pd

from .allowlist import ProhibitedUpstoxEndpointError
from .upstox_auth import UpstoxAuthManager
from .upstox_instruments import UpstoxInstrumentsService
from .upstox_validator import UpstoxDataValidator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

INTERVAL_SPECS: dict[str, tuple[str, int, str]] = {
    "1m": ("minutes", 1, "1minute"),
    "1min": ("minutes", 1, "1minute"),
    "1minute": ("minutes", 1, "1minute"),
    "5m": ("minutes", 5, "5minute"),
    "5min": ("minutes", 5, "5minute"),
    "5minute": ("minutes", 5, "5minute"),
    "15m": ("minutes", 15, "15minute"),
    "15min": ("minutes", 15, "15minute"),
    "15minute": ("minutes", 15, "15minute"),
    "30m": ("minutes", 30, "30minute"),
    "30min": ("minutes", 30, "30minute"),
    "30minute": ("minutes", 30, "30minute"),
    "1h": ("hours", 1, "60minute"),
    "60m": ("hours", 1, "60minute"),
    "1hour": ("hours", 1, "60minute"),
    "1d": ("days", 1, "day"),
    "1day": ("days", 1, "day"),
}


class UpstoxHistoricalService:
    """
    Fetches historical & intraday OHLCV candles from Upstox V3 endpoints
    (`/v3/historical-candle/...`) with V2 fallback (`/v2/historical-candle/...`).
    """

    def __init__(
        self,
        auth: UpstoxAuthManager,
        instruments: UpstoxInstrumentsService,
        validator: UpstoxDataValidator,
    ) -> None:
        self._auth = auth
        self._instruments = instruments
        self._validator = validator

    async def get_candles_df(
        self,
        symbol: str,
        timeframe: str = "5m",
        days: int = 5,
        exchange: Optional[str] = None,
        segment: str = "CASH",
    ) -> pd.DataFrame:
        client = self._auth.get_http_client()
        if client is None:
            return pd.DataFrame()

        unit, interval_num, v2_interval = INTERVAL_SPECS.get(timeframe.lower(), ("minutes", 5, "5minute"))
        _, _, ikey = await self._instruments.resolve_instrument_key_async(
            symbol, exchange or self._instruments.get_index_exchange(symbol)
        )
        encoded_key = quote(ikey, safe="")
        now = datetime.now(IST)
        to_date = now.date().isoformat()
        from_date = (now - timedelta(days=max(1, days))).date().isoformat()

        urls = [
            f"https://api.upstox.com/v3/historical-candle/{encoded_key}/{unit}/{interval_num}/{to_date}/{from_date}",
            f"https://api.upstox.com/v2/historical-candle/{encoded_key}/{v2_interval}/{to_date}/{from_date}",
        ]
        if unit != "days":
            urls.insert(0, f"https://api.upstox.com/v3/historical-candle/intraday/{encoded_key}/{unit}/{interval_num}")

        merged_rows: list[Any] = []
        for url in urls:
            try:
                status_code, body = await client.get_json(url, headers=self._auth.get_headers())
                ok, _ = self._validator.validate_api_envelope(body, "/v3/historical-candle/")
                if status_code == 200 and ok and isinstance(body, dict):
                    candles = (body.get("data") or {}).get("candles") or []
                    if isinstance(candles, list) and candles:
                        merged_rows.extend(candles)
                        if unit == "days" or len(merged_rows) >= 200:
                            break
            except ProhibitedUpstoxEndpointError:
                raise
            except Exception as exc:
                logger.debug("Upstox candle request skipped (%s): %s", url, exc)

        return self.parse_candles_list(merged_rows)

    def parse_candles_list(self, candles_raw: list[Any]) -> pd.DataFrame:
        if not candles_raw:
            return pd.DataFrame()

        rows: list[dict[str, Any]] = []
        for item in candles_raw:
            if not isinstance(item, (list, tuple)) or len(item) < 5:
                continue
            ts_raw, o, h, low_p, c = item[0], item[1], item[2], item[3], item[4]
            v = item[5] if len(item) >= 6 else 0
            try:
                of, hf, lf, cf = float(o), float(h), float(low_p), float(c)
                vf = max(0.0, float(v or 0.0))
            except (TypeError, ValueError):
                continue
            if min(of, hf, lf, cf) <= 0 or hf < lf:
                continue
            dt = self._validator.parse_exchange_timestamp(ts_raw)
            if dt is None:
                continue
            rows.append(
                {
                    "timestamp": dt,
                    "open": of,
                    "high": hf,
                    "low": lf,
                    "close": cf,
                    "volume": vf,
                    "is_completed": True,
                }
            )

        if not rows:
            return pd.DataFrame()

        df = pd.DataFrame(rows).drop_duplicates(subset=["timestamp"]).sort_values("timestamp").reset_index(drop=True)
        self._auth.mark_market_data_success()
        return df
