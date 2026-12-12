from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
import time
from typing import Any, Optional
import xml.etree.ElementTree as ET

import httpx


class VerificationStatus(str, Enum):
    VERIFIED_OFFICIAL = "VERIFIED_OFFICIAL"
    VERIFIED_WIRE = "VERIFIED_WIRE"
    SECONDARY_REPORTED = "SECONDARY_REPORTED"
    UNVERIFIED = "UNVERIFIED"
    UNAVAILABLE = "UNAVAILABLE"


@dataclass
class SourceAttribution:
    source: str
    url: str
    publication_ts: str
    retrieval_ts: str
    confidence: float
    verification_status: VerificationStatus
    licensing_note: str
    rate_limit_rpm: int = 30

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["verification_status"] = self.verification_status.value
        return d


@dataclass
class ExternalDataEnvelope:
    """Uniform attributed wrapper returned by every external intelligence adapter."""

    domain: str
    available: bool
    attribution: SourceAttribution
    payload: Any = None
    reason: Optional[str] = None
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "domain": self.domain,
            "available": self.available,
            "attribution": self.attribution.to_dict(),
            "payload": self.payload,
            "reason": self.reason,
            "warnings": self.warnings,
        }


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class AsyncRateLimiter:
    """Simple token/interval limiter respecting provider API quotas."""

    def __init__(self, min_interval_sec: float = 1.0, ttl_sec: float = 180.0) -> None:
        self._min_interval_sec = min_interval_sec
        self._ttl_sec = ttl_sec
        self._last_fetch: dict[str, float] = {}
        self._cache: dict[str, tuple[float, ExternalDataEnvelope]] = {}
        self._lock = asyncio.Lock()

    def get_cached(self, key: str) -> Optional[ExternalDataEnvelope]:
        hit = self._cache.get(key)
        if not hit:
            return None
        expires_at, env = hit
        if time.monotonic() < expires_at:
            return env
        return None

    async def acquire(self, key: str) -> None:
        async with self._lock:
            now = time.monotonic()
            prev = self._last_fetch.get(key, 0.0)
            wait = self._min_interval_sec - (now - prev)
            if wait > 0:
                await asyncio.sleep(min(wait, 2.0))
            self._last_fetch[key] = time.monotonic()

    def put_cached(self, key: str, env: ExternalDataEnvelope) -> ExternalDataEnvelope:
        self._cache[key] = (time.monotonic() + self._ttl_sec, env)
        return env


class CorporateFilingsAdapter:
    """
    Company & Financial Filings Adapter (NSE / BSE / SEBI / MCA disclosure taxonomy).
    Strictly tags announced order books as ORDER_ANNOUNCEMENT_UNRECOGNIZED — never as guaranteed revenue.
    """

    NSE_ANNOUNCE_URL = "https://www.nseindia.com/api/corporate-announcements?index=equities"
    SEBI_RSS_URL = "https://www.sebi.gov.in/sebirss.xml"

    def __init__(self, timeout_sec: float = 6.0) -> None:
        self._timeout = timeout_sec
        self._limiter = AsyncRateLimiter(min_interval_sec=2.0, ttl_sec=300.0)

    @staticmethod
    def classify_filing(subject: str, details: str = "") -> dict[str, Any]:
        text = f"{subject} {details}".lower()
        tags: list[str] = []
        is_order = False
        if any(k in text for k in ("order", "contract", "award", "work order", "loa", "letter of award")):
            tags.append("ORDER_OR_PROJECT_AWARD")
            is_order = True
        if any(k in text for k in ("financial result", "unaudited", "audited", "quarter ended", "ebitda", "pat")):
            tags.append("QUARTERLY_OR_ANNUAL_RESULT")
        if any(k in text for k in ("investor presentation", "earnings call", "transcript", "concall")):
            tags.append("INVESTOR_COMMUNICATION")
        if any(k in text for k in ("capacity expansion", "capex", "commissioning", "plant")):
            tags.append("CAPACITY_EXPANSION")
        if any(k in text for k in ("guidance", "outlook", "order book")):
            tags.append("GUIDANCE_OR_ORDERBOOK")
        if any(k in text for k in ("litigation", "penalty", "sebi", "show cause", "default", "insolvency")):
            tags.append("RISK_OR_REGULATORY")
        return {
            "tags": tags or ["GENERAL_CORPORATE_FILING"],
            "is_order_announcement": is_order,
            "revenue_recognition_status": "ORDER_ANNOUNCEMENT_UNRECOGNIZED" if is_order else "DISCLOSURE_RECORD",
            "warning": (
                "Announced order values reflect backlog disclosure only and are NOT treated as guaranteed future revenue."
                if is_order
                else None
            ),
        }

    async def fetch_recent_filings(self, symbol: Optional[str] = None, limit: int = 12) -> ExternalDataEnvelope:
        cache_key = f"filings:{symbol or 'ALL'}"
        cached = self._limiter.get_cached(cache_key)
        if cached is not None:
            return cached

        await self._limiter.acquire(cache_key)
        now_iso = _utc_now_iso()
        headers = {
            "User-Agent": "InvestIQ-Research-Engine/4.0",
            "Accept": "application/json,application/xml,text/xml",
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout, follow_redirects=True) as client:
                resp = await client.get(self.SEBI_RSS_URL, headers=headers)
                if resp.status_code == 200 and "<item>" in resp.text:
                    root = ET.fromstring(resp.text)
                    items: list[dict[str, Any]] = []
                    for node in root.findall(".//item")[:limit]:
                        title = (node.findtext("title") or "").strip()
                        link = (node.findtext("link") or self.SEBI_RSS_URL).strip()
                        pub = (node.findtext("pubDate") or now_iso).strip()
                        if symbol and symbol.upper() not in title.upper():
                            continue
                        cls_info = self.classify_filing(title)
                        items.append(
                            {
                                "headline": title,
                                "url": link,
                                "publication_ts": pub,
                                "source": "SEBI Official Filings RSS",
                                **cls_info,
                            }
                        )
                    env = ExternalDataEnvelope(
                        domain="CORPORATE_FILING",
                        available=True,
                        attribution=SourceAttribution(
                            source="SEBI Official RSS Disclosures",
                            url=self.SEBI_RSS_URL,
                            publication_ts=items[0]["publication_ts"] if items else now_iso,
                            retrieval_ts=now_iso,
                            confidence=0.95,
                            verification_status=VerificationStatus.VERIFIED_OFFICIAL,
                            licensing_note="Public regulatory disclosure feed; attribution preserved.",
                            rate_limit_rpm=12,
                        ),
                        payload={"filings": items, "symbol_filter": symbol},
                    )
                    return self._limiter.put_cached(cache_key, env)
        except Exception as exc:
            return ExternalDataEnvelope(
                domain="CORPORATE_FILING",
                available=False,
                attribution=SourceAttribution(
                    source="NSE/BSE/SEBI Regulatory Filings",
                    url=self.SEBI_RSS_URL,
                    publication_ts=now_iso,
                    retrieval_ts=now_iso,
                    confidence=0.0,
                    verification_status=VerificationStatus.UNAVAILABLE,
                    licensing_note="Public exchange/regulator RSS/API.",
                    rate_limit_rpm=12,
                ),
                payload={"filings": []},
                reason=f"Official filing feed unreachable ({type(exc).__name__}); refusing to fabricate filings.",
            )

        return ExternalDataEnvelope(
            domain="CORPORATE_FILING",
            available=False,
            attribution=SourceAttribution(
                source="NSE/BSE/SEBI Regulatory Filings",
                url=self.SEBI_RSS_URL,
                publication_ts=now_iso,
                retrieval_ts=now_iso,
                confidence=0.0,
                verification_status=VerificationStatus.UNAVAILABLE,
                licensing_note="Public exchange/regulator RSS/API.",
                rate_limit_rpm=12,
            ),
            payload={"filings": []},
            reason="Filing feed returned empty payload.",
        )


class MacroDataAdapter:
    """
    Macroeconomic Data Adapter for RBI, IMF, World Bank, and MOSPI indicators.
    Queries public World Bank / RBI RSS endpoints; degrades explicitly when offline.
    """

    WORLD_BANK_CPI_INDIA = (
        "https://api.worldbank.org/v2/country/IND/indicator/FP.CPI.TOTL.ZG?format=json&per_page=5"
    )
    RBI_PRESS_RSS = "https://www.rbi.org.in/pressreleases_rss.xml"

    def __init__(self, timeout_sec: float = 6.0) -> None:
        self._timeout = timeout_sec
        self._limiter = AsyncRateLimiter(min_interval_sec=3.0, ttl_sec=900.0)

    async def fetch_macro_snapshot(self) -> ExternalDataEnvelope:
        cached = self._limiter.get_cached("macro:india")
        if cached is not None:
            return cached

        await self._limiter.acquire("macro:india")
        now_iso = _utc_now_iso()
        indicators: list[dict[str, Any]] = []
        rbi_headlines: list[dict[str, Any]] = []

        try:
            async with httpx.AsyncClient(timeout=self._timeout, follow_redirects=True) as client:
                wb_resp, rbi_resp = await asyncio.gather(
                    client.get(self.WORLD_BANK_CPI_INDIA),
                    client.get(self.RBI_PRESS_RSS),
                    return_exceptions=True,
                )
                if isinstance(wb_resp, httpx.Response) and wb_resp.status_code == 200:
                    parsed = wb_resp.json()
                    if isinstance(parsed, list) and len(parsed) > 1 and isinstance(parsed[1], list):
                        valid_rows = [r for r in parsed[1] if r.get("value") is not None]
                        if valid_rows:
                            latest = valid_rows[0]
                            indicators.append(
                                {
                                    "source": "World Bank Open Data",
                                    "series_id": "FP.CPI.TOTL.ZG",
                                    "name": "India CPI Inflation (% annual)",
                                    "period": latest.get("date"),
                                    "value": round(float(latest["value"]), 3),
                                    "verification_status": VerificationStatus.VERIFIED_OFFICIAL.value,
                                }
                            )
                if isinstance(rbi_resp, httpx.Response) and rbi_resp.status_code == 200 and "<item>" in rbi_resp.text:
                    root = ET.fromstring(rbi_resp.text)
                    for item in root.findall(".//item")[:5]:
                        rbi_headlines.append(
                            {
                                "headline": (item.findtext("title") or "").strip(),
                                "url": (item.findtext("link") or self.RBI_PRESS_RSS).strip(),
                                "publication_ts": (item.findtext("pubDate") or now_iso).strip(),
                                "source": "Reserve Bank of India (RBI)",
                            }
                        )
        except Exception as exc:
            return ExternalDataEnvelope(
                domain="MACRO",
                available=False,
                attribution=SourceAttribution(
                    source="RBI / World Bank / IMF / MOSPI",
                    url=self.RBI_PRESS_RSS,
                    publication_ts=now_iso,
                    retrieval_ts=now_iso,
                    confidence=0.0,
                    verification_status=VerificationStatus.UNAVAILABLE,
                    licensing_note="Official central bank & multilateral public data.",
                    rate_limit_rpm=10,
                ),
                payload={"indicators": [], "rbi_press_releases": [], "coverage": ["RBI", "IMF", "World Bank", "MOSPI"]},
                reason=f"Macro external APIs unreachable ({type(exc).__name__}).",
            )

        is_available = bool(indicators or rbi_headlines)
        env = ExternalDataEnvelope(
            domain="MACRO",
            available=is_available,
            attribution=SourceAttribution(
                source="RBI + World Bank Open Data",
                url=self.RBI_PRESS_RSS,
                publication_ts=now_iso,
                retrieval_ts=now_iso,
                confidence=0.92 if is_available else 0.0,
                verification_status=(
                    VerificationStatus.VERIFIED_OFFICIAL if is_available else VerificationStatus.UNAVAILABLE
                ),
                licensing_note="Open public macroeconomic datasets (RBI/World Bank/IMF/MOSPI).",
                rate_limit_rpm=10,
            ),
            payload={
                "indicators": indicators,
                "rbi_press_releases": rbi_headlines,
                "registered_sources": ["RBI", "IMF", "World Bank", "MOSPI"],
            },
            reason=None if is_available else "No live macro records returned; refusing placeholder estimates.",
        )
        return self._limiter.put_cached("macro:india", env)


class GlobalMarketsAdapter:
    """
    Global Cross-Asset Benchmark Registry (S&P 500, NASDAQ, Dow Jones, GIFT NIFTY,
    Brent Crude Oil, Gold, USD/INR, Global Bond Yields, India VIX).
    Uses Upstox quote inputs when provided (India VIX / NSE indices) + external feed state.
    """

    BENCHMARK_DEFS = [
        {"symbol": "SPX", "label": "S&P 500", "asset_class": "US_EQUITY"},
        {"symbol": "NDX", "label": "NASDAQ 100", "asset_class": "US_TECH"},
        {"symbol": "DJI", "label": "Dow Jones", "asset_class": "US_INDUSTRIAL"},
        {"symbol": "GIFTNIFTY", "label": "GIFT NIFTY", "asset_class": "INDIA_OFFSHORE_FUTURES"},
        {"symbol": "BRENT", "label": "Brent Crude Oil", "asset_class": "ENERGY"},
        {"symbol": "XAUUSD", "label": "Gold Spot", "asset_class": "SAFE_HAVEN"},
        {"symbol": "USDINR", "label": "USD/INR", "asset_class": "FX"},
        {"symbol": "US10Y", "label": "US 10Y Treasury Yield", "asset_class": "RATES"},
        {"symbol": "INDIAVIX", "label": "India VIX", "asset_class": "VOLATILITY"},
    ]

    def build_snapshot(self, live_quotes: Optional[dict[str, dict[str, Any]]] = None) -> ExternalDataEnvelope:
        now_iso = _utc_now_iso()
        quotes = live_quotes or {}
        rows: list[dict[str, Any]] = []
        available_count = 0
        for meta in self.BENCHMARK_DEFS:
            q = quotes.get(meta["symbol"])
            if q and q.get("price") is not None:
                available_count += 1
                rows.append(
                    {
                        **meta,
                        "price": q["price"],
                        "change_pct": q.get("change_pct"),
                        "available": True,
                        "source": q.get("source", "configured_market_feed"),
                        "publication_ts": q.get("publication_ts", now_iso),
                        "retrieval_ts": now_iso,
                    }
                )
            else:
                rows.append(
                    {
                        **meta,
                        "price": None,
                        "change_pct": None,
                        "available": False,
                        "source": "UNCONFIGURED",
                        "publication_ts": None,
                        "retrieval_ts": now_iso,
                    }
                )
        return ExternalDataEnvelope(
            domain="GLOBAL_MARKET",
            available=available_count > 0,
            attribution=SourceAttribution(
                source="Upstox (India VIX) + Global Benchmark Feed",
                url="https://api.upstox.com/v2",
                publication_ts=now_iso,
                retrieval_ts=now_iso,
                confidence=0.95 if available_count > 0 else 0.0,
                verification_status=(
                    VerificationStatus.VERIFIED_OFFICIAL if available_count > 0 else VerificationStatus.UNAVAILABLE
                ),
                licensing_note="Zero fabricated quotes; unpopulated benchmarks report available=false.",
                rate_limit_rpm=60,
            ),
            payload={"benchmarks": rows, "available_count": available_count, "total_count": len(rows)},
            reason=None if available_count > 0 else "No live external cross-asset quotes supplied.",
        )


class GeopoliticalFeedAdapter:
    """
    Verified Geopolitical & Energy Disruption Wire using GDELT Project Doc 2.0 API.
    """

    GDELT_DOC_URL = (
        "https://api.gdeltproject.org/api/v2/doc/doc"
        "?query=(sanctions%20OR%20oil%20supply%20OR%20shipping%20disruption%20OR%20central%20bank%20OR%20conflict%20OR%20india%20economy)"
        "&mode=ArtList&maxrecords=12&format=json&sourcelang=eng"
    )

    def __init__(self, timeout_sec: float = 6.0) -> None:
        self._timeout = timeout_sec
        self._limiter = AsyncRateLimiter(min_interval_sec=5.0, ttl_sec=300.0)

    async def fetch_events(self) -> ExternalDataEnvelope:
        cached = self._limiter.get_cached("gdelt:geo")
        if cached is not None:
            return cached

        await self._limiter.acquire("gdelt:geo")
        now_iso = _utc_now_iso()
        try:
            async with httpx.AsyncClient(timeout=self._timeout, follow_redirects=True) as client:
                resp = await client.get(self.GDELT_DOC_URL)
                if resp.status_code == 200:
                    data = resp.json()
                    articles = data.get("articles") or []
                    events = [
                        {
                            "headline": str(a.get("title") or "").strip(),
                            "source": str(a.get("domain") or "GDELT Verified Source"),
                            "url": str(a.get("url") or "https://www.gdeltproject.org"),
                            "publication_ts": str(a.get("seendate") or now_iso),
                            "retrieval_ts": now_iso,
                            "confidence": 0.72,
                            "verification_status": VerificationStatus.VERIFIED_WIRE.value,
                        }
                        for a in articles
                        if a.get("title")
                    ]
                    env = ExternalDataEnvelope(
                        domain="GEOPOLITICAL",
                        available=bool(events),
                        attribution=SourceAttribution(
                            source="GDELT Project Doc v2",
                            url="https://api.gdeltproject.org",
                            publication_ts=now_iso,
                            retrieval_ts=now_iso,
                            confidence=0.75 if events else 0.0,
                            verification_status=(
                                VerificationStatus.VERIFIED_WIRE if events else VerificationStatus.UNAVAILABLE
                            ),
                            licensing_note="Open GDELT public event metadata with source URL attribution.",
                            rate_limit_rpm=12,
                        ),
                        payload={"events": events},
                    )
                    return self._limiter.put_cached("gdelt:geo", env)
        except Exception as exc:
            return ExternalDataEnvelope(
                domain="GEOPOLITICAL",
                available=False,
                attribution=SourceAttribution(
                    source="GDELT Project Doc v2",
                    url="https://api.gdeltproject.org",
                    publication_ts=now_iso,
                    retrieval_ts=now_iso,
                    confidence=0.0,
                    verification_status=VerificationStatus.UNAVAILABLE,
                    licensing_note="Open GDELT public event feed.",
                    rate_limit_rpm=12,
                ),
                payload={"events": []},
                reason=f"GDELT geopolitical API unreachable ({type(exc).__name__}).",
            )

        return ExternalDataEnvelope(
            domain="GEOPOLITICAL",
            available=False,
            attribution=SourceAttribution(
                source="GDELT Project Doc v2",
                url="https://api.gdeltproject.org",
                publication_ts=now_iso,
                retrieval_ts=now_iso,
                confidence=0.0,
                verification_status=VerificationStatus.UNAVAILABLE,
                licensing_note="Open GDELT public event feed.",
                rate_limit_rpm=12,
            ),
            payload={"events": []},
            reason="Empty GDELT response.",
        )


class MultiSourceIntelligenceHub:
    """Unified Module 1 orchestrator gathering independent provider adapters."""

    def __init__(self) -> None:
        self.filings = CorporateFilingsAdapter()
        self.macro = MacroDataAdapter()
        self.global_markets = GlobalMarketsAdapter()
        self.geopolitics = GeopoliticalFeedAdapter()

    async def gather_status(
        self,
        symbol: Optional[str] = None,
        live_quotes: Optional[dict[str, dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        filings_env, macro_env, geo_env = await asyncio.gather(
            self.filings.fetch_recent_filings(symbol=symbol),
            self.macro.fetch_macro_snapshot(),
            self.geopolitics.fetch_events(),
        )
        global_env = self.global_markets.build_snapshot(live_quotes=live_quotes)
        return {
            "retrieved_at": _utc_now_iso(),
            "adapters": {
                "corporate_filings": filings_env.to_dict(),
                "macroeconomic": macro_env.to_dict(),
                "global_markets": global_env.to_dict(),
                "geopolitics": geo_env.to_dict(),
            },
        }
