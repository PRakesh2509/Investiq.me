from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional


def _safe_div(num: Optional[float], den: Optional[float]) -> Optional[float]:
    if num is None or den is None or den == 0:
        return None
    return round(float(num) / float(den), 3)


def evaluate_company_intelligence(
    symbol: str,
    sector: str = "UNCLASSIFIED",
    spot_price: Optional[float] = None,
    filing_snapshot: Optional[dict[str, Any]] = None,
    recent_filings: Optional[list[dict[str, Any]]] = None,
    macro_risk_score: float = 0.25,
) -> dict[str, Any]:
    """
    Module 7 — Complete Company Intelligence Engine.
    Evaluates:
      1. FINANCIALS (Revenue, EBITDA, EBIT, PAT, EPS, ROE, ROCE, ROA, D/E, Interest Coverage, OCF, FCF)
      2. VALUATION (P/E, P/B, EV/EBITDA, PEG, Dividend Yield, Historical & Peer context)
      3. BUSINESS (New orders, Order-book value, Projects, Capex, Competitive position)
      4. MANAGEMENT (Promoter holding, Pledge, FII/DII, Governance, Related-Party Txns, Guidance)
      5. RISK (Debt stress, Regulatory, Litigation, Project delays, Customer concentration, Commodities)

    Enforces:
      - Strict distinction between official filing-stamped facts vs analytical estimates
      - Announced order values are NEVER treated as guaranteed future revenue
      - Unpopulated fields remain null (zero fabrication)
    """
    raw = filing_snapshot or {}
    now_iso = datetime.now(timezone.utc).isoformat()
    filing_ts = raw.get("as_of_filing_ts")
    has_filings = bool(raw and filing_ts)

    revenue = raw.get("revenue_cr")
    ebitda = raw.get("ebitda_cr")
    ebit = raw.get("ebit_cr")
    pat = raw.get("pat_cr")
    eps = raw.get("eps_ttm")
    bvps = raw.get("book_value_per_share")
    roe = raw.get("roe_pct")
    roce = raw.get("roce_pct")
    roa = raw.get("roa_pct")
    debt_eq = raw.get("debt_to_equity")
    int_cov = raw.get("interest_coverage")
    ocf = raw.get("operating_cash_flow_cr")
    fcf = raw.get("free_cash_flow_cr")
    ev_ebitda = raw.get("ev_to_ebitda")
    eps_growth = raw.get("eps_cagr_3y_pct")
    div_yield = raw.get("dividend_yield_pct")
    hist_pe = raw.get("historical_median_pe")
    peer_pe = raw.get("peer_median_pe")

    # Derived market valuation when real price & reported EPS/BVPS are present
    pe = _safe_div(spot_price, eps) if spot_price and eps and eps > 0 else raw.get("pe_ratio")
    pb = _safe_div(spot_price, bvps) if spot_price and bvps and bvps > 0 else raw.get("pb_ratio")
    peg = _safe_div(pe, eps_growth) if pe and eps_growth and eps_growth > 0 else raw.get("peg_ratio")

    # Business & order book disclosures — flagged as unguaranteed backlog
    order_book = raw.get("order_book_cr")
    new_orders = raw.get("new_orders_announced_cr")
    order_to_rev = _safe_div(order_book, revenue) if order_book and revenue else None
    order_risk_discount = 0.65 if macro_risk_score >= 0.35 else 0.80

    # Governance & risk flags
    promoter_pct = raw.get("promoter_holding_pct")
    pledge_pct = raw.get("promoter_pledge_pct")
    fii_pct = raw.get("fii_holding_pct")
    dii_pct = raw.get("dii_holding_pct")
    rpt_ratio = raw.get("related_party_pct_rev")
    litigation_cases = raw.get("material_litigation_count")

    risk_flags: list[str] = []
    if debt_eq is not None and debt_eq > 1.5:
        risk_flags.append(f"ELEVATED_LEVERAGE (Debt/Equity = {debt_eq})")
    if int_cov is not None and int_cov < 2.2:
        risk_flags.append(f"INTEREST_COVERAGE_TIGHT ({int_cov}x)")
    if pledge_pct is not None and pledge_pct > 15.0:
        risk_flags.append(f"HIGH_PROMOTER_PLEDGE ({pledge_pct}%)")
    if ocf is not None and pat is not None and pat > 0 and ocf < 0.6 * pat:
        risk_flags.append("LOW_CASH_CONVERSION (OCF < 60% of PAT)")
    if litigation_cases is not None and litigation_cases > 0:
        risk_flags.append(f"DISCLOSED_MATERIAL_LITIGATION ({litigation_cases} cases)")

    # Composite quality score ONLY computed from populated dimensions (reported honestly!)
    dim_scores: list[float] = []
    if roe is not None:
        dim_scores.append(min(100.0, max(0.0, (roe / 25.0) * 100.0)))
    if roce is not None:
        dim_scores.append(min(100.0, max(0.0, (roce / 25.0) * 100.0)))
    if debt_eq is not None:
        dim_scores.append(min(100.0, max(0.0, 100.0 - debt_eq * 35.0)))
    if pe is not None and hist_pe:
        ratio = pe / hist_pe
        dim_scores.append(min(100.0, max(10.0, 100.0 - max(0.0, ratio - 0.9) * 65.0)))
    if pledge_pct is not None:
        dim_scores.append(max(0.0, 100.0 - pledge_pct * 3.0))

    fundamental_health_score = round(sum(dim_scores) / len(dim_scores), 1) if dim_scores else None

    return {
        "symbol": symbol.upper(),
        "sector": sector,
        "spot_price": spot_price,
        "data_status": "FILING_VERIFIED" if has_filings else "MARKET_PRICE_ONLY_AWAITING_FILING_INGEST",
        "reported_facts": {
            "as_of_filing_ts": filing_ts,
            "retrieval_ts": now_iso,
            "verification_status": "OFFICIAL_FILING_TIMESTAMPED" if has_filings else "NO_LOCAL_FILING_RECORD",
            "financials": {
                "revenue_cr": revenue,
                "ebitda_cr": ebitda,
                "ebit_cr": ebit,
                "pat_cr": pat,
                "eps_ttm": eps,
                "roe_pct": roe,
                "roce_pct": roce,
                "roa_pct": roa,
                "debt_to_equity": debt_eq,
                "interest_coverage": int_cov,
                "operating_cash_flow_cr": ocf,
                "free_cash_flow_cr": fcf,
            },
            "valuation": {
                "pe_ratio": pe,
                "pb_ratio": pb,
                "ev_to_ebitda": ev_ebitda,
                "peg_ratio": peg,
                "dividend_yield_pct": div_yield,
                "historical_median_pe": hist_pe,
                "peer_median_pe": peer_pe,
            },
            "business": {
                "new_orders_announced_cr": new_orders,
                "order_book_value_cr": order_book,
                "order_book_to_revenue": order_to_rev,
                "new_projects": raw.get("new_projects", []),
                "capacity_expansion_notes": raw.get("capacity_expansion_notes"),
                "competitive_position": raw.get("competitive_position"),
                "industry_growth_notes": raw.get("industry_growth_notes"),
                "order_recognition_rule": "Announced orders & backlog are disclosure records ONLY and NEVER treated as guaranteed future revenue.",
            },
            "management_governance": {
                "promoter_holding_pct": promoter_pct,
                "promoter_pledge_pct": pledge_pct,
                "fii_holding_pct": fii_pct,
                "dii_holding_pct": dii_pct,
                "related_party_pct_rev": rpt_ratio,
                "management_guidance": raw.get("management_guidance"),
                "governance_notes": raw.get("governance_notes"),
            },
            "risk_profile": {
                "debt_stress": "HIGH" if debt_eq is not None and debt_eq > 1.5 else ("LOW" if debt_eq is not None else "UNAVAILABLE"),
                "regulatory_risk": raw.get("regulatory_risk"),
                "litigation_summary": raw.get("litigation_summary"),
                "project_delay_risk": raw.get("project_delay_risk"),
                "customer_concentration": raw.get("customer_concentration"),
                "commodity_exposure": raw.get("commodity_exposure"),
                "active_risk_flags": risk_flags,
            },
            "recent_disclosures": recent_filings or [],
        },
        "analytical_estimates": {
            "fundamental_health_score": fundamental_health_score,
            "valuation_vs_history": (
                "DISCOUNT_TO_HISTORY"
                if pe and hist_pe and pe < hist_pe * 0.92
                else ("PREMIUM_TO_HISTORY" if pe and hist_pe and pe > hist_pe * 1.15 else ("FAIR_RANGE" if pe and hist_pe else "UNAVAILABLE"))
            ),
            "valuation_vs_peers": (
                "CHEAPER_THAN_PEERS"
                if pe and peer_pe and pe < peer_pe * 0.92
                else ("RICHER_THAN_PEERS" if pe and peer_pe and pe > peer_pe * 1.15 else ("IN_LINE" if pe and peer_pe else "UNAVAILABLE"))
            ),
            "risk_adjusted_orderbook_realizable_cr": (
                round(float(order_book) * order_risk_discount, 2) if order_book is not None else None
            ),
            "estimate_disclaimer": "Analytical scores and risk-adjusted realization hair-cuts are model estimates, NOT reported accounting facts.",
        },
    }
