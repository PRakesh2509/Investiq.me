from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

logger = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")

NSE_IPO_HOME = "https://www.nseindia.com/market-data/all-upcoming-issues-ipo"
NSE_CURRENT_ISSUES_URL = "https://www.nseindia.com/api/ipo-current-issue"
NSE_UPCOMING_ISSUES_URL = "https://www.nseindia.com/api/all-upcoming-issues?category=ipo"
NSE_PAST_ISSUES_URL = "https://www.nseindia.com/api/public-past-issues"
BSE_PUBLIC_ISSUES_URL = "https://api.bseindia.com/BseIndiaAPI/api/PublicIssue/w"

DEFAULT_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
}


def _opt_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = str(val).strip().replace(",", "").replace("₹", "").replace("%", "").replace("x", "")
    if not s or s.lower() in {"-", "--", "na", "n/a", "null", "nil", "none"}:
        return None
    try:
        f = float(s)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


class IndependentIpoDataProvider:
    """
    Phase 11 Authorized Independent IPO Intelligence Provider.

    Upstox Market Data API covers Equity CASH & Derivatives F&O and does NOT offer
    primary-market IPO endpoints. This provider retrieves verified official IPO data
    from NSE/BSE public issue feeds and strictly separates:
      - `official_data` (NSE/BSE/SEBI/Registrar filing fields)
      - `market_estimates`
      - `grey_market_premium` (explicitly marked unofficial)
      - `ai_analysis`
    with source URLs, retrieval timestamps, and zero fabrication of missing fields.
    """

    async def _fetch_nse_json(self, client: httpx.AsyncClient, url: str) -> tuple[Any, Optional[str]]:
        try:
            prime = await client.get(NSE_IPO_HOME, headers={"User-Agent": DEFAULT_HEADERS["User-Agent"], "Accept": "text/html"})
            cookies = prime.cookies
            resp = await client.get(
                url,
                headers={**DEFAULT_HEADERS, "Referer": NSE_IPO_HOME},
                cookies=cookies,
            )
            if resp.status_code != 200:
                return None, f"NSE returned HTTP {resp.status_code}"
            return resp.json(), None
        except Exception as exc:
            return None, f"NSE fetch error: {exc}"

    async def _fetch_bse_json(self, client: httpx.AsyncClient) -> tuple[Any, Optional[str]]:
        try:
            resp = await client.get(
                BSE_PUBLIC_ISSUES_URL,
                headers={**DEFAULT_HEADERS, "Referer": "https://www.bseindia.com/"},
            )
            if resp.status_code != 200:
                return None, f"BSE returned HTTP {resp.status_code}"
            return resp.json(), None
        except Exception as exc:
            return None, f"BSE fetch error: {exc}"

    async def fetch_live_ipos(self) -> dict[str, Any]:
        retrieved_at = datetime.now(IST).isoformat()
        sources_checked: list[dict[str, Any]] = []
        records: dict[str, dict[str, Any]] = {}

        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            cur_data, cur_err = await self._fetch_nse_json(client, NSE_CURRENT_ISSUES_URL)
            sources_checked.append(
                {
                    "source": "NSE_CURRENT_IPO",
                    "url": NSE_CURRENT_ISSUES_URL,
                    "ok": cur_err is None,
                    "error": cur_err,
                    "retrieved_at": retrieved_at,
                }
            )
            up_data, up_err = await self._fetch_nse_json(client, NSE_UPCOMING_ISSUES_URL)
            sources_checked.append(
                {
                    "source": "NSE_UPCOMING_IPO",
                    "url": NSE_UPCOMING_ISSUES_URL,
                    "ok": up_err is None,
                    "error": up_err,
                    "retrieved_at": retrieved_at,
                }
            )
            bse_data, bse_err = await self._fetch_bse_json(client)
            sources_checked.append(
                {
                    "source": "BSE_PUBLIC_ISSUE",
                    "url": BSE_PUBLIC_ISSUES_URL,
                    "ok": bse_err is None,
                    "error": bse_err,
                    "retrieved_at": retrieved_at,
                }
            )

        if isinstance(cur_data, list):
            for row in cur_data:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get("symbol") or row.get("companyName") or "").strip().upper()
                if not sym:
                    continue
                rec = records.setdefault(sym, self._empty_record(sym, str(row.get("companyName") or sym), "OPEN", NSE_CURRENT_ISSUES_URL, retrieved_at))
                rec["official_data"]["issue_name"] = row.get("companyName")
                rec["official_data"]["open_date"] = row.get("issueStartDate")
                rec["official_data"]["close_date"] = row.get("issueEndDate")
                rec["official_data"]["price_band"] = row.get("issuePrice") or row.get("priceBand")
                rec["official_data"]["issue_size"] = row.get("issueSize")
                cat = str(row.get("category") or "").lower()
                mult = _opt_float(row.get("noOfTime") or row.get("subscriptionTimes"))
                if "qib" in cat:
                    rec["official_data"]["subscription"]["qib"] = mult
                elif "nii" in cat or "hni" in cat:
                    rec["official_data"]["subscription"]["nii"] = mult
                elif "retail" in cat or "ind" in cat:
                    rec["official_data"]["subscription"]["retail"] = mult
                elif "emp" in cat:
                    rec["official_data"]["subscription"]["employee"] = mult
                elif "share" in cat:
                    rec["official_data"]["subscription"]["shareholder"] = mult
                elif "total" in cat or not cat:
                    rec["official_data"]["subscription"]["total"] = mult

        if isinstance(up_data, list):
            for row in up_data:
                if not isinstance(row, dict):
                    continue
                sym = str(row.get("symbol") or row.get("companyName") or "").strip().upper()
                if not sym or sym in records:
                    continue
                rec = self._empty_record(sym, str(row.get("companyName") or sym), "UPCOMING", NSE_UPCOMING_ISSUES_URL, retrieved_at)
                rec["official_data"]["open_date"] = row.get("issueStartDate")
                rec["official_data"]["close_date"] = row.get("issueEndDate")
                rec["official_data"]["price_band"] = row.get("priceBand") or row.get("issuePrice")
                rec["official_data"]["issue_size"] = row.get("issueSize")
                records[sym] = rec

        if isinstance(bse_data, list):
            for row in bse_data:
                if not isinstance(row, dict):
                    continue
                name = str(row.get("Scrip_Name") or row.get("Issuer_Name") or "").strip()
                sym = str(row.get("Scrip_Code") or name[:20]).strip().upper()
                if not sym or sym in records:
                    continue
                rec = self._empty_record(sym, name or sym, str(row.get("Status") or "UPCOMING").upper(), BSE_PUBLIC_ISSUES_URL, retrieved_at)
                rec["official_data"]["open_date"] = row.get("Start_Date")
                rec["official_data"]["close_date"] = row.get("End_Date")
                rec["official_data"]["price_band"] = row.get("Offer_Price")
                records[sym] = rec

        return {
            "ok": True,
            "provider_ipo_endpoint_supported": False,
            "upstox_ipo_endpoint_supported": False,
            "sources_checked": sources_checked,
            "count": len(records),
            "ipos": list(records.values()),
            "retrieved_at": retrieved_at,
        }

    @staticmethod
    def _empty_record(
        symbol: str,
        company_name: str,
        status: str,
        source_url: str,
        retrieved_at: str,
    ) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "company_name": company_name,
            "status": status,
            "official_data": {
                "company_name": company_name,
                "issue_name": None,
                "open_date": None,
                "close_date": None,
                "price_band": None,
                "lot_size": None,
                "issue_size": None,
                "fresh_issue": None,
                "offer_for_sale": None,
                "allotment_date": None,
                "listing_date": None,
                "listing_price": None,
                "listing_performance": None,
                "subscription": {
                    "qib": None,
                    "nii": None,
                    "retail": None,
                    "employee": None,
                    "shareholder": None,
                    "total": None,
                },
                "financials": {"revenue": None, "profit": None, "debt": None},
                "valuation": None,
                "risk_factors": [],
            },
            "market_estimates": {"available": False, "note": "Separated from official exchange/filing records."},
            "grey_market_premium": {
                "is_official": False,
                "premium_inr": None,
                "premium_pct": None,
                "disclaimer": "Unofficial grey-market sentiment indicator only; never represented as official data.",
            },
            "ai_analysis": None,
            "source_url": source_url,
            "retrieved_at": retrieved_at,
            "last_updated_at": retrieved_at,
        }
