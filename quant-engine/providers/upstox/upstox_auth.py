from __future__ import annotations

import base64
import json
import logging
import os
import threading
from datetime import datetime, time as dt_time, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from .allowlist import (
    AllowlistedUpstoxHttpClient,
    ProhibitedUpstoxEndpointError,
    UpstoxRateLimiter,
    assert_allowed_upstox_url,
)

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

UPSTOX_OAUTH_TOKEN_ENDPOINT = "https://api.upstox.com/v2/login/authorization/token"
UPSTOX_PROBE_LTP_ENDPOINT = "https://api.upstox.com/v2/market-quote/ltp"


def mask_secret(value: str) -> Optional[str]:
    v = (value or "").strip()
    if not v:
        return None
    if len(v) <= 8:
        return f"{v[:2]}***{v[-2:]}" if len(v) > 4 else "****"
    return f"{v[:6]}...{v[-4:]}"


def next_upstox_daily_expiry_ist(ref: Optional[datetime] = None) -> datetime:
    """
    Upstox OAuth daily access tokens expire every morning at 03:30 AM IST.
    Returns the upcoming 03:30 AM IST boundary in Asia/Kolkata.
    """
    now = (ref or datetime.now(IST)).astimezone(IST)
    target_date = now.date() if now.time() < dt_time(3, 30) else (now + timedelta(days=1)).date()
    return datetime.combine(target_date, dt_time(3, 30), tzinfo=IST)


def extract_jwt_claims(token: str) -> tuple[Optional[datetime], bool]:
    """
    Extracts `(exp_datetime_ist, is_long_lived_analytics)` from JWT claims.
    Upstox Extended Read-Only Analytics Tokens remain valid for ~1 year;
    daily OAuth tokens expire every morning at 03:30 AM IST.
    """
    parts = (token or "").strip().split(".")
    if len(parts) != 3:
        return None, False
    try:
        padded = parts[1] + "=" * ((4 - len(parts[1]) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        exp = payload.get("exp")
        iat = payload.get("iat")
        exp_dt = datetime.fromtimestamp(float(exp), tz=IST) if isinstance(exp, (int, float)) and exp > 0 else None
        is_analytics = False
        if isinstance(exp, (int, float)) and isinstance(iat, (int, float)):
            is_analytics = (float(exp) - float(iat)) > 48 * 3600
        elif exp_dt is not None:
            is_analytics = (exp_dt - datetime.now(IST)).total_seconds() > 48 * 3600
        return exp_dt, is_analytics
    except Exception:
        return None, False


class UpstoxAuthManager:
    """
    Manages Upstox Market Data authentication exclusively on the backend:
      - Primary recommended mode: 1-Year Read-Only Analytics Token (`UPSTOX_ANALYTICS_TOKEN`)
      - OAuth / App mode: API Key + API Secret + OAuth Access Token (`UPSTOX_ACCESS_TOKEN`)
      - Verifies Strictly against `/v2/market-quote/ltp` (NEVER calls `/v2/user/profile`)
      - Masks and redacts secrets across all status payloads and error logs
    """

    def __init__(
        self,
        api_key: str = "",
        api_secret: str = "",
        redirect_uri: str = "",
        analytics_token: str = "",
        access_token: str = "",
    ) -> None:
        self._lock = threading.RLock()
        self._api_key = (api_key or os.getenv("UPSTOX_API_KEY", "") or os.getenv("UPSTOX_CLIENT_ID", "")).strip()
        self._api_secret = (
            api_secret or os.getenv("UPSTOX_API_SECRET", "") or os.getenv("UPSTOX_CLIENT_SECRET", "")
        ).strip()
        self._redirect_uri = (redirect_uri or os.getenv("UPSTOX_REDIRECT_URI", "")).strip()
        self._analytics_token = (analytics_token or os.getenv("UPSTOX_ANALYTICS_TOKEN", "")).strip()
        self._access_token = (access_token or os.getenv("UPSTOX_ACCESS_TOKEN", "")).strip()

        self._rate_limiter = UpstoxRateLimiter()
        self._http_client = AllowlistedUpstoxHttpClient(self._rate_limiter)

        self._auth_status: str = "DISCONNECTED"
        self._subscription_status: str = "UNKNOWN"
        self._token_kind: str = "UNSET"
        self._auth_mode: str = "UNCONFIGURED"
        self._token_expires_at: Optional[datetime] = None
        self._last_connected_at: Optional[datetime] = None
        self._last_market_data_at: Optional[datetime] = None
        self._last_error: Optional[str] = None
        self._sync_token_metadata()

    def _active_token(self) -> str:
        return self._analytics_token or self._access_token

    def _sync_token_metadata(self) -> None:
        tok = self._active_token()
        if self._analytics_token:
            exp_dt, _ = extract_jwt_claims(self._analytics_token)
            self._token_kind = "ANALYTICS_TOKEN_1Y"
            self._auth_mode = "ANALYTICS_TOKEN_1Y"
            self._token_expires_at = exp_dt or (datetime.now(IST) + timedelta(days=365))
            if self._auth_status == "DISCONNECTED":
                self._auth_status = "TOKEN_LOADED_UNVERIFIED"
        elif self._access_token:
            exp_dt, is_analytics = extract_jwt_claims(self._access_token)
            self._token_kind = "ANALYTICS_TOKEN_1Y" if is_analytics else "OAUTH_DAILY"
            self._auth_mode = "ANALYTICS_TOKEN_1Y" if is_analytics else "OAUTH_ACCESS_TOKEN"
            self._token_expires_at = exp_dt or next_upstox_daily_expiry_ist()
            if self._auth_status == "DISCONNECTED":
                self._auth_status = "TOKEN_LOADED_UNVERIFIED"
        elif self._api_key and self._api_secret:
            self._token_kind = "UNSET"
            self._auth_mode = "OAUTH_API_KEY_SECRET"
            self._token_expires_at = None
            if self._auth_status == "DISCONNECTED":
                self._auth_status = "OAUTH_REQUIRED"
        else:
            self._token_kind = "UNSET"
            self._auth_mode = "UNCONFIGURED"
            self._token_expires_at = None

    def update_credentials(
        self,
        *,
        api_key: str = "",
        api_secret: str = "",
        redirect_uri: str = "",
        analytics_token: str = "",
        access_token: str = "",
    ) -> None:
        with self._lock:
            if api_key.strip():
                self._api_key = api_key.strip()
            if api_secret.strip():
                self._api_secret = api_secret.strip()
            if redirect_uri.strip():
                self._redirect_uri = redirect_uri.strip()
            if analytics_token.strip():
                self._analytics_token = analytics_token.strip()
            if access_token.strip():
                self._access_token = access_token.strip()
            self._last_error = None
            self._sync_token_metadata()

    def clear_credentials(self) -> None:
        with self._lock:
            self._api_key = ""
            self._api_secret = ""
            self._redirect_uri = ""
            self._analytics_token = ""
            self._access_token = ""
            self._auth_mode = "UNCONFIGURED"
            self._token_kind = "UNSET"
            self._auth_status = "DISCONNECTED"
            self._subscription_status = "UNKNOWN"
            self._token_expires_at = None
            self._last_error = None

    def is_configured(self) -> bool:
        with self._lock:
            return bool(self._active_token() or (self._api_key and self._api_secret))

    def is_token_expired(self, now: Optional[datetime] = None) -> bool:
        with self._lock:
            tok = self._active_token()
            if not tok:
                return True
            if self._token_expires_at is None:
                return False
            ref = (now or datetime.now(IST)).astimezone(IST)
            return ref >= self._token_expires_at

    def get_access_token_value(self) -> str:
        """Internal backend-only accessor. Never expose return value in API responses or logs."""
        with self._lock:
            return self._active_token()

    def get_http_client(self) -> Optional[AllowlistedUpstoxHttpClient]:
        if not self.get_access_token_value():
            return None
        return self._http_client

    def get_headers(self) -> dict[str, str]:
        tok = self.get_access_token_value()
        return {
            "Authorization": f"Bearer {tok}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def mark_market_data_success(self, dt: Optional[datetime] = None) -> None:
        with self._lock:
            now = (dt or datetime.now(IST)).astimezone(IST)
            self._last_market_data_at = now
            self._last_connected_at = self._last_connected_at or now
            self._subscription_status = "ACTIVE"
            self._auth_status = "CONNECTED"
            self._last_error = None

    def mark_auth_failure(self, reason: str, status_code: Optional[int] = None) -> None:
        with self._lock:
            msg = self._sanitize_error(reason)
            self._last_error = msg
            low = msg.lower()
            if status_code == 401 or "expired" in low or "invalid token" in low:
                self._auth_status = "EXPIRED"
            elif status_code == 403 or "forbidden" in low or "subscription" in low:
                self._subscription_status = "PERMISSION_REQUIRED"
                self._auth_status = "PERMISSION_REQUIRED"
            elif "oauth" in low or "approval" in low:
                self._auth_status = "OAUTH_REQUIRED"
            else:
                self._auth_status = "AUTH_ERROR"

    def _sanitize_error(self, message: str) -> str:
        out = str(message or "Unknown authentication error")[:320]
        for secret in (self._api_key, self._api_secret, self._analytics_token, self._access_token):
            if secret and len(secret) > 6:
                out = out.replace(secret, "[REDACTED]")
        return out

    async def exchange_auth_code(self, code: str, redirect_uri: str = "") -> tuple[bool, str]:
        """Exchanges an OAuth authorization code via POST /v2/login/authorization/token."""
        with self._lock:
            api_key = self._api_key
            api_secret = self._api_secret
            redir = (redirect_uri or self._redirect_uri).strip()
        if not (api_key and api_secret and code.strip()):
            return False, "UPSTOX_API_KEY, UPSTOX_API_SECRET, and OAuth code are required."

        assert_allowed_upstox_url(UPSTOX_OAUTH_TOKEN_ENDPOINT)
        await self._rate_limiter.acquire()
        form_data = {
            "code": code.strip(),
            "client_id": api_key,
            "client_secret": api_secret,
            "redirect_uri": redir or "https://www.investiqq.me/api/upstox/callback",
            "grant_type": "authorization_code",
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.post(
                    UPSTOX_OAUTH_TOKEN_ENDPOINT,
                    data=form_data,
                    headers={"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
                )
            body = resp.json() if resp.content else {}
            tok = str(body.get("access_token") or body.get("extended_token") or "").strip()
            if resp.status_code == 200 and tok:
                with self._lock:
                    self._access_token = tok
                    self._auth_status = "CONNECTED"
                    self._last_connected_at = datetime.now(IST)
                    self._last_error = None
                    self._sync_token_metadata()
                return True, "Upstox OAuth token exchanged cleanly."
            errs = body.get("errors") or []
            msg = (errs[0].get("message") if isinstance(errs, list) and errs and isinstance(errs[0], dict) else None) or f"HTTP {resp.status_code}"
            self.mark_auth_failure(msg, status_code=resp.status_code)
            return False, self._sanitize_error(msg)
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            msg = self._sanitize_error(f"Upstox OAuth exchange error: {exc}")
            self.mark_auth_failure(msg)
            return False, msg

    async def validate_token_and_subscription(self, force_refresh: bool = False) -> tuple[bool, str]:
        """
        Verifies the Upstox bearer token STRICTLY against `/v2/market-quote/ltp`
        (NSE_INDEX|Nifty 50), NEVER calling `/v2/user/profile`.
        """
        tok = self.get_access_token_value()
        if not tok:
            if self._api_key and self._api_secret:
                msg = "Upstox API Key & Secret saved; complete OAuth sign-in or supply an Analytics Token."
                with self._lock:
                    self._auth_status = "OAUTH_REQUIRED"
                    self._last_error = msg
                return False, msg
            return False, "No active Upstox Analytics Token or OAuth Access Token configured."

        assert_allowed_upstox_url(UPSTOX_PROBE_LTP_ENDPOINT)
        try:
            status_code, body = await self._http_client.get_json(
                UPSTOX_PROBE_LTP_ENDPOINT,
                headers=self.get_headers(),
                params={"instrument_key": "NSE_INDEX|Nifty 50"},
            )
            if status_code == 200 and str(body.get("status") or "").lower() != "error":
                with self._lock:
                    now = datetime.now(IST)
                    self._last_connected_at = now
                    self._last_market_data_at = now
                    self._auth_status = "CONNECTED"
                    self._subscription_status = "ACTIVE"
                    self._last_error = None
                    self._sync_token_metadata()
                return True, "Upstox Market Data API verified active (market-data allowlist probe)."

            errs = body.get("errors") or []
            msg = (
                errs[0].get("message")
                if isinstance(errs, list) and errs and isinstance(errs[0], dict)
                else body.get("message")
            ) or f"HTTP {status_code}"
            self.mark_auth_failure(str(msg), status_code=status_code)
            return False, self._sanitize_error(str(msg))
        except ProhibitedUpstoxEndpointError:
            raise
        except Exception as exc:
            msg = self._sanitize_error(f"Upstox verification request failed: {exc}")
            self.mark_auth_failure(msg)
            return False, msg

    def get_status(self) -> dict[str, Any]:
        """Returns safe non-secret authentication and market-data telemetry."""
        with self._lock:
            now = datetime.now(IST)
            tok = self._active_token()
            exp_iso = self._token_expires_at.isoformat() if self._token_expires_at else None
            mins_rem = (
                max(0, int((self._token_expires_at - now).total_seconds() // 60))
                if self._token_expires_at and tok
                else 0
            )
            expired = self.is_token_expired(now) if tok else False
            status = "EXPIRED" if (tok and expired) else self._auth_status
            expiring_soon = bool(
                tok and not expired and self._token_kind == "OAUTH_DAILY" and mins_rem <= 30
            )
            return {
                "provider": "upstox",
                "configured": self.is_configured(),
                "auth_mode": self._auth_mode,
                "token_kind": self._token_kind,
                "auth_status": status,
                "market_data_subscription_status": self._subscription_status,
                "token_present": bool(tok),
                "masked_api_key": mask_secret(self._api_key),
                "masked_token": mask_secret(tok),
                "last_successful_connection": (
                    self._last_connected_at.isoformat() if self._last_connected_at else None
                ),
                "last_successful_market_data_timestamp": (
                    self._last_market_data_at.isoformat() if self._last_market_data_at else None
                ),
                "token_expiry": exp_iso,
                "minutes_remaining": mins_rem,
                "expiring_soon": expiring_soon,
                "last_error": self._last_error,
                "personal_data_access": "BLOCKED_BY_ALLOWLIST",
            }
