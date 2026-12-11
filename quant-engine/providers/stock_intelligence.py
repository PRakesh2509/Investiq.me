from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import numpy as np

from app.quant.technical import compute_indicators_for_df
from providers.upstox.upstox_historical import UpstoxHistoricalService
from providers.upstox.upstox_instruments import UpstoxInstrumentsService
from providers.upstox.upstox_quotes import UpstoxQuotesService

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

SUPPORTED_EXCHANGES = frozenset({"NSE", "BSE"})

NIFTY_SECTOR_INDEX: dict[str, list[str]] = {
    "Energy": ["RELIANCE", "ONGC", "BPCL", "IOC", "GAIL"],
    "IT Services": ["TCS", "INFY", "WIPRO", "HCLTECH", "TECHM", "LTIM"],
    "Financials": ["HDFCBANK", "ICICIBANK", "SBIN", "AXISBANK", "KOTAKBANK", "BAJFINANCE"],
    "Auto": ["TATAMOTORS", "MARUTI", "M&M", "BAJAJ-AUTO", "EICHERMOT"],
    "Pharma": ["SUNPHARMA", "DRREDDY", "CIPLA", "DIVISLAB", "LUPIN"],
    "FMCG": ["HINDUNILVR", "ITC", "NESTLEIND", "BRITANNIA", "TATACONSUM"],
    "Metals": ["TATASTEEL", "JSWSTEEL", "HINDALCO", "COALINDIA", "VEDL"],
}


class StockIntelligenceService:
    """
    Phase 10 NSE/BSE Stock Market Intelligence over permitted Upstox market-data APIs.
    Strictly validates symbol and exchange; computes technical indicators, historical
    returns, relative strength vs NIFTY, sector performance, and stock screening.
    """

    def __init__(
        self,
        quotes: UpstoxQuotesService,
        historical: UpstoxHistoricalService,
        instruments: UpstoxInstrumentsService,
    ) -> None:
        self._quotes = quotes
        self._historical = historical
        self._instruments = instruments

    @staticmethod
    def validate_symbol_and_exchange(symbol: str, exchange: str = "NSE") -> tuple[bool, str, str, str]:
        ex = (exchange or "NSE").strip().upper()
        if ex not in SUPPORTED_EXCHANGES:
            return False, "", "", f"Unsupported exchange '{exchange}'; permitted: NSE, BSE."
        sym = (symbol or "").strip().upper().replace(".NS", "").replace(".BO", "")
        if not sym or len(sym) > 32 or not all(c.isalnum() or c in "-&_ " for c in sym):
            return False, "", "", f"Invalid stock symbol '{symbol}'."
        return True, sym, ex, ""

    async def get_stock_intelligence(
        self,
        symbol: str,
        exchange: str = "NSE",
        timeframe: str = "15m",
        market_open: bool = True,
    ) -> dict[str, Any]:
        ok, norm_sym, ex, err = self.validate_symbol_and_exchange(symbol, exchange)
        if not ok:
            return {"ok": False, "available": False, "error": err}

        quote = await self._quotes.get_quote(
            norm_sym, exchange=ex, segment="CASH", market_open=market_open
        )
        daily_df = await self._historical.get_candles_df(
            norm_sym, timeframe="1d", days=90, exchange=ex, segment="CASH"
        )
        tf_df = (
            daily_df
            if timeframe.lower() in ("1d", "1day")
            else await self._historical.get_candles_df(
                norm_sym, timeframe=timeframe, days=15, exchange=ex, segment="CASH"
            )
        )
        bench_df = await self._historical.get_candles_df(
            "NIFTY", timeframe="1d", days=90, exchange="NSE", segment="CASH"
        )

        if quote is None and daily_df.empty and tf_df.empty:
            return {
                "ok": False,
                "available": False,
                "symbol": norm_sym,
                "exchange": ex,
                "error": "Upstox market data unavailable for this equity symbol.",
            }

        returns = self._compute_historical_returns(daily_df)
        bench_returns = self._compute_historical_returns(bench_df)
        rel_strength_20d = (
            round(returns["ret_20d_pct"] - bench_returns["ret_20d_pct"], 2)
            if returns.get("ret_20d_pct") is not None and bench_returns.get("ret_20d_pct") is not None
            else None
        )

        ind_df = tf_df if not tf_df.empty else daily_df
        technicals = (
            compute_indicators_for_df(ind_df, timeframe)
            if not ind_df.empty
            else {"available": False, "timeframe": timeframe}
        )

        return {
            "ok": True,
            "available": True,
            "provider": "upstox",
            "symbol": norm_sym,
            "exchange": ex,
            "quote": quote,
            "market_cap": quote.get("market_cap") if quote else None,
            "historical_returns": returns,
            "relative_strength_vs_nifty_20d": rel_strength_20d,
            "technicals": technicals,
            "timestamp": datetime.now(IST).isoformat(),
        }

    async def compute_sector_and_screener(self, market_open: bool = True) -> dict[str, Any]:
        all_syms = sorted({s for lst in NIFTY_SECTOR_INDEX.values() for s in lst})
        # Batch OHLC & LTP lookup via Upstox (supports up to 500 keys per call)
        ohlc_map = await self._quotes.get_ohlc_batch(all_syms[:50], exchange="NSE", segment="CASH")
        ltp_map = await self._quotes.get_ltp_batch(
            all_syms[:50], exchange="NSE", segment="CASH", market_open=market_open
        )

        stock_rows: list[dict[str, Any]] = []
        sector_summary: list[dict[str, Any]] = []
        for sector, syms in NIFTY_SECTOR_INDEX.items():
            changes: list[float] = []
            for sym in syms:
                vp = ltp_map.get(sym)
                ohlc = ohlc_map.get(sym)
                ltp = float(vp.value) if vp and vp.value else None
                prev_close = float(ohlc["close"]) if ohlc and ohlc.get("close") else None
                chg_pct = (
                    round(((ltp - prev_close) / prev_close) * 100.0, 2)
                    if ltp and prev_close and prev_close > 0
                    else None
                )
                if chg_pct is not None:
                    changes.append(chg_pct)
                if ltp is not None:
                    stock_rows.append(
                        {
                            "symbol": sym,
                            "sector": sector,
                            "exchange": "NSE",
                            "ltp": ltp,
                            "prev_close": prev_close,
                            "change_pct": chg_pct,
                            "ohlc": ohlc,
                            "validation_status": vp.validation_status if vp else "UNAVAILABLE",
                        }
                    )
            avg_chg = round(float(np.mean(changes)), 2) if changes else None
            sector_summary.append(
                {
                    "sector": sector,
                    "tracked_stocks": len(syms),
                    "live_count": len(changes),
                    "avg_change_pct": avg_chg,
                }
            )

        sector_summary.sort(key=lambda r: (r["avg_change_pct"] is not None, r["avg_change_pct"] or -999), reverse=True)
        gainers = sorted(
            [r for r in stock_rows if r.get("change_pct") is not None],
            key=lambda x: float(x["change_pct"]),
            reverse=True,
        )[:10]
        losers = sorted(
            [r for r in stock_rows if r.get("change_pct") is not None],
            key=lambda x: float(x["change_pct"]),
        )[:10]

        return {
            "ok": True,
            "provider": "upstox",
            "sectors": sector_summary,
            "top_gainers": gainers,
            "top_losers": losers,
            "screened_count": len(stock_rows),
            "timestamp": datetime.now(IST).isoformat(),
        }

    @staticmethod
    def _compute_historical_returns(df: Any) -> dict[str, Optional[float]]:
        if df is None or getattr(df, "empty", True):
            return {"ret_1d_pct": None, "ret_5d_pct": None, "ret_20d_pct": None, "ret_60d_pct": None}
        closes = df["close"].astype(float).tolist()
        if not closes:
            return {"ret_1d_pct": None, "ret_5d_pct": None, "ret_20d_pct": None, "ret_60d_pct": None}
        last = closes[-1]

        def _ret(offset: int) -> Optional[float]:
            if len(closes) <= offset or closes[-1 - offset] <= 0:
                return None
            return round(((last - closes[-1 - offset]) / closes[-1 - offset]) * 100.0, 2)

        return {
            "ret_1d_pct": _ret(1),
            "ret_5d_pct": _ret(5),
            "ret_20d_pct": _ret(20),
            "ret_60d_pct": _ret(min(60, len(closes) - 1)) if len(closes) > 1 else None,
        }
