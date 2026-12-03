from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

import pandas as pd

from .allowlist import ProhibitedGrowwEndpointError
from .groww_auth import GrowwAuthManager
from .groww_instruments import GrowwInstrumentsService
from .groww_validator import GrowwDataValidator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

INTERVAL_MAP: dict[str, str] = {
    "1m": "1minute",
    "1min": "1minute",
    "1minute": "1minute",
    "5m": "5minute",
    "5min": "5minute",
    "5minute": "5minute",
    "15m": "15minute",
    "15min": "15minute",
    "15minute": "15minute",
    "30m": "30minute",
    "30min": "30minute",
    "30minute": "30minute",
    "1h": "1hour",
    "60m": "1hour",
    "1hour": "1hour",
    "1d": "1day",
    "1day": "1day",
}


class GrowwHistoricalService:
    """
    Fetches historical candles via Groww's currently supported V2 endpoint
    `get_historical_candles` (`/v1/historical/candles`) for 1m, 5m, 15m, 30m, 1h, and 1d.
    Explicitly avoids the deprecated `/v1/historical/candle/range` endpoint.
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

    async def get_candles_df(
        self,
        symbol: str,
        timeframe: str = "5m",
        days: int = 5,
        exchange: Optional[str] = None,
        segment: str = "CASH",
    ) -> pd.DataFrame:
        client = self._auth.get_allowlisted_client()
        if client is None:
            return pd.DataFrame()

        candle_interval = INTERVAL_MAP.get(timeframe.lower(), "5minute")
        ex_resolved, _, groww_sym = self._instruments.resolve_cash_symbol(
            symbol, exchange or self._instruments.get_index_exchange(symbol)
        )
        now = datetime.now(IST)
        start_dt = now - timedelta(days=max(1, days))
        start_str = start_dt.strftime("%Y-%m-%d %H:%M:%S")
        end_str = now.strftime("%Y-%m-%d %H:%M:%S")

        def _call() -> dict[str, Any]:
            return client.get_historical_candles(
                exchange=ex_resolved,
                segment=segment.upper(),
                groww_symbol=groww_sym,
                start_time=start_str,
                end_time=end_str,
                candle_interval=candle_interval,
            )

        try:
            raw = await asyncio.to_thread(_call)
        except ProhibitedGrowwEndpointError:
            raise
        except Exception as exc:
            logger.warning("Groww get_historical_candles failed for %s (%s): %s", groww_sym, candle_interval, exc)
            return pd.DataFrame()

        ok, err = self._validator.validate_api_envelope(raw, "/v1/historical/candles")
        if not ok or not isinstance(raw, dict):
            if err:
                self._auth.mark_auth_failure(err)
            return pd.DataFrame()

        candles_raw = raw.get("candles")
        if not isinstance(candles_raw, list) or not candles_raw:
            return pd.DataFrame()

        rows: list[dict[str, Any]] = []
        for item in candles_raw:
            # Supports both V2 list tuples [ts, o, h, l, c, v(, oi)] and dict rows
            if isinstance(item, (list, tuple)) and len(item) >= 6:
                ts_raw, o, h, low_p, c, v = item[0], item[1], item[2], item[3], item[4], item[5]
            elif isinstance(item, dict):
                ts_raw = item.get("timestamp") or item.get("ts") or item.get("time")
                o = item.get("open")
                h = item.get("high")
                low_p = item.get("low")
                c = item.get("close")
                v = item.get("volume", 0)
            else:
                continue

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
