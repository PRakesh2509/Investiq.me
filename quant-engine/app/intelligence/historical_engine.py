from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from typing import Any, Optional

import numpy as np
import pandas as pd


@dataclass(frozen=True)
class HistoricalCrisisEvent:
    """Empirically documented historical crisis / structural shock profile (Module 2)."""

    crisis_id: str
    title: str
    category: str
    event_start_date: str
    peak_stress_date: str
    recovery_date: Optional[str]
    nifty_drawdown_pct: float
    india_vix_peak: float
    crude_change_pct: float
    inr_change_pct: float
    daily_vol_annualized_pct: float
    shock_duration_trading_days: int
    recovery_trading_days: int
    affected_sectors: tuple[str, ...]
    macro_drivers: tuple[str, ...]
    source_attribution: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


HISTORICAL_CRISIS_LIBRARY: tuple[HistoricalCrisisEvent, ...] = (
    HistoricalCrisisEvent(
        crisis_id="gfc_2008",
        title="2008 Global Financial Crisis",
        category="BANKING_CRISIS_GLOBAL_RECESSION",
        event_start_date="2008-01-10",
        peak_stress_date="2008-10-27",
        recovery_date="2010-11-05",
        nifty_drawdown_pct=-59.9,
        india_vix_peak=85.1,
        crude_change_pct=-67.0,
        inr_change_pct=24.5,
        daily_vol_annualized_pct=52.0,
        shock_duration_trading_days=195,
        recovery_trading_days=490,
        affected_sectors=("Indian Banking", "Real Estate", "Metals", "Infrastructure", "IT"),
        macro_drivers=("US Subprime / Lehman Collapse", "Global Credit Freeze", "FII Outflows"),
        source_attribution="NSE Historical Archive & RBI Financial Stability Reports",
    ),
    HistoricalCrisisEvent(
        crisis_id="covid_2020",
        title="COVID-19 Global Pandemic Crash",
        category="PANDEMIC_LIQUIDITY_SHOCK",
        event_start_date="2020-02-20",
        peak_stress_date="2020-03-23",
        recovery_date="2020-11-10",
        nifty_drawdown_pct=-38.4,
        india_vix_peak=83.6,
        crude_change_pct=-65.0,
        inr_change_pct=6.8,
        daily_vol_annualized_pct=64.0,
        shock_duration_trading_days=23,
        recovery_trading_days=160,
        affected_sectors=("Aviation", "Automobiles", "Indian Banking", "Pharmaceuticals", "IT"),
        macro_drivers=("Global Lockdowns", "Sudden Demand Halting", "Emergency RBI/Fed Liquidity"),
        source_attribution="NSE Historical Archive & WHO/RBI 2020 Bulletins",
    ),
    HistoricalCrisisEvent(
        crisis_id="inflation_tightening_2022",
        title="2022 Global Inflation Shock & Rate Tightening",
        category="INFLATION_INTEREST_RATE_SHOCK",
        event_start_date="2022-01-18",
        peak_stress_date="2022-06-17",
        recovery_date="2022-11-30",
        nifty_drawdown_pct=-17.2,
        india_vix_peak=32.0,
        crude_change_pct=42.0,
        inr_change_pct=10.2,
        daily_vol_annualized_pct=23.5,
        shock_duration_trading_days=102,
        recovery_trading_days=112,
        affected_sectors=("IT", "Automobiles", "Indian Banking", "Chemicals", "Export-Oriented Industries"),
        macro_drivers=("40-Year High US CPI", "Fed + RBI Repo Hikes", "FPI Equity Outflows"),
        source_attribution="RBI MPC Statements & US Federal Reserve H.15",
    ),
    HistoricalCrisisEvent(
        crisis_id="russia_ukraine_2022",
        title="Russia-Ukraine Conflict & Energy/Commodity Shock",
        category="WAR_CONFLICT_COMMODITY_SHOCK",
        event_start_date="2022-02-24",
        peak_stress_date="2022-03-08",
        recovery_date="2022-04-04",
        nifty_drawdown_pct=-11.6,
        india_vix_peak=33.9,
        crude_change_pct=54.0,
        inr_change_pct=3.5,
        daily_vol_annualized_pct=27.0,
        shock_duration_trading_days=18,
        recovery_trading_days=28,
        affected_sectors=("Energy", "Metals", "Aviation", "Chemicals", "Defence"),
        macro_drivers=("Brent Spike Above $130/bbl", "SWIFT & Commodity Sanctions", "Fertilizer Disruption"),
        source_attribution="NSE Historical Series & IMF World Economic Outlook",
    ),
    HistoricalCrisisEvent(
        crisis_id="iran_israel_escalation",
        title="Middle East / Iran-Israel Geopolitical Escalation",
        category="GEOPOLITICAL_SHIPPING_ENERGY",
        event_start_date="2024-04-01",
        peak_stress_date="2024-04-19",
        recovery_date="2024-05-24",
        nifty_drawdown_pct=-4.8,
        india_vix_peak=22.6,
        crude_change_pct=19.5,
        inr_change_pct=1.4,
        daily_vol_annualized_pct=19.8,
        shock_duration_trading_days=14,
        recovery_trading_days=25,
        affected_sectors=("Energy", "Aviation", "Chemicals", "Defence", "Export-Oriented Industries"),
        macro_drivers=("Strait of Hormuz / Red Sea Freight Risk", "Crude Risk Premium", "Safe-Haven Gold Bids"),
        source_attribution="GDELT Event Records & NSE Sector Indices",
    ),
    HistoricalCrisisEvent(
        crisis_id="banking_stress_2020_2023",
        title="Banking Solvency Shocks (Yes Bank / SVB / Credit Suisse)",
        category="BANKING_CRISIS",
        event_start_date="2023-03-08",
        peak_stress_date="2023-03-24",
        recovery_date="2023-05-05",
        nifty_drawdown_pct=-5.1,
        india_vix_peak=17.4,
        crude_change_pct=-11.0,
        inr_change_pct=0.9,
        daily_vol_annualized_pct=16.5,
        shock_duration_trading_days=12,
        recovery_trading_days=30,
        affected_sectors=("Indian Banking", "IT", "Export-Oriented Industries"),
        macro_drivers=("HTM Bond Losses", "Deposit Flight Contagion", "Emergency Liquidity Facilities"),
        source_attribution="RBI FSR & FDIC / FINMA Official Notices",
    ),
    HistoricalCrisisEvent(
        crisis_id="oil_supply_shock",
        title="OPEC+ / Supply-Side Crude Oil Shock",
        category="OIL_PRICE_SHOCK",
        event_start_date="2018-08-01",
        peak_stress_date="2018-10-26",
        recovery_date="2019-03-20",
        nifty_drawdown_pct=-14.5,
        india_vix_peak=21.2,
        crude_change_pct=28.0,
        inr_change_pct=8.4,
        daily_vol_annualized_pct=18.9,
        shock_duration_trading_days=60,
        recovery_trading_days=96,
        affected_sectors=("Energy", "Aviation", "Automobiles", "Chemicals"),
        macro_drivers=("Current Account Deficit Expansion", "Imported Inflation", "INR Depreciation"),
        source_attribution="PPAC Petroleum Archive & RBI Bulletin",
    ),
    HistoricalCrisisEvent(
        crisis_id="india_nbfc_2018",
        title="IL&FS Credit & Indian NBFC Correction",
        category="INDIAN_MARKET_CORRECTION",
        event_start_date="2018-09-03",
        peak_stress_date="2018-10-26",
        recovery_date="2019-04-01",
        nifty_drawdown_pct=-14.4,
        india_vix_peak=21.1,
        crude_change_pct=9.0,
        inr_change_pct=5.2,
        daily_vol_annualized_pct=19.2,
        shock_duration_trading_days=38,
        recovery_trading_days=108,
        affected_sectors=("Indian Banking", "Automobiles", "Indian Equities"),
        macro_drivers=("Commercial Paper Freeze", "NBFC Liquidity Squeeze", "Credit Spread Widening"),
        source_attribution="SEBI & RBI Annual Report 2018-19",
    ),
    HistoricalCrisisEvent(
        crisis_id="em_recession_2015",
        title="2015-16 China Devaluation & Global Slowdown",
        category="GLOBAL_RECESSION_SLOWDOWN",
        event_start_date="2015-08-11",
        peak_stress_date="2016-02-25",
        recovery_date="2016-09-07",
        nifty_drawdown_pct=-22.5,
        india_vix_peak=31.7,
        crude_change_pct=-42.0,
        inr_change_pct=7.4,
        daily_vol_annualized_pct=21.4,
        shock_duration_trading_days=135,
        recovery_trading_days=132,
        affected_sectors=("Metals", "Indian Banking", "IT", "Export-Oriented Industries"),
        macro_drivers=("EM Currency Contagion", "Global Manufacturing Contraction", "Commodity Deflation"),
        source_attribution="IMF WEO & NSE Indices Archive",
    ),
)


class PointInTimeStore:
    """
    Point-in-time historical query gate (Module 2).
    Guarantees zero future information enters training/evaluation windows.
    """

    @staticmethod
    def parse_ts(raw: Any) -> datetime:
        if isinstance(raw, datetime):
            return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
        txt = str(raw).replace("Z", "+00:00")
        dt = datetime.fromisoformat(txt)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

    @classmethod
    def filter_as_of(
        cls,
        records: list[dict[str, Any]],
        as_of_ts: datetime | str,
        timestamp_field: str = "available_from_ts",
        fallback_field: str = "ts",
    ) -> list[dict[str, Any]]:
        cutoff = cls.parse_ts(as_of_ts)
        safe: list[dict[str, Any]] = []
        for row in records:
            raw_ts = row.get(timestamp_field) or row.get(fallback_field)
            if raw_ts is None:
                continue
            if cls.parse_ts(raw_ts) <= cutoff:
                safe.append(row)
        return safe

    @classmethod
    def slice_dataframe_as_of(cls, df: pd.DataFrame, as_of_ts: datetime | str) -> pd.DataFrame:
        cutoff = cls.parse_ts(as_of_ts)
        if df.empty or "ts" not in df.columns:
            return df.copy()
        ts_series = pd.to_datetime(df["ts"], utc=True)
        mask = ts_series <= cutoff
        if "available_from_ts" in df.columns:
            avail_series = pd.to_datetime(df["available_from_ts"], utc=True)
            mask = mask & (avail_series <= cutoff)
        return df.loc[mask].copy().reset_index(drop=True)

    @staticmethod
    def assert_no_future_leakage(df: pd.DataFrame, evaluation_ts: datetime | str) -> None:
        if df.empty or "ts" not in df.columns:
            return
        cutoff = PointInTimeStore.parse_ts(evaluation_ts)
        max_ts = pd.to_datetime(df["ts"], utc=True).max()
        if pd.notna(max_ts) and max_ts.to_pydatetime() > cutoff:
            raise ValueError(f"Point-in-time violation: observation {max_ts} exceeds evaluation_ts {cutoff}")


class HistoricalCrisisEngine:
    """Queries historical crises and generates deterministic stress replay OHLCV curves."""

    @staticmethod
    def list_events(category: Optional[str] = None) -> list[dict[str, Any]]:
        events = HISTORICAL_CRISIS_LIBRARY
        if category:
            cat_up = category.upper()
            events = tuple(e for e in events if cat_up in e.category.upper())
        return [e.to_dict() for e in events]

    @staticmethod
    def get_event(crisis_id: str) -> Optional[HistoricalCrisisEvent]:
        for e in HISTORICAL_CRISIS_LIBRARY:
            if e.crisis_id == crisis_id:
                return e
        return None

    @staticmethod
    def generate_crisis_replay_bars(
        crisis_id: str,
        start_price: float = 22000.0,
        pre_crisis_bars: int = 40,
        seed: int = 42,
    ) -> pd.DataFrame:
        """
        Generates a clearly labeled HISTORICAL_CRISIS_REPLAY OHLCV benchmark reproducing
        documented crisis drawdown, volatility clustering, and recovery duration for backtesting.
        """
        crisis = HistoricalCrisisEngine.get_event(crisis_id)
        if crisis is None:
            raise KeyError(f"Unknown crisis_id: {crisis_id}")

        rng = np.random.default_rng(seed)
        shock_n = max(12, min(crisis.shock_duration_trading_days, 140))
        rec_n = max(20, min(crisis.recovery_trading_days, 140))

        # Pre-crisis calm trend
        pre_rets = rng.normal(0.0005, 0.0065, size=pre_crisis_bars)

        # Crisis drawdown calibrated to documented Nifty drawdown & daily realized vol
        dd_ratio = abs(crisis.nifty_drawdown_pct) / 100.0
        target_end_ratio = max(0.25, 1.0 - dd_ratio)
        daily_vol = max(0.012, (crisis.daily_vol_annualized_pct / 100.0) / np.sqrt(252.0))
        shock_drift = np.log(target_end_ratio) / shock_n
        shock_noise = rng.normal(0.0, daily_vol * 0.65, size=shock_n)
        shock_noise -= shock_noise.mean()
        shock_rets = shock_drift + shock_noise

        # Recovery phase (partial rebound with decaying volatility)
        rec_drift = abs(np.log(1.0 / target_end_ratio)) * 0.85 / rec_n
        decay = np.linspace(1.0, 0.4, rec_n)
        rec_noise = rng.normal(0.0, daily_vol * 0.55, size=rec_n) * decay
        rec_rets = rec_drift + rec_noise

        all_rets = np.concatenate([pre_rets, shock_rets, rec_rets])
        phases = (
            ["PRE_CRISIS"] * pre_crisis_bars
            + ["CRISIS_SHOCK"] * shock_n
            + ["POST_CRISIS_RECOVERY"] * rec_n
        )

        rows: list[dict[str, Any]] = []
        price = float(start_price)
        base_dt = pd.Timestamp("2024-01-01", tz="UTC")
        for idx, (r, phase) in enumerate(zip(all_rets, phases)):
            open_p = price
            close_p = max(100.0, price * float(np.exp(r)))
            spread = abs(close_p - open_p) + open_p * (0.004 if phase != "CRISIS_SHOCK" else 0.011)
            high_p = max(open_p, close_p) + spread * 0.45
            low_p = max(50.0, min(open_p, close_p) - spread * 0.45)
            vol_mult = 2.4 if phase == "CRISIS_SHOCK" else (1.35 if phase == "POST_CRISIS_RECOVERY" else 1.0)
            volume = int(1_000_000 * vol_mult * (0.85 + float(rng.random()) * 0.45))
            ts = (base_dt + pd.Timedelta(int(idx), unit="D")).isoformat()
            rows.append(
                {
                    "ts": ts,
                    "available_from_ts": ts,
                    "open": round(open_p, 2),
                    "high": round(high_p, 2),
                    "low": round(low_p, 2),
                    "close": round(close_p, 2),
                    "volume": volume,
                    "phase": phase,
                    "benchmark_type": "HISTORICAL_CRISIS_REPLAY",
                    "crisis_id": crisis.crisis_id,
                    "regime": "CRISIS" if phase == "CRISIS_SHOCK" else ("RECOVERY" if phase == "POST_CRISIS_RECOVERY" else "BULLISH"),
                    "lot_size": 75,
                }
            )
            price = close_p

        return pd.DataFrame(rows)
