from __future__ import annotations

import base64
import hashlib
import json
import logging
import os
import threading
import time
from datetime import datetime, time as dt_time, timedelta
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from .allowlist import (
    AllowlistedGrowwClient,
    GrowwRateLimiter,
    ProhibitedGrowwEndpointError,
    assert_allowed_groww_url,
)

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

GROWW_TOKEN_ENDPOINT = "https://api.groww.in/v1/token/api/access"
GROWW_PROBE_EXPIRY_ENDPOINT = "https://api.groww.in/v1/historical/expiries"


def mask_secret(value: str) -> Optional[str]:
    v = (value or "").strip()
    if not v:
        return None
    if len(v) <= 8:
        return f"{v[:2]}***{v[-2:]}" if len(v) > 4 else "****"
    return f"{v[:6]}...{v[-4:]}"


def next_groww_daily_expiry_ist(ref: Optional[datetime] = None) -> datetime:
    """
    Groww Trade API daily access tokens expire every morning at ~06:00 AM IST.
    Returns the upcoming 06:00 AM IST boundary in Asia/Kolkata.
    """
    now = (ref or datetime.now(IST)).astimezone(IST)
    target_date = now.date() if now.time() < dt_time(6, 0) else (now + timedelta(days=1)).date()
    return datetime.combine(target_date, dt_time(6, 0), tzinfo=IST)


def extract_jwt_expiry(token: str) -> Optional[datetime]:
    """Extracts JWT `exp` claim if the token is JWT-formatted; returns None cleanly otherwise."""
    parts = (token or "").strip().split(".")
    if len(parts) != 3:
        return None
    try:
        padded = parts[1] + "=" * ((4 - len(parts[1]) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        exp = payload.get("exp")
        if isinstance(exp, (int, float)) and exp > 0:
            return datetime.fromtimestamp(float(exp), tz=IST)
    except Exception:
        return None
    return None


class GrowwAuthManager:
    """
    Manages Groww API authentication exclusively on the backend:
      - Supports API Key + API Secret (daily Cloud approval flow)
      - Supports API Key + TOTP Secret (`pyotp`) daily access-token generation
      - Supports pre-generated daily Access Token validation (without personal profile endpoints)
      - Enforces strict market-data-only probing and never logs/exposes raw secrets
    """

    def __init__(
        self,
        api_key: str = "",
        api_secret: str = "",
        totp_secret: str = "",
        access_token: str = "",
    ) -> None:
        self._lock = threading.RLock()
        self._api_key = (api_key or os.getenv("GROWW_API_KEY", "")).strip()
        self._api_secret = (api_secret or os.getenv("GROWW_API_SECRET", "")).strip()
        self._totp_secret = (totp_secret or os.getenv("GROWW_TOTP_SECRET", "")).strip()
        self._access_token = (access_token or os.getenv("GROWW_ACCESS_TOKEN", "")).strip()

        self._rate_limiter = GrowwRateLimiter()
        self._sdk_client: Optional[AllowlistedGrowwClient] = None
        self._raw_sdk: Any = None

        self._auth_status: str = "DISCONNECTED"
        self._subscription_status: str = "UNKNOWN"
        self._auth_mode: str = self._infer_auth_mode()
        self._token_expires_at: Optional[datetime] = None
        self._last_connected_at: Optional[datetime] = None
        self._last_market_data_at: Optional[datetime] = None
        self._last_error: Optional[str] = None
        self._daily_approval_required: bool = False

        if self._access_token:
            self._token_expires_at = extract_jwt_expiry(self._access_token) or next_groww_daily_expiry_ist()
            self._auth_status = "TOKEN_LOADED_UNVERIFIED"
        elif self._api_key and (self._totp_secret or self._api_secret):
            self._auth_status = "CONFIGURED_PENDING_TOKEN"

    def _infer_auth_mode(self) -> str:
        if self._api_key and self._totp_secret:
            return "API_KEY_TOTP"
        if self._api_key and self._api_secret:
            return "API_KEY_SECRET_DAILY_APPROVAL"
        if self._access_token:
            return "DAILY_ACCESS_TOKEN"
        return "UNCONFIGURED"

    def update_credentials(
        self,
        *,
        api_key: Optional[str] = None,
        api_secret: Optional[str] = None,
        totp_secret: Optional[str] = None,
        access_token: Optional[str] = None,
    ) -> None:
        with self._lock:
            if api_key is not None:
                self._api_key = api_key.strip()
            if api_secret is not None:
                self._api_secret = api_secret.strip()
            if totp_secret is not None:
                self._totp_secret = totp_secret.strip()
            if access_token is not None:
                self._access_token = access_token.strip()
                self._token_expires_at = (
                    extract_jwt_expiry(self._access_token) or next_groww_daily_expiry_ist()
                    if self._access_token
                    else None
                )
            self._sdk_client = None
            self._raw_sdk = None
            self._auth_mode = self._infer_auth_mode()
            self._last_error = None
            self._daily_approval_required = False
            if self._access_token:
                self._auth_status = "TOKEN_LOADED_UNVERIFIED"
            elif self._api_key and (self._totp_secret or self._api_secret):
                self._auth_status = "CONFIGURED_PENDING_TOKEN"
            else:
                self._auth_status = "DISCONNECTED"
                self._subscription_status = "UNKNOWN"

    def clear_credentials(self) -> None:
        with self._lock:
            self._api_key = ""
            self._api_secret = ""
            self._totp_secret = ""
            self._access_token = ""
            self._sdk_client = None
            self._raw_sdk = None
            self._auth_mode = "UNCONFIGURED"
            self._auth_status = "DISCONNECTED"
            self._subscription_status = "UNKNOWN"
            self._token_expires_at = None
            self._last_error = None
            self._daily_approval_required = False

    def is_configured(self) -> bool:
        with self._lock:
            return bool(self._access_token or (self._api_key and (self._api_secret or self._totp_secret)))

    def is_token_expired(self, now: Optional[datetime] = None) -> bool:
        with self._lock:
            if not self._access_token:
                return True
            if self._token_expires_at is None:
                return False
            ref = (now or datetime.now(IST)).astimezone(IST)
            return ref >= self._token_expires_at

    def get_access_token_value(self) -> str:
        """Internal backend-only accessor. Never expose return value in API responses or logs."""
        with self._lock:
            return self._access_token

    def mark_market_data_success(self, dt: Optional[datetime] = None) -> None:
        with self._lock:
            now = (dt or datetime.now(IST)).astimezone(IST)
            self._last_market_data_at = now
            self._subscription_status = "ACTIVE"
            if self._auth_status != "CONNECTED":
                self._auth_status = "CONNECTED"

    def mark_auth_failure(self, reason: str, status_code: Optional[int] = None) -> None:
        with self._lock:
            msg = self._sanitize_error(reason)
            self._last_error = msg
            if status_code == 401 or "expired" in msg.lower() or "token" in msg.lower():
                self._auth_status = "EXPIRED"
            elif status_code == 403 or "subscription" in msg.lower() or "plan" in msg.lower():
                self._subscription_status = "SUBSCRIPTION_REQUIRED"
                self._auth_status = "SUBSCRIPTION_REQUIRED"
            elif "approval" in msg.lower():
                self._daily_approval_required = True
                self._auth_status = "APPROVAL_REQUIRED"
            else:
                self._auth_status = "AUTH_ERROR"

    def _sanitize_error(self, message: str) -> str:
        out = str(message or "Unknown authentication error")[:320]
        for secret in (self._api_key, self._api_secret, self._totp_secret, self._access_token):
            if secret and len(secret) > 6:
                out = out.replace(secret, "[REDACTED]")
        return out

    async def generate_daily_token(self) -> tuple[bool, str]:
        """
        Generates a Groww daily access token via POST https://api.groww.in/v1/token/api/access
        using either TOTP (`pyotp`) or API Key + Secret checksum (`approval` key_type).
        NOTE: Approval-key flow requires daily portal approval on Groww Cloud before token issuance.
        """
        with self._lock:
            api_key = self._api_key
            api_secret = self._api_secret
            totp_secret = self._totp_secret

        if not api_key:
            self.mark_auth_failure("GROWW_API_KEY is missing on the backend.")
            return False, "GROWW_API_KEY is not configured."

        assert_allowed_groww_url(GROWW_TOKEN_ENDPOINT)
        if totp_secret:
            try:
                import pyotp

                otp = pyotp.TOTP(totp_secret).now()
                payload: dict[str, Any] = {"key_type": "totp", "totp": otp}
            except Exception as exc:
                msg = f"Failed to compute TOTP code: {exc}"
                self.mark_auth_failure(msg)
                return False, msg
        elif api_secret:
            ts = int(time.time())
            checksum = hashlib.sha256(f"{api_secret}{ts}".encode("utf-8")).hexdigest()
            payload = {"key_type": "approval", "checksum": checksum, "timestamp": ts}
        else:
            msg = "Provide GROWW_TOTP_SECRET, GROWW_API_SECRET, or a daily GROWW_ACCESS_TOKEN."
            self.mark_auth_failure(msg)
            return False, msg

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "x-api-version": "1.0",
            "x-client-id": "growwapi",
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                resp = await client.post(GROWW_TOKEN_ENDPOINT, headers=headers, json=payload)
            body = resp.json() if resp.content else {}
            if resp.status_code == 200 and body.get("token"):
                token = str(body["token"]).strip()
                with self._lock:
                    self._access_token = token
                    self._sdk_client = None
                    self._raw_sdk = None
                    self._token_expires_at = extract_jwt_expiry(token) or next_groww_daily_expiry_ist()
                    self._last_connected_at = datetime.now(IST)
                    self._auth_status = "CONNECTED"
                    self._daily_approval_required = False
                    self._last_error = None
                return True, "Groww daily access token issued cleanly."

            err_obj = body.get("error") or {}
            raw_msg = (
                err_obj.get("displayMessage")
                or err_obj.get("message")
                or f"Groww token endpoint returned HTTP {resp.status_code}"
            )
            if resp.status_code in (401, 403) and api_secret and not totp_secret:
                raw_msg = (
                    f"{raw_msg} (Daily portal approval on Groww Cloud may be required before generating token.)"
                )
            self.mark_auth_failure(raw_msg, status_code=resp.status_code)
            return False, self._sanitize_error(raw_msg)
        except ProhibitedGrowwEndpointError:
            raise
        except Exception as exc:
            msg = self._sanitize_error(f"Groww token generation network error: {exc}")
            self.mark_auth_failure(msg)
            return False, msg

    async def validate_token_and_subscription(self, force_refresh: bool = False) -> tuple[bool, str]:
        """
        Validates token & market-data subscription ONLY using permitted market-data endpoints
        (`/v1/historical/expiries`), NEVER personal account/profile endpoints.
        """
        if (force_refresh or not self._access_token or self.is_token_expired()) and self._api_key and (
            self._totp_secret or self._api_secret
        ):
            ok, msg = await self.generate_daily_token()
            if not ok:
                return False, msg

        token = self.get_access_token_value()
        if not token:
            return False, "No active Groww access token configured."

        assert_allowed_groww_url(GROWW_PROBE_EXPIRY_ENDPOINT)
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "x-api-version": "1.0",
            "x-client-id": "growwapi",
        }
        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(
                    GROWW_PROBE_EXPIRY_ENDPOINT,
                    params={"exchange": "NSE", "underlying_symbol": "NIFTY"},
                    headers=headers,
                )
            body = resp.json() if resp.content else {}
            if resp.status_code == 200 and body.get("status") != "FAILURE":
                with self._lock:
                    now = datetime.now(IST)
                    self._last_connected_at = now
                    self._last_market_data_at = now
                    self._auth_status = "CONNECTED"
                    self._subscription_status = "ACTIVE"
                    self._daily_approval_required = False
                    self._last_error = None
                    if self._token_expires_at is None:
                        self._token_expires_at = extract_jwt_expiry(token) or next_groww_daily_expiry_ist(now)
                return True, "Groww Market Data API verified active (market-data allowlist probe)."

            err_obj = body.get("error") or {}
            msg = err_obj.get("displayMessage") or err_obj.get("message") or f"HTTP {resp.status_code}"
            self.mark_auth_failure(msg, status_code=resp.status_code)
            return False, self._sanitize_error(msg)
        except Exception as exc:
            msg = self._sanitize_error(f"Groww verification request failed: {exc}")
            self.mark_auth_failure(msg)
            return False, msg

    def get_allowlisted_client(self) -> Optional[AllowlistedGrowwClient]:
        with self._lock:
            if not self._access_token:
                return None
            if self._sdk_client is not None:
                return self._sdk_client
            from growwapi import GrowwAPI

            raw = GrowwAPI(self._access_token)
            self._raw_sdk = raw
            self._sdk_client = AllowlistedGrowwClient(raw, self._rate_limiter)
            return self._sdk_client

    def get_raw_sdk_for_feed_only(self) -> Any:
        """Used exclusively to initialize `GrowwFeed` wrapped by `AllowlistedGrowwFeedClient`."""
        client = self.get_allowlisted_client()
        if client is None:
            return None
        return self._raw_sdk

    def get_status(self) -> dict[str, Any]:
        """Returns safe non-secret authentication and market-data subscription telemetry."""
        with self._lock:
            now = datetime.now(IST)
            exp_iso = self._token_expires_at.isoformat() if self._token_expires_at else None
            mins_rem = (
                max(0, int((self._token_expires_at - now).total_seconds() // 60))
                if self._token_expires_at and self._access_token
                else 0
            )
            expired = self.is_token_expired(now) if self._access_token else False
            status = "EXPIRED" if (self._access_token and expired) else self._auth_status
            return {
                "provider": "groww",
                "configured": self.is_configured(),
                "auth_mode": self._auth_mode,
                "auth_status": status,
                "market_data_subscription_status": self._subscription_status,
                "daily_approval_required": self._daily_approval_required,
                "token_present": bool(self._access_token),
                "masked_api_key": mask_secret(self._api_key),
                "masked_token": mask_secret(self._access_token),
                "last_successful_connection": (
                    self._last_connected_at.isoformat() if self._last_connected_at else None
                ),
                "last_successful_market_data_timestamp": (
                    self._last_market_data_at.isoformat() if self._last_market_data_at else None
                ),
                "token_expiry": exp_iso,
                "minutes_remaining": mins_rem,
                "expiring_soon": bool(self._access_token and not expired and mins_rem <= 30),
                "last_error": self._last_error,
                "personal_data_access": "BLOCKED_BY_ALLOWLIST",
            }
