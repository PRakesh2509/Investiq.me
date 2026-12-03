from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import quote
from zoneinfo import ZoneInfo

import httpx

from app.config import Settings, get_settings, read_shared_market_data_store
from app.models.schemas import OptionContractQuote, OptionType

IST = ZoneInfo("Asia/Kolkata")

UPSTOX_INDEX_KEYS: dict[str, str] = {
    "NIFTY": "NSE_INDEX|Nifty 50",
    "NIFTY 50": "NSE_INDEX|Nifty 50",
    "BANKNIFTY": "NSE_INDEX|Nifty Bank",
    "BANK NIFTY": "NSE_INDEX|Nifty Bank",
    "FINNIFTY": "NSE_INDEX|Nifty Fin Service",
    "FIN NIFTY": "NSE_INDEX|Nifty Fin Service",
    "MIDCPNIFTY": "NSE_INDEX|NIFTY MID SELECT",
    "MIDCAP NIFTY": "NSE_INDEX|NIFTY MID SELECT",
    "SENSEX": "BSE_INDEX|SENSEX",
}


class AlternativeMarketDataAdapter:
    """
    Decoupled Authorized Market Data Provider adapter (Upstox v2 or Custom HTTPS Relay)
    so the Python Quant Engine operates independently of personal broker endpoints.
    """

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()
        self.last_error: Optional[str] = None
        self.last_fetch_at: Optional[datetime] = None

    def current_config(self) -> dict[str, Any]:
        return read_shared_market_data_store(self.settings)

    def has_active_provider(self) -> bool:
        cfg = self.current_config()
        p = cfg.get("provider")
        if cfg.get("disconnected") or p in (None, "", "none"):
            return False
        if p == "upstox":
            return bool(cfg.get("access_token"))
        if p == "custom_rest":
            return bool(cfg.get("base_url"))
        return False

    def provider_name(self) -> str:
        cfg = self.current_config()
        p = str(cfg.get("provider") or "none")
        if p == "upstox":
            return "Upstox v2"
        if p == "custom_rest":
            return str(cfg.get("provider_label") or "Authorized Market Feed")
        return "Not Configured"

    async def fetch_expiry_list(self, underlying: str) -> list[date]:
        cfg = self.current_config()
        p = cfg.get("provider")
        clean = underlying.strip().upper()
        if p == "upstox":
            tok = cfg["access_token"]
            key = UPSTOX_INDEX_KEYS.get(clean)
            if not key:
                raise KeyError(f"Unsupported Upstox underlying: {underlying}")
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(
                    f"https://api.upstox.com/v2/option/contract?instrument_key={quote(key, safe='')}",
                    headers={"Accept": "application/json", "Authorization": f"Bearer {tok}"},
                )
            r.raise_for_status()
            rows = (r.json() or {}).get("data") or []
            seen: set[date] = set()
            for row in rows:
                exp = str(row.get("expiry") or "")[:10]
                if len(exp) == 10:
                    try:
                        seen.add(date.fromisoformat(exp))
                    except ValueError:
                        continue
            return sorted(seen)

        if p == "custom_rest":
            base = cfg["base_url"]
            headers = self._custom_headers(cfg)
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(f"{base}/expiries?symbol={quote(clean)}", headers=headers)
            r.raise_for_status()
            raw_list = (r.json() or {}).get("expiries") or []
            out: list[date] = []
            for item in raw_list:
                try:
                    out.append(date.fromisoformat(str(item)[:10]))
                except ValueError:
                    continue
            return sorted(out)

        raise RuntimeError("No alternative Market Data Provider configured.")

    async def fetch_option_chain(
        self, underlying: str, expiry_date: Optional[date] = None
    ) -> dict[str, Any]:
        cfg = self.current_config()
        p = cfg.get("provider")
        clean = underlying.strip().upper()
        if expiry_date is None:
            expiries = await self.fetch_expiry_list(clean)
            today = datetime.now(IST).date()
            upcoming = [e for e in expiries if e >= today]
            expiry_date = upcoming[0] if upcoming else (expiries[0] if expiries else today)

        if p == "upstox":
            tok = cfg["access_token"]
            key = UPSTOX_INDEX_KEYS.get(clean)
            if not key:
                raise KeyError(f"Unsupported Upstox underlying: {underlying}")
            url = (
                f"https://api.upstox.com/v2/option/chain?instrument_key={quote(key, safe='')}"
                f"&expiry_date={expiry_date.isoformat()}"
            )
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(
                    url,
                    headers={"Accept": "application/json", "Authorization": f"Bearer {tok}"},
                )
            r.raise_for_status()
            payload = r.json() or {}
            rows = payload.get("data") or []
            spot = float(rows[0].get("underlying_spot_price") or 0.0) if rows else 0.0
            contracts: list[OptionContractQuote] = []
            for row in rows:
                strike = float(row.get("strike_price") or 0.0)
                if strike <= 0:
                    continue
                for leg_key, opt_type in (("call_options", OptionType.CE), ("put_options", OptionType.PE)):
                    leg = row.get(leg_key) or {}
                    md = leg.get("market_data") or {}
                    gk = leg.get("option_greeks") or {}
                    contracts.append(
                        OptionContractQuote(
                            security_id=None,
                            strike_price=strike,
                            expiry_date=expiry_date,
                            option_type=opt_type,
                            ltp=float(md.get("ltp") or 0.0),
                            bid=float(md["bid_price"]) if md.get("bid_price") is not None else None,
                            ask=float(md["ask_price"]) if md.get("ask_price") is not None else None,
                            bid_qty=int(md["bid_qty"]) if md.get("bid_qty") is not None else None,
                            ask_qty=int(md["ask_qty"]) if md.get("ask_qty") is not None else None,
                            volume=int(md.get("volume") or 0),
                            oi=int(md.get("oi") or 0),
                            prev_oi=int(md.get("prev_oi") or 0),
                            prev_close=float(md["close_price"]) if md.get("close_price") is not None else None,
                            provider_iv=float(gk["iv"]) if gk.get("iv") is not None else None,
                            provider_delta=float(gk["delta"]) if gk.get("delta") is not None else None,
                            provider_gamma=float(gk["gamma"]) if gk.get("gamma") is not None else None,
                            provider_theta=float(gk["theta"]) if gk.get("theta") is not None else None,
                            provider_vega=float(gk["vega"]) if gk.get("vega") is not None else None,
                            provider_rho=float(gk["rho"]) if gk.get("rho") is not None else None,
                            exchange_timestamp=datetime.now(IST),
                        )
                    )
            self.last_fetch_at = datetime.now(IST)
            self.last_error = None
            return {
                "spot_price": spot,
                "expiry_date": expiry_date,
                "contracts": contracts,
                "timestamp": self.last_fetch_at,
                "provider_label": "Upstox v2",
            }

        if p == "custom_rest":
            base = cfg["base_url"]
            headers = self._custom_headers(cfg)
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(
                    f"{base}/option-chain?symbol={quote(clean)}&expiry={expiry_date.isoformat()}",
                    headers=headers,
                )
            r.raise_for_status()
            payload = r.json() or {}
            spot = float(payload.get("spot") or 0.0)
            contracts = []
            for row in payload.get("rows") or []:
                strike = float(row.get("strike") or 0.0)
                if strike <= 0:
                    continue
                for leg_key, opt_type in (("ce", OptionType.CE), ("pe", OptionType.PE)):
                    leg = row.get(leg_key) or {}
                    contracts.append(
                        OptionContractQuote(
                            security_id=None,
                            strike_price=strike,
                            expiry_date=expiry_date,
                            option_type=opt_type,
                            ltp=float(leg.get("ltp") or 0.0),
                            bid=float(leg["bid"]) if leg.get("bid") is not None else None,
                            ask=float(leg["ask"]) if leg.get("ask") is not None else None,
                            volume=int(leg.get("volume") or 0),
                            oi=int(leg.get("oi") or 0),
                            prev_oi=int(leg.get("prevOi") or leg.get("oi") or 0),
                            exchange_timestamp=datetime.now(IST),
                        )
                    )
            self.last_fetch_at = datetime.now(IST)
            self.last_error = None
            return {
                "spot_price": spot,
                "expiry_date": expiry_date,
                "contracts": contracts,
                "timestamp": self.last_fetch_at,
                "provider_label": str(cfg.get("provider_label") or "Authorized Market Feed"),
            }

        raise RuntimeError("No alternative Market Data Provider configured.")

    async def fetch_historical_candles(
        self, symbol: str, interval: str = "5", days_back: int = 5
    ) -> list[dict[str, Any]]:
        cfg = self.current_config()
        p = cfg.get("provider")
        clean = symbol.strip().upper()
        if p == "upstox":
            tok = cfg["access_token"]
            key = UPSTOX_INDEX_KEYS.get(clean)
            if not key:
                return []
            is_daily = interval.upper() == "D"
            unit = "day" if is_daily else "1minute"
            to_d = datetime.now(IST).date()
            from_d = to_d - timedelta(days=days_back)
            url = (
                f"https://api.upstox.com/v2/historical-candle/{quote(key, safe='')}/{unit}/{to_d.isoformat()}/{from_d.isoformat()}"
                if is_daily
                else f"https://api.upstox.com/v2/historical-candle/intraday/{quote(key, safe='')}/1minute"
            )
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(
                    url,
                    headers={"Accept": "application/json", "Authorization": f"Bearer {tok}"},
                )
            r.raise_for_status()
            raw = ((r.json() or {}).get("data") or {}).get("candles") or []
            out: list[dict[str, Any]] = []
            for c in raw:
                if not isinstance(c, list) or len(c) < 5:
                    continue
                ts = datetime.fromisoformat(str(c[0]).replace("Z", "+00:00")).astimezone(IST)
                out.append(
                    {
                        "ts": ts,
                        "open": float(c[1]),
                        "high": float(c[2]),
                        "low": float(c[3]),
                        "close": float(c[4]),
                        "volume": int(c[5] if len(c) > 5 else 0),
                    }
                )
            out.sort(key=lambda x: x["ts"])
            return out

        if p == "custom_rest":
            base = cfg["base_url"]
            headers = self._custom_headers(cfg)
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.get(
                    f"{base}/candles?symbol={quote(clean)}&interval={quote(interval)}&range={days_back}d",
                    headers=headers,
                )
            r.raise_for_status()
            raw = (r.json() or {}).get("bars") or []
            out = []
            for b in raw:
                t_val = float(b.get("time") or b.get("t") or 0)
                if t_val <= 0:
                    continue
                epoch_s = int(t_val / 1000) if t_val > 1e12 else int(t_val)
                close = float(b.get("close") or b.get("price") or 0)
                if close <= 0:
                    continue
                out.append(
                    {
                        "ts": datetime.fromtimestamp(epoch_s, tz=timezone.utc).astimezone(IST),
                        "open": float(b.get("open") or close),
                        "high": float(b.get("high") or close),
                        "low": float(b.get("low") or close),
                        "close": close,
                        "volume": int(b.get("volume") or 0),
                    }
                )
            out.sort(key=lambda x: x["ts"])
            return out

        return []

    @staticmethod
    def _custom_headers(cfg: dict[str, Any]) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        secret = str(cfg.get("access_token") or cfg.get("api_key") or "").strip()
        if secret:
            headers["Authorization"] = f"Bearer {secret}"
            headers["x-api-key"] = secret
        return headers
