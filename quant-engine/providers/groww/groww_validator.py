from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


@dataclass
class ValidatedDataPoint:
    provider: str
    instrument: str
    exchange: str
    segment: str
    exchange_timestamp: Optional[str]
    receive_timestamp: str
    last_update_timestamp: str
    value: Any
    validation_status: str  # VALID | WARNING | INVALID | STALE | DUPLICATE | OUT_OF_ORDER
    data_age_seconds: float
    issues: list[str] = field(default_factory=list)


class GrowwDataValidator:
    """
    Phase 14 Data Accuracy and Reliability Engine for incoming Groww ticks,
    quotes, option chains, and historical candles.
    """

    def __init__(self, max_live_age_seconds: float = 90.0, max_delayed_age_seconds: float = 1200.0) -> None:
        self.max_live_age_seconds = max_live_age_seconds
        self.max_delayed_age_seconds = max_delayed_age_seconds
        self._last_tick_key_ts: dict[str, float] = {}
        self._last_tick_val: dict[str, tuple[float, float]] = {}  # (price, ts_sec)
        self._quality_logs: deque[dict[str, Any]] = deque(maxlen=500)
        self._stats = {
            "total_checked": 0,
            "valid": 0,
            "warnings": 0,
            "rejected": 0,
            "duplicates": 0,
            "out_of_order": 0,
            "crossed_bid_ask": 0,
            "stale": 0,
        }

    def _log_issue(
        self,
        severity: str,
        instrument: str,
        issue_type: str,
        message: str,
        observed: Optional[float] = None,
    ) -> None:
        self._quality_logs.appendleft(
            {
                "ts": datetime.now(IST).isoformat(),
                "provider": "groww",
                "severity": severity,
                "underlying_symbol": instrument,
                "issue_type": issue_type,
                "message": message,
                "observed_value": observed,
            }
        )

    @staticmethod
    def _is_finite_pos(v: Any) -> bool:
        try:
            f = float(v)
            return math.isfinite(f) and f > 0.0
        except (TypeError, ValueError):
            return False

    @staticmethod
    def _is_finite_nonneg(v: Any) -> bool:
        try:
            f = float(v)
            return math.isfinite(f) and f >= 0.0
        except (TypeError, ValueError):
            return False

    @staticmethod
    def parse_exchange_timestamp(raw_ts: Any) -> Optional[datetime]:
        if raw_ts is None or raw_ts == "":
            return None
        try:
            if isinstance(raw_ts, (int, float)):
                val = float(raw_ts)
                if val <= 0 or not math.isfinite(val):
                    return None
                # Handle milliseconds or seconds
                if val > 1e11:
                    val /= 1000.0
                return datetime.fromtimestamp(val, tz=IST)
            if isinstance(raw_ts, str):
                s = raw_ts.strip()
                if s.isdigit():
                    return GrowwDataValidator.parse_exchange_timestamp(int(s))
                dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                return dt.replace(tzinfo=IST) if dt.tzinfo is None else dt.astimezone(IST)
            if isinstance(raw_ts, datetime):
                return raw_ts.replace(tzinfo=IST) if raw_ts.tzinfo is None else raw_ts.astimezone(IST)
        except Exception:
            return None
        return None

    def classify_freshness(
        self,
        data_ts: Optional[datetime],
        now: Optional[datetime] = None,
        market_open: bool = True,
        is_historical_series: bool = False,
        feed_disconnected: bool = False,
    ) -> tuple[str, float]:
        ref = (now or datetime.now(IST)).astimezone(IST)
        if data_ts is None:
            return ("UNAVAILABLE", 0.0) if market_open else ("HISTORICAL", 0.0)
        age = max(0.0, (ref - data_ts).total_seconds())
        if feed_disconnected:
            return "STALE", round(age, 2)
        if is_historical_series:
            return ("HISTORICAL", round(age, 2))
        if not market_open:
            return ("STALE", round(age, 2)) if age > 86400 else ("HISTORICAL", round(age, 2))
        if age <= self.max_live_age_seconds:
            return "LIVE", round(age, 2)
        if age <= self.max_delayed_age_seconds:
            return "DELAYED", round(age, 2)
        return "STALE", round(age, 2)

    def validate_api_envelope(self, payload: Any, endpoint: str) -> tuple[bool, Optional[str]]:
        if not isinstance(payload, dict):
            self._log_issue("CRITICAL", endpoint, "INVALID_RESPONSE", "Expected dict response from Groww")
            return False, "Malformed non-JSON/non-object response from Groww."
        if payload.get("status") == "FAILURE":
            err = payload.get("error") or {}
            msg = err.get("displayMessage") or err.get("message") or "Groww API reported failure"
            self._log_issue("CRITICAL", endpoint, "API_FAILURE", str(msg))
            return False, str(msg)
        return True, None

    def validate_tick(
        self,
        *,
        instrument: str,
        exchange: str,
        segment: str,
        ltp: Any,
        exchange_timestamp: Any = None,
        bid: Any = None,
        ask: Any = None,
        prev_close: Any = None,
        market_open: bool = True,
        now: Optional[datetime] = None,
    ) -> ValidatedDataPoint:
        self._stats["total_checked"] += 1
        ref_now = (now or datetime.now(IST)).astimezone(IST)
        recv_iso = ref_now.isoformat()
        ex_dt = self.parse_exchange_timestamp(exchange_timestamp)
        issues: list[str] = []

        if not self._is_finite_pos(ltp):
            self._stats["rejected"] += 1
            self._log_issue("CRITICAL", instrument, "INVALID_PRICE", f"Invalid LTP={ltp}")
            return ValidatedDataPoint(
                provider="groww",
                instrument=instrument,
                exchange=exchange,
                segment=segment,
                exchange_timestamp=ex_dt.isoformat() if ex_dt else None,
                receive_timestamp=recv_iso,
                last_update_timestamp=recv_iso,
                value=None,
                validation_status="INVALID",
                data_age_seconds=0.0,
                issues=["Non-positive or NaN LTP rejected"],
            )

        price = float(ltp)
        key = f"{exchange}:{segment}:{instrument}"

        # Future clock skew check (> 30s in future rejected)
        if ex_dt is not None and (ex_dt - ref_now).total_seconds() > 30.0:
            self._stats["rejected"] += 1
            issues.append("Exchange timestamp is significantly ahead of current clock")
            self._log_issue("WARNING", instrument, "FUTURE_TIMESTAMP", issues[-1], price)
            return ValidatedDataPoint(
                provider="groww",
                instrument=instrument,
                exchange=exchange,
                segment=segment,
                exchange_timestamp=ex_dt.isoformat(),
                receive_timestamp=recv_iso,
                last_update_timestamp=ex_dt.isoformat(),
                value=price,
                validation_status="INVALID",
                data_age_seconds=0.0,
                issues=issues,
            )

        # Out-of-order & duplicate tick checks
        ex_sec = ex_dt.timestamp() if ex_dt else None
        if ex_sec is not None:
            prev_ts = self._last_tick_key_ts.get(key)
            prev_val = self._last_tick_val.get(key)
            if prev_ts is not None and ex_sec < prev_ts:
                self._stats["out_of_order"] += 1
                self._stats["rejected"] += 1
                msg = f"Out-of-order tick ({ex_sec:.3f} < {prev_ts:.3f})"
                self._log_issue("WARNING", instrument, "OUT_OF_ORDER_TICK", msg, price)
                return ValidatedDataPoint(
                    provider="groww",
                    instrument=instrument,
                    exchange=exchange,
                    segment=segment,
                    exchange_timestamp=ex_dt.isoformat() if ex_dt else None,
                    receive_timestamp=recv_iso,
                    last_update_timestamp=ex_dt.isoformat() if ex_dt else recv_iso,
                    value=price,
                    validation_status="OUT_OF_ORDER",
                    data_age_seconds=round(max(0.0, ref_now.timestamp() - ex_sec), 2),
                    issues=[msg],
                )
            if prev_val is not None and abs(prev_val[0] - price) < 1e-9 and abs(prev_val[1] - ex_sec) < 1e-6:
                self._stats["duplicates"] += 1
                issues.append("Duplicate tick price and timestamp")
                return ValidatedDataPoint(
                    provider="groww",
                    instrument=instrument,
                    exchange=exchange,
                    segment=segment,
                    exchange_timestamp=ex_dt.isoformat() if ex_dt else None,
                    receive_timestamp=recv_iso,
                    last_update_timestamp=ex_dt.isoformat() if ex_dt else recv_iso,
                    value=price,
                    validation_status="DUPLICATE",
                    data_age_seconds=round(max(0.0, ref_now.timestamp() - ex_sec), 2),
                    issues=issues,
                )
            self._last_tick_key_ts[key] = ex_sec
            self._last_tick_val[key] = (price, ex_sec)

        # Crossed bid/ask & extreme outlier checks
        if bid is not None and ask is not None:
            try:
                bf, af = float(bid), float(ask)
                if bf < 0 or af < 0 or (bf > 0 and af > 0 and bf > af):
                    self._stats["crossed_bid_ask"] += 1
                    self._stats["rejected"] += 1
                    msg = f"Crossed/negative bid-ask ({bf} / {af})"
                    self._log_issue("CRITICAL", instrument, "CROSSED_BID_ASK", msg, price)
                    return ValidatedDataPoint(
                        provider="groww",
                        instrument=instrument,
                        exchange=exchange,
                        segment=segment,
                        exchange_timestamp=ex_dt.isoformat() if ex_dt else None,
                        receive_timestamp=recv_iso,
                        last_update_timestamp=ex_dt.isoformat() if ex_dt else recv_iso,
                        value=price,
                        validation_status="INVALID",
                        data_age_seconds=round(max(0.0, ref_now.timestamp() - (ex_sec or ref_now.timestamp())), 2),
                        issues=[msg],
                    )
            except (TypeError, ValueError):
                issues.append("Malformed bid/ask types")

        if self._is_finite_pos(prev_close):
            pc = float(prev_close)
            move_pct = abs(price - pc) / pc * 100.0
            if segment == "CASH" and move_pct > 35.0:
                self._stats["warnings"] += 1
                issues.append(f"Large price move vs prev close ({move_pct:.1f}%)")
                self._log_issue("WARNING", instrument, "LARGE_MOVE", issues[-1], price)

        freshness, age_sec = self.classify_freshness(
            ex_dt or ref_now,
            now=ref_now,
            market_open=market_open,
        )
        if freshness == "STALE":
            self._stats["stale"] += 1
            issues.append(f"Stale data ({age_sec:.1f}s old)")
            status = "STALE"
        elif issues:
            self._stats["warnings"] += 1
            status = "WARNING"
        else:
            self._stats["valid"] += 1
            status = "VALID"

        return ValidatedDataPoint(
            provider="groww",
            instrument=instrument,
            exchange=exchange,
            segment=segment,
            exchange_timestamp=ex_dt.isoformat() if ex_dt else None,
            receive_timestamp=recv_iso,
            last_update_timestamp=(ex_dt or ref_now).isoformat(),
            value=price,
            validation_status=status,
            data_age_seconds=age_sec,
            issues=issues,
        )

    def get_quality_summary(self) -> dict[str, Any]:
        total = max(1, self._stats["total_checked"])
        return {
            **self._stats,
            "valid_rate_pct": round((self._stats["valid"] / total) * 100.0, 2),
            "recent_logs": list(self._quality_logs)[:25],
        }
