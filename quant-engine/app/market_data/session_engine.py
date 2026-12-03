from __future__ import annotations

from datetime import date, datetime, time
from typing import Optional
from zoneinfo import ZoneInfo

from app.models.schemas import MarketSessionPhase

IST = ZoneInfo("Asia/Kolkata")

# Official NSE Holidays (2026) — synchronized with TS TradingSessionService
NSE_HOLIDAYS: dict[date, str] = {
    date(2026, 1, 26): "Republic Day",
    date(2026, 3, 3): "Holi",
    date(2026, 3, 26): "Shri Ram Navami",
    date(2026, 3, 31): "Shri Mahavir Jayanti",
    date(2026, 4, 3): "Good Friday",
    date(2026, 4, 14): "Dr. Baba Saheb Ambedkar Jayanti",
    date(2026, 5, 1): "Maharashtra Day",
    date(2026, 5, 28): "Bakri Id",
    date(2026, 6, 26): "Muharram",
    date(2026, 9, 14): "Ganesh Chaturthi",
    date(2026, 10, 2): "Mahatma Gandhi Jayanti",
    date(2026, 10, 20): "Dussehra",
    date(2026, 11, 10): "Diwali Balipratipada",
    date(2026, 11, 24): "Gurunanak Jayanti",
    date(2026, 12, 25): "Christmas",
}

# Special NSE sessions (e.g. Muhurat Trading or Budget Day Saturday special session)
SPECIAL_SESSIONS: dict[date, tuple[time, time, str]] = {
    date(2026, 11, 8): (time(18, 15), time(19, 15), "Diwali Laxmi Pujan Muhurat Trading"),
}


class MarketSessionEngine:
    """
    Evaluates NSE market session state in Asia/Kolkata (IST),
    including pre-market (08:45-09:15), regular (09:15-15:30), post-close (15:30+),
    official holidays, weekends, and special Muhurat / weekend trading sessions.
    """

    def get_phase(self, dt: Optional[datetime] = None) -> tuple[MarketSessionPhase, str]:
        now = (dt or datetime.now(IST)).astimezone(IST)
        today = now.date()
        cur_time = now.time()

        if today in SPECIAL_SESSIONS:
            open_t, close_t, label = SPECIAL_SESSIONS[today]
            if open_t <= cur_time <= close_t:
                return MarketSessionPhase.SPECIAL_SESSION, f"{label} ACTIVE"
            if cur_time < open_t:
                return MarketSessionPhase.PRE_MARKET, f"Pre-Session ({label})"
            return MarketSessionPhase.POST_CLOSE, f"{label} Ended"

        if today in NSE_HOLIDAYS:
            return MarketSessionPhase.CLOSED_HOLIDAY, f"NSE Holiday: {NSE_HOLIDAYS[today]}"

        if now.weekday() >= 5:
            return MarketSessionPhase.CLOSED_WEEKEND, "Weekend Market Closed"

        if time(8, 30) <= cur_time < time(9, 0):
            return MarketSessionPhase.PRE_MARKET, "Pre-Market Preparation (08:30-09:00 IST)"
        if time(9, 0) <= cur_time < time(9, 15):
            return MarketSessionPhase.MARKET_OPEN_AUCTION, "NSE Pre-Open Call Auction (09:00-09:15 IST)"
        if time(9, 15) <= cur_time <= time(15, 30):
            return MarketSessionPhase.REGULAR_SESSION, "NSE Live Derivatives Session (09:15-15:30 IST)"
        return MarketSessionPhase.POST_CLOSE, "Post-Close EOD Processing"

    def is_live_processing_active(self, dt: Optional[datetime] = None) -> bool:
        phase, _ = self.get_phase(dt)
        return phase in (MarketSessionPhase.REGULAR_SESSION, MarketSessionPhase.SPECIAL_SESSION)

    def should_prepare_premarket(self, dt: Optional[datetime] = None) -> bool:
        phase, _ = self.get_phase(dt)
        return phase in (MarketSessionPhase.PRE_MARKET, MarketSessionPhase.MARKET_OPEN_AUCTION)
