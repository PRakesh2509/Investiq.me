from __future__ import annotations

from datetime import date, datetime
from enum import Enum
from typing import Any, Literal, Optional
from pydantic import BaseModel, Field


class OptionType(str, Enum):
    CE = "CE"
    PE = "PE"


class MarketSessionPhase(str, Enum):
    PRE_MARKET = "PRE_MARKET"
    MARKET_OPEN_AUCTION = "MARKET_OPEN_AUCTION"
    REGULAR_SESSION = "REGULAR_SESSION"
    POST_CLOSE = "POST_CLOSE"
    CLOSED_WEEKEND = "CLOSED_WEEKEND"
    CLOSED_HOLIDAY = "CLOSED_HOLIDAY"
    SPECIAL_SESSION = "SPECIAL_SESSION"


class InstrumentRecord(BaseModel):
    security_id: int
    exchange_segment: str
    symbol: str
    underlying_symbol: str
    instrument_type: str
    strike_price: Optional[float] = None
    option_type: Optional[OptionType] = None
    expiry_date: Optional[date] = None
    lot_size: int = 1
    tick_size: float = 0.05


class DepthLevel(BaseModel):
    price: float
    quantity: int
    orders: int = 0


class MarketTick(BaseModel):
    security_id: int
    symbol: str
    exchange_segment: str
    ltp: float
    prev_close: Optional[float] = None
    open: Optional[float] = None
    high: Optional[float] = None
    low: Optional[float] = None
    volume: int = 0
    oi: Optional[int] = None
    prev_oi: Optional[int] = None
    bid: Optional[float] = None
    ask: Optional[float] = None
    bid_qty: Optional[int] = None
    ask_qty: Optional[int] = None
    depth_buy: list[DepthLevel] = Field(default_factory=list)
    depth_sell: list[DepthLevel] = Field(default_factory=list)
    exchange_timestamp: Optional[datetime] = None
    received_at: datetime
    update_interval_ms: Optional[float] = None
    data_source: str = "upstox"


class OptionContractQuote(BaseModel):
    security_id: Optional[int] = None
    trading_symbol: Optional[str] = None
    strike_price: float
    expiry_date: date
    option_type: OptionType
    ltp: float
    bid: Optional[float] = None
    ask: Optional[float] = None
    bid_qty: Optional[int] = None
    ask_qty: Optional[int] = None
    volume: int = 0
    oi: int = 0
    prev_oi: int = 0
    prev_close: Optional[float] = None
    provider_iv: Optional[float] = None
    provider_delta: Optional[float] = None
    provider_gamma: Optional[float] = None
    provider_theta: Optional[float] = None
    provider_vega: Optional[float] = None
    provider_rho: Optional[float] = None
    exchange_timestamp: Optional[datetime] = None


class BsmGreeksResult(BaseModel):
    strike_price: float
    option_type: OptionType
    expiry_date: date
    spot_price: float
    time_to_expiry_years: float
    risk_free_rate: float
    dividend_yield: float
    market_price: Optional[float] = None
    theoretical_price: Optional[float] = None
    pricing_error: Optional[float] = None
    implied_volatility: Optional[float] = None  # percentage e.g. 14.25
    delta: Optional[float] = None
    gamma: Optional[float] = None
    theta: Optional[float] = None  # INR per calendar day
    vega: Optional[float] = None  # INR per 1% IV change
    rho: Optional[float] = None  # INR per 1% rate change
    intrinsic_value: float = 0.0
    time_value: float = 0.0
    solver_converged: bool = False
    solver_method: str = "NONE"
    quality_flags: list[str] = Field(default_factory=list)
    model_version: str = "BSM_DIV_v1.2"
    assumptions_note: str = (
        "European-style continuous-dividend Black-Scholes-Merton (365-day year, NSE 15:30 IST expiry)."
    )


class GreeksValidationEntry(BaseModel):
    strike_price: float
    option_type: OptionType
    expiry_date: date
    timestamp: datetime
    model_configuration: dict[str, Any]
    provider_delta: Optional[float] = None
    calculated_delta: Optional[float] = None
    delta_abs_diff: Optional[float] = None
    delta_pct_diff: Optional[float] = None
    provider_gamma: Optional[float] = None
    calculated_gamma: Optional[float] = None
    gamma_abs_diff: Optional[float] = None
    gamma_pct_diff: Optional[float] = None
    provider_theta: Optional[float] = None
    calculated_theta: Optional[float] = None
    theta_abs_diff: Optional[float] = None
    theta_pct_diff: Optional[float] = None
    provider_vega: Optional[float] = None
    calculated_vega: Optional[float] = None
    vega_abs_diff: Optional[float] = None
    vega_pct_diff: Optional[float] = None
    provider_rho: Optional[float] = None
    calculated_rho: Optional[float] = None
    rho_abs_diff: Optional[float] = None
    rho_pct_diff: Optional[float] = None
    provider_iv: Optional[float] = None
    calculated_iv: Optional[float] = None
    iv_abs_diff: Optional[float] = None
    iv_pct_diff: Optional[float] = None
    validation_status: str = "OK"
    source: str = "INDEPENDENT_BSM_OVER_UPSTOX_MARKET_DATA"


class FactorScoreDetail(BaseModel):
    factor_name: str
    weight: float
    normalized_score: Optional[float] = None  # [-100, +100] or None if unavailable
    weighted_contribution: float = 0.0
    available: bool = True
    evidence: str


class MultiFactorScoreResult(BaseModel):
    underlying: str
    timestamp: datetime
    final_score: float  # [-100, +100]
    bullish_score: float  # [0, 100]
    bearish_score: float  # [0, 100]
    signal_agreement: float  # [0, 100]
    conflicting_indicators: list[str]
    data_quality_score: float  # [0, 100]
    market_regime: str
    factors: list[FactorScoreDetail]
    note: str = "Factor score measures observable indicator confluence; NOT a probability of profit."


class TradeCandidateCard(BaseModel):
    candidate_id: str
    instrument: str
    tier: Literal[
        "STRONG_BULLISH", "BULLISH", "NEUTRAL_NO_TRADE", "BEARISH", "STRONG_BEARISH"
    ]
    strategy: str
    option_type: Optional[OptionType] = None
    expiry: Optional[date] = None
    strike: Optional[float] = None
    legs: list[dict[str, Any]] = Field(default_factory=list)
    ltp: Optional[float] = None
    iv: Optional[float] = None
    delta: Optional[float] = None
    gamma: Optional[float] = None
    theta: Optional[float] = None
    vega: Optional[float] = None
    oi: Optional[int] = None
    volume: Optional[int] = None
    bid_ask_spread_pct: Optional[float] = None
    factor_score: float
    confidence: Optional[float] = None
    is_calibrated: bool = False
    entry_conditions: str
    stop_loss: Optional[float] = None
    target: Optional[float] = None
    reward_risk: Optional[float] = None
    transaction_costs: float = 0.0
    estimated_slippage: float = 0.0
    max_loss: Optional[float] = None
    risk_approved: bool = False
    risk_rejection_reasons: list[str] = Field(default_factory=list)
    trade_invalidation: str
    reasons_for: list[str]
    reasons_against: list[str]
    execution_authorized: bool = False
