from __future__ import annotations

import asyncio
import time
from collections import deque
from threading import Lock
from typing import Any, Optional
from urllib.parse import urlparse

import httpx


class ProhibitedUpstoxEndpointError(PermissionError):
    """Raised when any call attempts a non-market-data or personal Upstox account endpoint."""


ALLOWED_UPSTOX_HOSTS: frozenset[str] = frozenset(
    {
        "api.upstox.com",
        "api-hft.upstox.com",
        "assets.upstox.com",
    }
)

# Strictly permitted Upstox REST path prefixes (market data, instruments & OAuth token endpoints only).
ALLOWED_UPSTOX_REST_PATHS: tuple[str, ...] = (
    "/v2/login/authorization/dialog",
    "/v2/login/authorization/token",
    "/v3/login/auth/token/request/",
    "/v2/market-quote/quotes",
    "/v2/market-quote/ltp",
    "/v2/market-quote/ohlc",
    "/v3/market-quote/ohlc",
    "/v3/market-quote/ltp",
    "/v2/option/contract",
    "/v2/option/chain",
    "/v2/search/instruments",
    "/v2/expired-instruments/",
    "/v2/market/holidays",
    "/v2/market/timings/",
    "/v2/market/status/",
    "/v2/historical-candle/",
    "/v3/historical-candle/",
    "/v3/feed/market-data-feed/authorize",
    "/v2/feed/market-data-feed/authorize",
    "/market-quote/instruments/",
)

# Strictly prohibited personal account, portfolio, margin, fund, profile, and trading substrings.
PROHIBITED_UPSTOX_PATH_KEYWORDS: tuple[str, ...] = (
    "/user",
    "profile",
    "holding",
    "position",
    "margin",
    "fund",
    "balance",
    "/order",
    "trade",
    "portfolio",
    "bank",
    "payment",
    "ledger",
    "charges",
    "brokerage",
    "/gtt",
    "pledge",
    "/mtf",
)

ALLOWED_WS_MODES: frozenset[str] = frozenset({"ltpc", "full", "option_greeks", "full_d30"})
PROHIBITED_WS_TOPICS: tuple[str, ...] = ("order", "position", "holding", "portfolio", "gtt", "margin")


def assert_allowed_upstox_url(url_or_path: str) -> str:
    """
    Validates every outbound Upstox HTTP request URL or REST path strictly against the
    market-data allowlist and personal-data exclusion keyword blocklist.
    """
    raw = (url_or_path or "").strip()
    if not raw:
        raise ProhibitedUpstoxEndpointError("Empty Upstox endpoint blocked.")

    lowered = raw.lower()
    if raw.startswith("http://") or raw.startswith("https://"):
        parsed = urlparse(raw)
        host = (parsed.hostname or "").lower()
        if host not in ALLOWED_UPSTOX_HOSTS:
            raise ProhibitedUpstoxEndpointError(f"Blocked non-Upstox host: {host}")
        path = parsed.path or "/"
    else:
        path = raw.split("?", 1)[0]

    path_lower = path.lower()
    for kw in PROHIBITED_UPSTOX_PATH_KEYWORDS:
        if kw in path_lower or kw in lowered.split("?", 1)[0]:
            raise ProhibitedUpstoxEndpointError(
                f"Blocked prohibited Upstox personal/trading endpoint keyword '{kw}' in {path}"
            )

    if not any(path_lower.startswith(prefix) for prefix in ALLOWED_UPSTOX_REST_PATHS):
        raise ProhibitedUpstoxEndpointError(
            f"Upstox endpoint path not on market-data allowlist: {path}"
        )

    return raw


def assert_allowed_ws_mode(mode: str) -> str:
    """Ensures WebSocket market-data subscriptions only request permitted market-data modes."""
    cleaned = (mode or "").strip().lower()
    for bad in PROHIBITED_WS_TOPICS:
        if bad in cleaned:
            raise ProhibitedUpstoxEndpointError(f"Blocked prohibited WebSocket topic/mode: {mode}")
    if cleaned not in ALLOWED_WS_MODES:
        raise ProhibitedUpstoxEndpointError(f"Unsupported Upstox WebSocket mode: {mode}")
    return cleaned


class UpstoxRateLimiter:
    """Sliding-window rate limiter respecting Upstox REST API quotas."""

    def __init__(self, max_per_sec: int = 20, max_per_min: int = 300) -> None:
        self._max_per_sec = max(1, max_per_sec)
        self._max_per_min = max(1, max_per_min)
        self._lock = Lock()
        self._sec_window: deque[float] = deque()
        self._min_window: deque[float] = deque()

    def _compute_delay(self) -> float:
        now = time.monotonic()
        with self._lock:
            while self._sec_window and now - self._sec_window[0] >= 1.0:
                self._sec_window.popleft()
            while self._min_window and now - self._min_window[0] >= 60.0:
                self._min_window.popleft()

            delay = 0.0
            if len(self._sec_window) >= self._max_per_sec:
                delay = max(delay, 1.0 - (now - self._sec_window[0]) + 0.01)
            if len(self._min_window) >= self._max_per_min:
                delay = max(delay, 60.0 - (now - self._min_window[0]) + 0.05)

            if delay == 0.0:
                self._sec_window.append(now)
                self._min_window.append(now)
            return delay

    async def acquire(self) -> None:
        while True:
            delay = self._compute_delay()
            if delay <= 0.0:
                return
            await asyncio.sleep(min(delay, 2.0))


class AllowlistedUpstoxHttpClient:
    """Async HTTP client wrapper guaranteeing every request passes the Upstox allowlist."""

    def __init__(self, rate_limiter: Optional[UpstoxRateLimiter] = None, timeout: float = 15.0) -> None:
        self._limiter = rate_limiter or UpstoxRateLimiter()
        self._timeout = timeout

    async def get_json(
        self,
        url: str,
        *,
        headers: dict[str, str],
        params: Optional[Any] = None,
    ) -> tuple[int, Any]:
        assert_allowed_upstox_url(url)
        await self._limiter.acquire()
        async with httpx.AsyncClient(timeout=self._timeout) as client:
            resp = await client.get(url, headers=headers, params=params)
        body = resp.json() if resp.content else {}
        return resp.status_code, body
