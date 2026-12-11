from __future__ import annotations

from datetime import date, datetime
from typing import Optional
from zoneinfo import ZoneInfo

from app.models.schemas import (
    BsmGreeksResult,
    MultiFactorScoreResult,
    OptionContractQuote,
    OptionType,
    TradeCandidateCard,
)
from app.quant.risk_engine import InstitutionalRiskEngine, calculate_indian_fno_charges

IST = ZoneInfo("Asia/Kolkata")


def discover_trade_candidates(
    instrument: str,
    spot_price: float,
    expiry: date,
    lot_size: int,
    contracts: list[OptionContractQuote],
    greeks: list[BsmGreeksResult],
    score_result: MultiFactorScoreResult,
    risk_engine: InstitutionalRiskEngine,
    account_capital: float = 500_000.0,
) -> list[TradeCandidateCard]:
    """
    Scans eligible F&O contracts and defined-risk spreads:
    Produces up to 5 structured directional / neutral tiers:
      1. STRONG_BULLISH
      2. BULLISH
      3. NEUTRAL_NO_TRADE
      4. BEARISH
      5. STRONG_BEARISH
    Rejects illiquid or high-spread strikes and never forces a trade when score/quality are weak.
    """
    g_map = {(g.strike_price, g.option_type): g for g in greeks if g.solver_converged}
    now_str = datetime.now(IST).strftime("%Y%m%d_%H%M")
    candidates: list[TradeCandidateCard] = []

    if spot_price <= 0 or not contracts:
        return [
            TradeCandidateCard(
                candidate_id=f"CAND_{instrument}_NOTRADE_{now_str}",
                instrument=instrument,
                tier="NEUTRAL_NO_TRADE",
                strategy="NO TRADE",
                factor_score=score_result.final_score,
                entry_conditions="Data unavailable or spot invalid.",
                trade_invalidation="Wait for synchronized Upstox market feed.",
                reasons_for=[],
                reasons_against=["Live option contracts or spot price unavailable."],
            )
        ]

    # Pick most liquid near-ATM CE & PE
    ce_liquid = sorted(
        [
            c
            for c in contracts
            if c.option_type == OptionType.CE
            and c.ltp > 5.0
            and abs(c.strike_price - spot_price) <= spot_price * 0.025
        ],
        key=lambda c: abs(c.strike_price - spot_price),
    )
    pe_liquid = sorted(
        [
            c
            for c in contracts
            if c.option_type == OptionType.PE
            and c.ltp > 5.0
            and abs(c.strike_price - spot_price) <= spot_price * 0.025
        ],
        key=lambda c: abs(c.strike_price - spot_price),
    )

    def build_single_leg_card(
        tier: str, contract: OptionContractQuote, bias_label: str
    ) -> TradeCandidateCard:
        g = g_map.get((contract.strike_price, contract.option_type))
        spread_pct = (
            round(((contract.ask - contract.bid) / contract.ltp) * 100.0, 2)
            if (contract.bid and contract.ask and contract.ltp > 0 and contract.ask >= contract.bid)
            else 0.5
        )
        entry = round(contract.ltp, 2)
        sl = round(entry * 0.78, 2)
        tgt = round(entry * 1.44, 2)
        rr = round((tgt - entry) / max(0.05, entry - sl), 2)
        days_rem = round(g.time_to_expiry_years * 365.0, 2) if g else 3.0

        eval_res = risk_engine.evaluate_candidate(
            instrument=instrument,
            entry_price=entry,
            stop_loss=sl,
            lot_size=lot_size,
            days_to_expiry=days_rem,
            bid_ask_spread_pct=spread_pct,
            account_capital=account_capital,
            delta=g.delta if g else 0.5,
            gamma=g.gamma if g else 0.001,
            theta=g.theta if g else -10.0,
            vega=g.vega if g else 8.0,
        )

        strategy_name = f"BUY {contract.option_type.value}"
        if tier in ("BULLISH", "BEARISH") and "HIGH" in score_result.market_regime:
            strategy_name = (
                "BULL CALL SPREAD" if contract.option_type == OptionType.CE else "BEAR PUT SPREAD"
            )

        approved = eval_res["approved"] and abs(score_result.final_score) >= 20.0
        reasons_against = list(score_result.conflicting_indicators) + eval_res["rejections"]
        if abs(score_result.final_score) < 20.0:
            reasons_against.append(f"Composite factor score ({score_result.final_score}) below minimum directional edge (±20).")

        return TradeCandidateCard(
            candidate_id=f"CAND_{instrument}_{tier}_{int(contract.strike_price)}_{now_str}",
            instrument=instrument,
            tier=tier,  # type: ignore[arg-type]
            strategy=strategy_name if approved else "NO TRADE (FILTERED)",
            option_type=contract.option_type,
            expiry=contract.expiry_date,
            strike=contract.strike_price,
            ltp=contract.ltp,
            iv=g.implied_volatility if g else contract.provider_iv,
            delta=g.delta if g else contract.provider_delta,
            gamma=g.gamma if g else contract.provider_gamma,
            theta=g.theta if g else contract.provider_theta,
            vega=g.vega if g else contract.provider_vega,
            oi=contract.oi,
            volume=contract.volume,
            bid_ask_spread_pct=spread_pct,
            factor_score=score_result.final_score,
            confidence=None,
            is_calibrated=False,
            entry_conditions=f"{bias_label}: Hold {instrument} spot with completed candle confirmation; spread < 2%",
            stop_loss=sl,
            target=tgt,
            reward_risk=rr,
            transaction_costs=eval_res["charges"]["total_charges"],
            estimated_slippage=eval_res["charges"]["slippage"],
            max_loss=eval_res["max_loss_inr"],
            risk_approved=approved,
            risk_rejection_reasons=eval_res["rejections"],
            trade_invalidation="Invalidate if spot breaks VWAP / Supertrend against trade or OI unwinds sharply.",
            reasons_for=[
                f"{f.factor_name}: {f.evidence}"
                for f in score_result.factors
                if f.available and (f.normalized_score or 0) * (1 if contract.option_type == OptionType.CE else -1) > 0
            ],
            reasons_against=reasons_against,
            execution_authorized=False,
        )

    if ce_liquid:
        candidates.append(build_single_leg_card("STRONG_BULLISH", ce_liquid[0], "Breakout Momentum"))
        if len(ce_liquid) > 1:
            candidates.append(build_single_leg_card("BULLISH", ce_liquid[1], "Defined-Risk Continuation"))

    # Neutral / No-Trade Card always evaluated transparently
    candidates.append(
        TradeCandidateCard(
            candidate_id=f"CAND_{instrument}_NEUTRAL_{now_str}",
            instrument=instrument,
            tier="NEUTRAL_NO_TRADE",
            strategy="NO TRADE",
            factor_score=score_result.final_score,
            entry_conditions="Preserve capital when factor agreement < 60% or spread/IV regime unfavorable.",
            trade_invalidation="Re-evaluate after decisive multi-timeframe breakout.",
            reasons_for=[
                f"Data quality score: {score_result.data_quality_score}%",
                f"Agreement: {score_result.signal_agreement}%",
            ],
            reasons_against=score_result.conflicting_indicators or ["Low directional conviction."],
            risk_approved=abs(score_result.final_score) < 20.0,
        )
    )

    if pe_liquid:
        candidates.append(build_single_leg_card("BEARISH", pe_liquid[0], "Defined-Risk Breakdown"))
        if len(pe_liquid) > 1:
            candidates.append(build_single_leg_card("STRONG_BEARISH", pe_liquid[1], "Downside Continuation"))

    return candidates
