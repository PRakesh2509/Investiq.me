from __future__ import annotations

import logging
from datetime import date, datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from app.models.schemas import OptionContractQuote, OptionType
from .allowlist import ProhibitedUpstoxEndpointError
from .upstox_auth import UpstoxAuthManager
from .upstox_instruments import UpstoxInstrumentsService
from .upstox_validator import UpstoxDataValidator

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

UPSTOX_OPTION_CONTRACT_URL = "https://api.upstox.com/v2/option/contract"
UPSTOX_OPTION_CHAIN_URL = "https://api.upstox.com/v2/option/chain"


def _to_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        f = float(val)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _to_int(val: Any) -> int:
    f = _to_float(val)
    return int(round(f)) if f is not None else 0


class UpstoxOptionChainService:
    """
    Retrieves option expiries, F&O contracts, and live option chains with Upstox Greeks
    without ever overwriting InvestIQ's own BSM-Dividend calculations.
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

    async def get_expiries(self, underlying: str, exchange: Optional[str] = None) -> list[str]:
        client = self._auth.get_http_client()
        if client is None:
            return []

        norm = self._instruments.normalize_underlying(underlying)
        ex, _, underlying_key = await self._instruments.resolve_instrument_key_async(
            norm, exchange or self._instruments.get_index_exchange(norm)
        )
        try:
            status_code, raw = await client.get_json(
                UPSTOX_OPTION_CONTRACT_URL,
                headers=self._auth.get_headers(),
                params={"instrument_key": underlying_key},
            )
            ok, err = self._validator.validate_api_envelope(raw, "/v2/option/contract")
            if status_code != 200 or not ok:
                self._auth.mark_auth_failure(err or f"HTTP {status_code}", status_code=status_code)
                return []
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            self._auth.mark_auth_failure(str(exc))
            return []

        contracts = raw.get("data") if isinstance(raw, dict) else []
        if not isinstance(contracts, list):
            return []

        today_iso = datetime.now(IST).date().isoformat()
        cleaned = sorted(
            {
                str(c.get("expiry") or "").strip()[:10]
                for c in contracts
                if isinstance(c, dict) and len(str(c.get("expiry") or "").strip()) >= 10
                and str(c.get("expiry") or "").strip()[:10] >= today_iso
            }
        )
        if cleaned:
            self._auth.mark_market_data_success()
        return cleaned

    async def get_option_chain(
        self,
        underlying: str,
        expiry_date: str,
        exchange: Optional[str] = None,
        market_open: bool = True,
    ) -> Optional[dict[str, Any]]:
        client = self._auth.get_http_client()
        if client is None:
            return None

        norm = self._instruments.normalize_underlying(underlying)
        ex, _, underlying_key = await self._instruments.resolve_instrument_key_async(
            norm, exchange or self._instruments.get_index_exchange(norm)
        )
        try:
            status_code, raw = await client.get_json(
                UPSTOX_OPTION_CHAIN_URL,
                headers=self._auth.get_headers(),
                params={"instrument_key": underlying_key, "expiry_date": expiry_date[:10]},
            )
            ok, err = self._validator.validate_api_envelope(raw, "/v2/option/chain")
            if status_code != 200 or not ok:
                self._auth.mark_auth_failure(err or f"HTTP {status_code}", status_code=status_code)
                return None
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            logger.warning("Upstox option chain failed for %s %s: %s", norm, expiry_date, exc)
            return None

        return self.parse_option_chain_payload(
            raw=raw, underlying=norm, expiry_date=expiry_date, exchange=ex, market_open=market_open
        )

    def parse_option_chain_payload(
        self,
        raw: dict[str, Any],
        underlying: str,
        expiry_date: str,
        exchange: str = "NSE",
        market_open: bool = True,
    ) -> Optional[dict[str, Any]]:
        """Parses Upstox `/v2/option/chain` `data` strike array without inventing missing fields."""
        rows = raw.get("data") if isinstance(raw.get("data"), list) else []
        if not rows:
            return None

        spot: Optional[float] = None
        for row in rows:
            if isinstance(row, dict) and row.get("underlying_spot_price") is not None:
                spot = _to_float(row.get("underlying_spot_price"))
                if spot and spot > 0:
                    break
        if spot is None or spot <= 0:
            return None

        now = datetime.now(IST)
        spot_vp = self._validator.validate_tick(
            instrument=underlying,
            exchange=exchange,
            segment="CASH",
            ltp=spot,
            exchange_timestamp=now,
            market_open=market_open,
            now=now,
        )
        if spot_vp.validation_status in ("INVALID", "OUT_OF_ORDER"):
            return None

        exp_dt = date.fromisoformat(expiry_date[:10])
        contracts: list[OptionContractQuote] = []

        for row in rows:
            if not isinstance(row, dict):
                continue
            strike = _to_float(row.get("strike_price"))
            if strike is None or strike <= 0:
                continue

            for leg_key, opt_type in (("call_options", OptionType.CE), ("put_options", OptionType.PE)):
                leg = row.get(leg_key)
                if not isinstance(leg, dict):
                    continue
                md = leg.get("market_data") if isinstance(leg.get("market_data"), dict) else {}
                greeks = leg.get("option_greeks") if isinstance(leg.get("option_greeks"), dict) else {}

                ltp = _to_float(md.get("ltp"))
                if ltp is None or ltp < 0:
                    continue

                bid = _to_float(md.get("bid_price"))
                ask = _to_float(md.get("ask_price"))
                if bid is not None and ask is not None and (bid < 0 or ask < 0 or (bid > 0 and ask > 0 and bid > ask)):
                    continue

                oi = _to_int(md.get("oi"))
                prev_oi = _to_int(md.get("prev_oi") or oi)
                vol = _to_int(md.get("volume"))
                prev_close = _to_float(md.get("close_price"))
                tsym = str(leg.get("instrument_key") or f"{underlying}_{strike:g}_{opt_type.value}")

                contracts.append(
                    OptionContractQuote(
                        trading_symbol=tsym,
                        strike_price=strike,
                        expiry_date=exp_dt,
                        option_type=opt_type,
                        ltp=ltp,
                        bid=bid,
                        ask=ask,
                        bid_qty=_to_int(md.get("bid_qty")) or None,
                        ask_qty=_to_int(md.get("ask_qty")) or None,
                        volume=vol,
                        oi=oi,
                        prev_oi=prev_oi,
                        prev_close=prev_close,
                        provider_iv=_to_float(greeks.get("iv")),
                        provider_delta=_to_float(greeks.get("delta")),
                        provider_gamma=_to_float(greeks.get("gamma")),
                        provider_theta=_to_float(greeks.get("theta")),
                        provider_vega=_to_float(greeks.get("vega")),
                        provider_rho=None,
                        exchange_timestamp=now,
                    )
                )

        if not contracts:
            return None

        self._auth.mark_market_data_success(now)
        return {
            "provider": "upstox",
            "underlying": underlying,
            "exchange": exchange,
            "expiry_date": exp_dt,
            "spot_price": float(spot),
            "contracts": contracts,
            "timestamp": now,
            "freshness_status": "LIVE" if market_open else "HISTORICAL",
        }
