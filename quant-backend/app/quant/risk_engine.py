from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


def calculate_indian_fno_charges(
    entry_price: float,
    exit_price: float,
    lot_size: int,
    lots: int,
    legs: int = 1,
    slippage_pct: float = 0.003,
) -> dict[str, float]:
    """
    Calculates realistic Indian NSE F&O brokerage, STT, Exchange Turnover Fee,
    GST, SEBI fee, Stamp Duty, and bid/ask slippage.
    """
    qty = max(1, lots * lot_size)
    buy_turnover = entry_price * qty
    sell_turnover = exit_price * qty
    total_turnover = buy_turnover + sell_turnover

    brokerage = 20.0 * 2.0 * legs
    stt = sell_turnover * 0.000625  # 0.0625% on sell-side option premium
    exch_txn = total_turnover * 0.000495
    sebi = total_turnover * 0.000001
    stamp = buy_turnover * 0.00003
    gst = (brokerage + exch_txn + sebi) * 0.18
    slippage = (buy_turnover * slippage_pct) + (sell_turnover * slippage_pct)
    total = brokerage + stt + exch_txn + sebi + stamp + gst + slippage

    return {
        "brokerage": round(brokerage, 2),
        "stt": round(stt, 2),
        "exchange_txn": round(exch_txn, 2),
        "gst": round(gst, 2),
        "stamp_and_sebi": round(stamp + sebi, 2),
        "slippage": round(slippage, 2),
        "total_charges": round(total, 2),
    }


@dataclass
class PortfolioRiskState:
    open_positions: int = 0
    daily_realized_pnl: float = 0.0
    portfolio_delta_lots: float = 0.0
    portfolio_gamma: float = 0.0
    portfolio_theta: float = 0.0
    portfolio_vega: float = 0.0
    open_underlyings: list[str] = field(default_factory=list)


class InstitutionalRiskEngine:
    """
    Hard institutional risk gates & position sizing.
    Trades that violate configured limits are unconditionally rejected.
    """

    def __init__(
        self,
        max_risk_per_trade_pct: float = 0.015,
        max_daily_loss_pct: float = 0.03,
        max_open_positions: int = 4,
        max_portfolio_delta_lots: float = 5.0,
        max_spread_pct: float = 2.5,
        min_dte_naked_buying: float = 0.25,
    ) -> None:
        self.max_risk_per_trade_pct = max_risk_per_trade_pct
        self.max_daily_loss_pct = max_daily_loss_pct
        self.max_open_positions = max_open_positions
        self.max_portfolio_delta_lots = max_portfolio_delta_lots
        self.max_spread_pct = max_spread_pct
        self.min_dte_naked_buying = min_dte_naked_buying
        self.portfolio = PortfolioRiskState()

    def evaluate_candidate(
        self,
        instrument: str,
        entry_price: float,
        stop_loss: float,
        lot_size: int,
        days_to_expiry: float,
        bid_ask_spread_pct: float,
        account_capital: float = 500_000.0,
        delta: float = 0.5,
        gamma: float = 0.001,
        theta: float = -10.0,
        vega: float = 8.0,
        overnight_gap_risk: bool = False,
    ) -> dict[str, Any]:
        rejections: list[str] = []
        max_trade_risk_inr = account_capital * self.max_risk_per_trade_pct
        max_daily_loss_inr = account_capital * self.max_daily_loss_pct

        if self.portfolio.daily_realized_pnl <= -max_daily_loss_inr:
            rejections.append(
                f"Daily loss limit breached ({self.portfolio.daily_realized_pnl:.2f} <= -{max_daily_loss_inr:.2f})."
            )

        if self.portfolio.open_positions >= self.max_open_positions:
            rejections.append(
                f"Max open positions limit reached ({self.portfolio.open_positions}/{self.max_open_positions})."
            )

        if instrument in self.portfolio.open_underlyings and len(self.portfolio.open_underlyings) >= 2:
            rejections.append(f"Correlation concentration limit exceeded on {instrument}.")

        if bid_ask_spread_pct > self.max_spread_pct:
            rejections.append(
                f"Bid/Ask spread ({bid_ask_spread_pct:.2f}%) exceeds execution limit ({self.max_spread_pct}%)."
            )

        if days_to_expiry < self.min_dte_naked_buying:
            rejections.append(
                f"Expiry gamma/pin risk: DTE {days_to_expiry:.2f} below safe threshold {self.min_dte_naked_buying}."
            )

        if overnight_gap_risk:
            rejections.append("Overnight gap risk flagged for naked short/event exposure.")

        risk_per_share = max(0.05, abs(entry_price - stop_loss))
        risk_per_lot = risk_per_share * lot_size
        recommended_lots = max(1, int(max_trade_risk_inr // risk_per_lot)) if risk_per_lot > 0 else 1

        charges = calculate_indian_fno_charges(
            entry_price=entry_price,
            exit_price=entry_price,
            lot_size=lot_size,
            lots=recommended_lots,
        )
        max_loss_inr = round(risk_per_lot * recommended_lots + charges["total_charges"], 2)

        if max_loss_inr > max_trade_risk_inr * 1.1:
            rejections.append(
                f"Single-lot max loss + charges (₹{max_loss_inr:.2f}) exceeds trade risk budget (₹{max_trade_risk_inr:.2f})."
            )

        projected_delta = abs(self.portfolio.portfolio_delta_lots + delta * recommended_lots)
        if projected_delta > self.max_portfolio_delta_lots:
            rejections.append(
                f"Portfolio Delta limit exceeded ({projected_delta:.2f} > {self.max_portfolio_delta_lots})."
            )

        return {
            "approved": len(rejections) == 0,
            "rejections": rejections,
            "recommended_lots": recommended_lots,
            "max_loss_inr": max_loss_inr,
            "charges": charges,
            "portfolio_greeks_after": {
                "delta": round(self.portfolio.portfolio_delta_lots + delta * recommended_lots, 4),
                "gamma": round(self.portfolio.portfolio_gamma + gamma * recommended_lots, 5),
                "theta": round(self.portfolio.portfolio_theta + theta * recommended_lots, 2),
                "vega": round(self.portfolio.portfolio_vega + vega * recommended_lots, 2),
            },
        }
