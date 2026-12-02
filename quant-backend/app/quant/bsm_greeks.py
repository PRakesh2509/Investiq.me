from __future__ import annotations

import math
from datetime import date, datetime
from typing import Optional
from zoneinfo import ZoneInfo

import numpy as np
from scipy.stats import norm

from app.models.schemas import BsmGreeksResult, OptionContractQuote, OptionType

IST = ZoneInfo("Asia/Kolkata")
MODEL_VERSION = "BSM_DIV_v1.2"


def compute_time_to_expiry_years(expiry: date, now: Optional[datetime] = None) -> float:
    ref = (now or datetime.now(IST)).astimezone(IST)
    expiry_dt = datetime(expiry.year, expiry.month, expiry.day, 15, 30, 0, tzinfo=IST)
    diff_sec = (expiry_dt - ref).total_seconds()
    return max(0.0, diff_sec / (365.0 * 86400.0))


def bsm_price_and_greeks(
    S: float,
    K: float,
    T: float,
    r: float,
    q: float,
    sigma: float,
    option_type: OptionType,
    pricing_model: str = "BSM_DIVIDEND",
    futures_price: Optional[float] = None,
    dte_basis: int = 365,
) -> dict[str, float]:
    """
    InvestIQ Proprietary Generalized BSM / Black-76 European option equations:
      - BSM_DIVIDEND: carry b = r - q on Spot S
      - BLACK_76_FUTURES: carry b = 0 on Futures/Forward F
      d1 = [ln(X/K) + (b + 0.5 * sigma^2) * T] / (sigma * sqrt(T))
      d2 = d1 - sigma * sqrt(T)

    Unit conventions (INR):
      - delta: dPrice / dX
      - gamma: d2Price / dX2
      - theta: dPrice / dDay (annual theta / dte_basis)
      - vega : dPrice / d(1% IV) (annual vega / 100)
      - rho  : dPrice / d(1% rate) (annual rho / 100)
      - vanna: dDelta / d(1% IV)
      - charm: -dDelta / dT / dte_basis (daily delta decay)
      - volga: dVega(1%) / d(1% IV)
    """
    if S <= 0 or K <= 0 or sigma <= 0 or T <= 0:
        raise ValueError("Invalid BSM inputs: S, K, sigma, T must be strictly positive")

    basis = 252 if dte_basis == 252 else 365
    X = futures_price if (pricing_model == "BLACK_76_FUTURES" and futures_price and futures_price > 0) else (
        S * math.exp((r - q) * T) if pricing_model == "BLACK_76_FUTURES" else S
    )
    carry = 0.0 if pricing_model == "BLACK_76_FUTURES" else (r - q)
    exp_b_minus_rt = math.exp(-r * T) if pricing_model == "BLACK_76_FUTURES" else math.exp(-q * T)
    exp_rt = math.exp(-r * T)

    sqrt_t = math.sqrt(T)
    vol_sqrt_t = sigma * sqrt_t
    d1 = (math.log(X / K) + (carry + 0.5 * sigma * sigma) * T) / vol_sqrt_t
    d2 = d1 - vol_sqrt_t

    n_d1 = float(norm.cdf(d1))
    n_d2 = float(norm.cdf(d2))
    n_neg_d1 = float(norm.cdf(-d1))
    n_neg_d2 = float(norm.cdf(-d2))
    pdf_d1 = float(norm.pdf(d1))
    common_d1_t = (2.0 * carry * T - d2 * vol_sqrt_t) / (2.0 * T * vol_sqrt_t)

    if option_type == OptionType.CE:
        price = X * exp_b_minus_rt * n_d1 - K * exp_rt * n_d2
        delta = exp_b_minus_rt * n_d1
        theta_annual = (
            -(X * exp_b_minus_rt * pdf_d1 * sigma) / (2.0 * sqrt_t)
            - (carry - r) * X * exp_b_minus_rt * n_d1
            - r * K * exp_rt * n_d2
        )
        rho_annual = (-T * price) if pricing_model == "BLACK_76_FUTURES" else (K * T * exp_rt * n_d2)
        charm_raw_t = (carry - r) * exp_b_minus_rt * n_d1 + exp_b_minus_rt * pdf_d1 * common_d1_t
    else:
        price = K * exp_rt * n_neg_d2 - X * exp_b_minus_rt * n_neg_d1
        delta = -exp_b_minus_rt * n_neg_d1
        theta_annual = (
            -(X * exp_b_minus_rt * pdf_d1 * sigma) / (2.0 * sqrt_t)
            + (carry - r) * X * exp_b_minus_rt * n_neg_d1
            + r * K * exp_rt * n_neg_d2
        )
        rho_annual = (-T * price) if pricing_model == "BLACK_76_FUTURES" else (-K * T * exp_rt * n_neg_d2)
        charm_raw_t = -(carry - r) * exp_b_minus_rt * n_neg_d1 + exp_b_minus_rt * pdf_d1 * common_d1_t

    gamma = (exp_b_minus_rt * pdf_d1) / (X * vol_sqrt_t)
    vega_unit = X * exp_b_minus_rt * pdf_d1 * sqrt_t
    vega_pct = vega_unit / 100.0
    vanna_pct = (-(exp_b_minus_rt * pdf_d1 * d2) / sigma) * 0.01
    volga_pct = (vega_pct * d1 * d2) / (100.0 * sigma)
    charm_day = -charm_raw_t / float(basis)

    return {
        "price": float(max(0.0, price)),
        "delta": float(delta),
        "gamma": float(gamma),
        "theta": float(theta_annual / float(basis)),
        "vega": float(vega_pct),
        "rho": float(rho_annual / 100.0),
        "vanna": float(vanna_pct),
        "charm": float(charm_day),
        "volga": float(volga_pct),
    }


def solve_implied_volatility(
    market_price: float,
    S: float,
    K: float,
    T: float,
    r: float,
    q: float,
    option_type: OptionType,
    tol: float = 1e-5,
    max_iter: int = 50,
    min_vol: float = 1e-4,
    max_vol: float = 5.0,
) -> tuple[Optional[float], bool, str, list[str]]:
    """
    Hybrid Newton-Raphson with guaranteed bracketed bisection fallback.
    Returns: (sigma_decimal, converged, solver_method, warnings)
    """
    flags: list[str] = []
    if S <= 0 or K <= 0 or market_price <= 0:
        return None, False, "INVALID_INPUT", ["NON_POSITIVE_INPUT"]
    if T < 1e-5:
        flags.append("NEAR_EXPIRY_INSTABILITY")
        return None, False, "SKIPPED_NEAR_EXPIRY", flags

    exp_qt = math.exp(-q * T)
    exp_rt = math.exp(-r * T)
    if option_type == OptionType.CE:
        lower_bound = max(0.0, S * exp_qt - K * exp_rt)
        upper_bound = S * exp_qt
    else:
        lower_bound = max(0.0, K * exp_rt - S * exp_qt)
        upper_bound = K * exp_rt

    if market_price < lower_bound - 1e-4:
        return None, False, "ARBITRAGE_VIOLATION_BELOW_LOWER_BOUND", ["BELOW_LOWER_BOUND"]
    if market_price > upper_bound:
        return None, False, "ARBITRAGE_VIOLATION_ABOVE_UPPER_BOUND", ["ABOVE_UPPER_BOUND"]

    low, high = min_vol, max_vol
    sigma = 0.20
    method = "NEWTON_RAPHSON"

    for _ in range(max_iter):
        res = bsm_price_and_greeks(S, K, T, r, q, sigma, option_type)
        diff = res["price"] - market_price
        if abs(diff) < tol:
            return sigma, True, method, flags

        if diff > 0:
            high = sigma
        else:
            low = sigma

        vega_decimal = res["vega"] * 100.0
        if vega_decimal > 1e-4:
            candidate = sigma - diff / vega_decimal
            if low < candidate < high:
                sigma = candidate
                continue

        method = "BISECTION_FALLBACK"
        sigma = 0.5 * (low + high)
        if (high - low) < tol:
            return sigma, True, method, flags

    return None, False, "NON_CONVERGENCE", ["SOLVER_MAX_ITER_EXCEEDED"]


class IndependentGreeksEngine:
    """
    Evaluates option contracts using BSM with full liquidity and market-quality validation.
    """

    def evaluate_contract(
        self,
        contract: OptionContractQuote,
        spot_price: float,
        r: float = 0.068,
        q: float = 0.012,
        now: Optional[datetime] = None,
    ) -> BsmGreeksResult:
        T = compute_time_to_expiry_years(contract.expiry_date, now)
        flags: list[str] = []

        if spot_price <= 0 or contract.strike_price <= 0:
            flags.append("INVALID_SPOT_OR_STRIKE")
            return BsmGreeksResult(
                strike_price=contract.strike_price,
                option_type=contract.option_type,
                expiry_date=contract.expiry_date,
                spot_price=spot_price,
                time_to_expiry_years=T,
                risk_free_rate=r,
                dividend_yield=q,
                quality_flags=flags,
            )

        intrinsic = (
            max(0.0, spot_price - contract.strike_price)
            if contract.option_type == OptionType.CE
            else max(0.0, contract.strike_price - spot_price)
        )

        # Market microstructure checks
        mark_price = contract.ltp
        if contract.bid is not None and contract.ask is not None:
            if contract.bid == 0:
                flags.append("ZERO_BID")
            if contract.ask > 0 and contract.bid > contract.ask:
                flags.append("CROSSED_MARKET")
            elif contract.bid > 0 and contract.ask > 0:
                mid = 0.5 * (contract.bid + contract.ask)
                spread_pct = ((contract.ask - contract.bid) / mid) * 100.0 if mid > 0 else 0.0
                if spread_pct > 15.0:
                    flags.append("WIDE_BID_ASK_SPREAD")
                mark_price = mid

        if contract.volume == 0 and contract.oi < 100:
            flags.append("ILLIQUID_CONTRACT")

        if mark_price <= 0:
            flags.append("INVALID_PREMIUM")
            return BsmGreeksResult(
                strike_price=contract.strike_price,
                option_type=contract.option_type,
                expiry_date=contract.expiry_date,
                spot_price=spot_price,
                time_to_expiry_years=T,
                risk_free_rate=r,
                dividend_yield=q,
                market_price=mark_price,
                intrinsic_value=round(intrinsic, 4),
                time_value=0.0,
                quality_flags=flags,
            )

        if "CROSSED_MARKET" in flags:
            return BsmGreeksResult(
                strike_price=contract.strike_price,
                option_type=contract.option_type,
                expiry_date=contract.expiry_date,
                spot_price=spot_price,
                time_to_expiry_years=T,
                risk_free_rate=r,
                dividend_yield=q,
                market_price=mark_price,
                intrinsic_value=round(intrinsic, 4),
                time_value=round(max(0.0, mark_price - intrinsic), 4),
                quality_flags=flags,
                solver_method="REJECTED_CROSSED_MARKET",
            )

        sigma, converged, method, iv_flags = solve_implied_volatility(
            market_price=mark_price,
            S=spot_price,
            K=contract.strike_price,
            T=T,
            r=r,
            q=q,
            option_type=contract.option_type,
        )
        flags.extend(iv_flags)

        if not converged or sigma is None:
            return BsmGreeksResult(
                strike_price=contract.strike_price,
                option_type=contract.option_type,
                expiry_date=contract.expiry_date,
                spot_price=spot_price,
                time_to_expiry_years=T,
                risk_free_rate=r,
                dividend_yield=q,
                market_price=round(mark_price, 4),
                intrinsic_value=round(intrinsic, 4),
                time_value=round(max(0.0, mark_price - intrinsic), 4),
                solver_converged=False,
                solver_method=method,
                quality_flags=flags,
                model_version=MODEL_VERSION,
            )

        greeks = bsm_price_and_greeks(spot_price, contract.strike_price, T, r, q, sigma, contract.option_type)
        pricing_err = abs(greeks["price"] - mark_price)

        return BsmGreeksResult(
            strike_price=contract.strike_price,
            option_type=contract.option_type,
            expiry_date=contract.expiry_date,
            spot_price=spot_price,
            time_to_expiry_years=T,
            risk_free_rate=r,
            dividend_yield=q,
            market_price=round(mark_price, 4),
            theoretical_price=round(greeks["price"], 4),
            pricing_error=round(pricing_err, 6),
            implied_volatility=round(sigma * 100.0, 4),
            delta=round(greeks["delta"], 5),
            gamma=round(greeks["gamma"], 6),
            theta=round(greeks["theta"], 4),
            vega=round(greeks["vega"], 4),
            rho=round(greeks["rho"], 5),
            intrinsic_value=round(intrinsic, 4),
            time_value=round(max(0.0, mark_price - intrinsic), 4),
            solver_converged=True,
            solver_method=method,
            quality_flags=flags,
            model_version=MODEL_VERSION,
        )

    def evaluate_chain(
        self,
        contracts: list[OptionContractQuote],
        spot_price: float,
        r: float = 0.068,
        q: float = 0.012,
        now: Optional[datetime] = None,
    ) -> list[BsmGreeksResult]:
        return [self.evaluate_contract(c, spot_price, r=r, q=q, now=now) for c in contracts]
