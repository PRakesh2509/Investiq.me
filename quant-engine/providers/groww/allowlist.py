from __future__ import annotations

import logging
import time
from collections import deque
from threading import Lock
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)


class ProhibitedGrowwEndpointError(PermissionError):
    """Raised when any call attempts a non-market-data or personal Groww account endpoint."""


# Strictly permitted Groww REST URL path prefixes (market data & auth token generation only).
ALLOWED_GROWW_REST_PATHS: tuple[str, ...] = (
    "/v1/token/api/access",
    "/v1/api/apex/v1/socket/token/create",
    "/v1/live-data/quote",
    "/v1/live-data/ltp",
    "/v1/live-data/ohlc",
    "/v1/live-data/greeks/",
    "/v1/option-chain/",
    "/v1/historical/candles",
    "/v1/historical/expiries",
    "/v1/historical/contracts",
    "/instruments/instrument.csv",
)

# Deprecated endpoints explicitly forbidden per architecture rules.
DEPRECATED_GROWW_PATHS: tuple[str, ...] = (
    "/v1/historical/candle/range",
)

# Strictly prohibited personal account, portfolio, margin, fund, profile, and trading substrings.
PROHIBITED_GROWW_PATH_KEYWORDS: tuple[str, ...] = (
    "/user",
    "profile",
    "holding",
    "position",
    "margin",
    "fund",
    "balance",
    "order",
    "trade",
    "portfolio",
    "bank",
    "payment",
    "ledger",
    "smart-order",
)

ALLOWED_SDK_METHODS: frozenset[str] = frozenset(
    {
        "get_quote",
        "get_ltp",
        "get_ohlc",
        "get_option_chain",
        "get_greeks",
        "get_expiries",
        "get_contracts",
        "get_historical_candles",
        "get_all_instruments",
        "get_instrument_by_exchange_and_trading_symbol",
        "get_instrument_by_exchange_token",
        "get_instrument_by_groww_symbol",
        "generate_socket_token",
    }
)

PROHIBITED_SDK_METHODS: frozenset[str] = frozenset(
    {
        "get_holdings_for_user",
        "get_positions_for_user",
        "get_position_for_trading_symbol",
        "get_user_profile",
        "get_available_margin_details",
        "get_order_margin_details",
        "get_order_detail",
        "get_order_list",
        "get_order_status",
        "get_order_status_by_reference",
        "get_trade_list_for_order",
        "get_smart_order",
        "get_smart_order_list",
        "place_order",
        "modify_order",
        "cancel_order",
        "create_smart_order",
        "modify_smart_order",
        "cancel_smart_order",
        "get_historical_candle_data",
    }
)

ALLOWED_FEED_METHODS: frozenset[str] = frozenset(
    {
        "subscribe_index_value",
        "unsubscribe_index_value",
        "subscribe_ltp",
        "unsubscribe_ltp",
        "subscribe_market_depth",
        "unsubscribe_market_depth",
        "get_index_value",
        "get_ltp",
        "get_market_depth",
        "get_all_feed",
        "consume",
    }
)

PROHIBITED_FEED_METHODS: frozenset[str] = frozenset(
    {
        "subscribe_equity_order_updates",
        "unsubscribe_equity_order_updates",
        "subscribe_fno_order_updates",
        "unsubscribe_fno_order_updates",
        "subscribe_fno_position_updates",
        "unsubscribe_fno_position_updates",
        "get_equity_order_update",
        "get_fno_order_update",
        "get_fno_position_update",
    }
)

ALLOWED_GROWW_HOSTS: frozenset[str] = frozenset(
    {"api.groww.in", "growwapi-assets.groww.in"}
)


def assert_allowed_groww_url(url_or_path: str) -> str:
    """
    Validates that a Groww REST target URL/path belongs strictly to the market-data
    allowlist and contains zero personal account / order / portfolio keywords.
    """
    raw = (url_or_path or "").strip()
    if not raw:
        raise ProhibitedGrowwEndpointError("Empty Groww URL/path rejected by allowlist.")

    parsed = urlparse(raw)
    if parsed.scheme or parsed.netloc:
        host = (parsed.hostname or "").lower()
        if host not in ALLOWED_GROWW_HOSTS:
            raise ProhibitedGrowwEndpointError(
                f"Disallowed Groww host '{host}' rejected by market-data allowlist."
            )
        path = parsed.path or "/"
    else:
        path = raw.split("?", 1)[0]

    norm_path = path if path.startswith("/") else f"/{path}"
    low = norm_path.lower()

    for dep in DEPRECATED_GROWW_PATHS:
        if low.startswith(dep):
            raise ProhibitedGrowwEndpointError(
                f"Deprecated Groww endpoint '{norm_path}' is disallowed; use V2 supported endpoint."
            )

    for forbidden in PROHIBITED_GROWW_PATH_KEYWORDS:
        if forbidden in low:
            raise ProhibitedGrowwEndpointError(
                f"Personal/trading endpoint '{norm_path}' blocked by market-data allowlist."
            )

    if any(low.startswith(prefix) for prefix in ALLOWED_GROWW_REST_PATHS):
        return raw

    raise ProhibitedGrowwEndpointError(
        f"Endpoint '{norm_path}' is not in the permitted Groww market-data allowlist."
    )


def assert_allowed_sdk_method(method_name: str, is_feed: bool = False) -> None:
    """Enforces market-data-only SDK method execution on both GrowwAPI and GrowwFeed."""
    if is_feed:
        if method_name in PROHIBITED_FEED_METHODS or method_name not in ALLOWED_FEED_METHODS:
            raise ProhibitedGrowwEndpointError(
                f"GrowwFeed method '{method_name}' blocked by personal-data exclusion allowlist."
            )
        return

    if method_name in PROHIBITED_SDK_METHODS or method_name not in ALLOWED_SDK_METHODS:
        raise ProhibitedGrowwEndpointError(
            f"GrowwAPI method '{method_name}' blocked by personal-data exclusion allowlist."
        )


class GrowwRateLimiter:
    """
    Sliding-window rate limiter enforcing Groww documented Live Data limits
    (default 10 req/s, 300 req/min) so backend polling never saturates quota.
    """

    def __init__(self, max_per_second: int = 8, max_per_minute: int = 240) -> None:
        self._max_sec = max(1, max_per_second)
        self._max_min = max(1, max_per_minute)
        self._sec_window: deque[float] = deque()
        self._min_window: deque[float] = deque()
        self._lock = Lock()

    def acquire(self) -> None:
        while True:
            wait_sec = 0.0
            with self._lock:
                now = time.monotonic()
                while self._sec_window and now - self._sec_window[0] >= 1.0:
                    self._sec_window.popleft()
                while self._min_window and now - self._min_window[0] >= 60.0:
                    self._min_window.popleft()

                if len(self._sec_window) >= self._max_sec:
                    wait_sec = max(wait_sec, 1.0 - (now - self._sec_window[0]) + 0.01)
                if len(self._min_window) >= self._max_min:
                    wait_sec = max(wait_sec, 60.0 - (now - self._min_window[0]) + 0.05)

                if wait_sec <= 0.0:
                    self._sec_window.append(now)
                    self._min_window.append(now)
                    return
            time.sleep(min(wait_sec, 2.0))


class AllowlistedGrowwClient:
    """
    Proxy wrapper around `growwapi.GrowwAPI` that blocks any personal, portfolio,
    order, fund, margin, profile, or deprecated SDK method before invocation.
    """

    def __init__(self, sdk_client: Any, rate_limiter: GrowwRateLimiter | None = None) -> None:
        self._client = sdk_client
        self._limiter = rate_limiter or GrowwRateLimiter()

    def __getattr__(self, item: str) -> Any:
        # Expose Exchange/Segment/Interval constants transparently
        if item.isupper():
            return getattr(self._client, item)

        assert_allowed_sdk_method(item, is_feed=False)
        target = getattr(self._client, item)

        def _guarded_call(*args: Any, **kwargs: Any) -> Any:
            self._limiter.acquire()
            return target(*args, **kwargs)

        return _guarded_call


class AllowlistedGrowwFeedClient:
    """
    Proxy wrapper around `growwapi.GrowwFeed` permitting only index, LTP, and market depth feeds.
    """

    def __init__(self, feed_client: Any) -> None:
        self._feed = feed_client

    def __getattr__(self, item: str) -> Any:
        assert_allowed_sdk_method(item, is_feed=True)
        return getattr(self._feed, item)
