from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from app.models.schemas import OptionContractQuote, OptionType
from .allowlist import ProhibitedGrowwEndpointError
from .groww_auth import GrowwAuthManager
from .groww_instruments import GrowwInstrumentsService
from .groww_validator import GrowwDataValidator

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


def _to_int(val: Any) -> int:
    f = _to_float(val)
    return int(round(f)) if f is not None else 0


class GrowwOptionChainService:
    """
    Retrieves option expiries, FNO contracts, option chains, and provider-calculated
    Greeks from Groww Market Data API without ever overwriting InvestIQ's own Greeks.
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

    async def get_expiries(self, underlying: str, exchange: Optional[str] = None) -> list[str]:
        client = self._auth.get_allowlisted_client()
        if client is None:
            return []

        norm = self._instruments.normalize_underlying(underlying)
        ex = (exchange or self._instruments.get_index_exchange(norm)).upper()
        year = datetime.now(IST).year

        def _call() -> dict[str, Any]:
            return client.get_expiries(exchange=ex, underlying_symbol=norm, year=year)

        try:
            raw = await asyncio.to_thread(_call)
        except ProhibitedGrowwEndpointError:
            raise
        except Exception as exc:
            self._auth.mark_auth_failure(str(exc))
            return []

        ok, err = self._validator.validate_api_envelope(raw, "/v1/historical/expiries")
        if not ok:
            self._auth.mark_auth_failure(err or "Failed to fetch expiries")
            return []

        expiries_raw = raw.get("expiries") if isinstance(raw, dict) else []
        if not isinstance(expiries_raw, list):
            return []

        today_iso = datetime.now(IST).date().isoformat()
        cleaned = sorted(
            {
                str(e).strip()[:10]
                for e in expiries_raw
                if isinstance(e, str) and len(e.strip()) >= 10 and str(e).strip()[:10] >= today_iso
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
        """
        Fetches option chain + Groww-supplied Greeks/IV for `underlying` & `expiry_date`,
        validating spot price, timestamps, prices, and crossed bid/ask markets.
        """
        client = self._auth.get_allowlisted_client()
        if client is None:
            return None

        norm = self._instruments.normalize_underlying(underlying)
        ex = (exchange or self._instruments.get_index_exchange(norm)).upper()

        def _call() -> dict[str, Any]:
            return client.get_option_chain(exchange=ex, underlying=norm, expiry_date=expiry_date)

        raw: Any = None
        for attempt in range(3):
            try:
                raw = await asyncio.to_thread(_call)
                break
            except ProhibitedGrowwEndpointError:
                raise
            except Exception as exc:
                msg = str(exc)
                if "401" in msg or "403" in msg or "auth" in msg.lower():
                    self._auth.mark_auth_failure(msg)
                    return None
                if attempt < 2:
                    await asyncio.sleep(0.45 * (2**attempt))
                else:
                    logger.warning("Groww get_option_chain failed for %s %s: %s", norm, expiry_date, msg)
                    return None

        ok, err = self._validator.validate_api_envelope(raw, "/v1/option-chain")
        if not ok or not isinstance(raw, dict):
            self._auth.mark_auth_failure(err or "Invalid option chain envelope")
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
        """
        Parses Groww `/v1/option-chain/exchange/{exchange}/underlying/{underlying}` response
        cleanly across documented strike-keyed map formats without inventing missing fields.
        """
        spot = _to_float(raw.get("underlying_ltp") or raw.get("spot_price") or raw.get("underlying_value"))
        strikes_obj = raw.get("strikes") if isinstance(raw.get("strikes"), dict) else {}
        if not strikes_obj and isinstance(raw.get("option_chain"), dict):
            strikes_obj = raw["option_chain"]

        if spot is None or spot <= 0 or not strikes_obj:
            return None

        spot_vp = self._validator.validate_tick(
            instrument=underlying,
            exchange=exchange,
            segment="CASH",
            ltp=spot,
            exchange_timestamp=raw.get("timestamp") or datetime.now(IST),
            market_open=market_open,
        )
        if spot_vp.validation_status in ("INVALID", "OUT_OF_ORDER"):
            return None

        exp_dt = date.fromisoformat(expiry_date[:10])
        contracts: list[OptionContractQuote] = []
        now = datetime.now(IST)

        for k_str, row in strikes_obj.items():
            try:
                strike = float(k_str)
            except (TypeError, ValueError):
                continue
            if not isinstance(row, dict) or strike <= 0:
                continue

            for leg_key, opt_type in (("CE", OptionType.CE), ("PE", OptionType.PE)):
                leg = row.get(leg_key) or row.get(leg_key.lower())
                if not isinstance(leg, dict):
                    continue
                ltp = _to_float(leg.get("ltp") or leg.get("last_price"))
                if ltp is None or ltp < 0:
                    continue

                greeks = leg.get("greeks") if isinstance(leg.get("greeks"), dict) else {}
                bid = _to_float(leg.get("bid_price") or leg.get("bid"))
                ask = _to_float(leg.get("ask_price") or leg.get("offer_price") or leg.get("ask"))

                # Validate non-crossed option quotes; reject obviously corrupted legs
                if bid is not None and ask is not None and (bid < 0 or ask < 0 or (bid > 0 and ask > 0 and bid > ask)):
                    continue

                oi = _to_int(leg.get("open_interest") or leg.get("oi"))
                prev_oi = _to_int(leg.get("prev_oi") or leg.get("previous_oi") or oi)
                vol = _to_int(leg.get("volume"))
                prev_close = _to_float(leg.get("close") or leg.get("prev_close"))

                prov_iv = _to_float(greeks.get("iv") or leg.get("iv") or leg.get("implied_volatility"))
                prov_delta = _to_float(greeks.get("delta") or leg.get("delta"))
                prov_gamma = _to_float(greeks.get("gamma") or leg.get("gamma"))
                prov_theta = _to_float(greeks.get("theta") or leg.get("theta"))
                prov_vega = _to_float(greeks.get("vega") or leg.get("vega"))
                prov_rho = _to_float(greeks.get("rho") or leg.get("rho"))

                tsym = str(leg.get("trading_symbol") or f"{underlying}_{strike:g}_{opt_type.value}")

                contracts.append(
                    OptionContractQuote(
                        trading_symbol=tsym,
                        strike_price=strike,
                        expiry_date=exp_dt,
                        option_type=opt_type,
                        ltp=ltp,
                        bid=bid,
                        ask=ask,
                        bid_qty=_to_int(leg.get("bid_qty")) or None,
                        ask_qty=_to_int(leg.get("ask_qty") or leg.get("offer_qty")) or None,
                        volume=vol,
                        oi=oi,
                        prev_oi=prev_oi,
                        prev_close=prev_close,
                        provider_iv=prov_iv,
                        provider_delta=prov_delta,
                        provider_gamma=prov_gamma,
                        provider_theta=prov_theta,
                        provider_vega=prov_vega,
                        provider_rho=prov_rho,
                        exchange_timestamp=now,
                    )
                )

        if not contracts:
            return None

        self._auth.mark_market_data_success(now)
        return {
            "provider": "groww",
            "underlying": underlying,
            "exchange": exchange,
            "expiry_date": exp_dt,
            "spot_price": float(spot),
            "contracts": contracts,
            "timestamp": now,
            "freshness_status": "LIVE" if market_open else "HISTORICAL",
        }

    async def get_contract_greeks(
        self, exchange: str, underlying: str, trading_symbol: str, expiry_date: str
    ) -> Optional[dict[str, Any]]:
        client = self._auth.get_allowlisted_client()
        if client is None:
            return None

        def _call() -> dict[str, Any]:
            return client.get_greeks(
                exchange=exchange.upper(),
                underlying=underlying.upper(),
                trading_symbol=trading_symbol,
                expiry=expiry_date[:10],
            )

        try:
            raw = await asyncio.to_thread(_call)
            ok, _ = self._validator.validate_api_envelope(raw, "/v1/live-data/greeks")
            if ok and isinstance(raw, dict):
                self._auth.mark_market_data_success()
                return raw
        except ProhibitedGrowwEndpointError:
            raise
        except Exception as exc:
            logger.debug("Groww get_greeks failed for %s: %s", trading_symbol, exc)
        return None
