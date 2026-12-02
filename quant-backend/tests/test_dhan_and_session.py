from __future__ import annotations

import struct
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.config import Settings
from app.market_data.dhan_adapter import DhanMarketDataAdapter
from app.market_data.dhan_websocket import DhanWebSocketFeed, decode_dhan_binary_packet
from app.market_data.session_engine import MarketSessionEngine
from app.models.schemas import MarketSessionPhase

IST = ZoneInfo("Asia/Kolkata")


def test_scrip_master_csv_parser():
    csv_sample = (
        "SEM_SMST_SECURITY_ID,SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_LOT_UNITS,SEM_TICK_SIZE,SEM_STRIKE_PRICE,SEM_OPTION_TYPE,SEM_EXPIRY_DATE\n"
        "55001,NSE,D,OPTIDX,NIFTY-Dec2026-24500-CE,NIFTY,75,0.05,24500,CE,2026-12-10 14:30:00\n"
        "55002,NSE,D,FUTIDX,NIFTY-Dec2026-FUT,NIFTY,75,0.05,,XX,2026-12-31 14:30:00\n"
    )
    adapter = DhanMarketDataAdapter(Settings(DHAN_CLIENT_ID="", DHAN_ACCESS_TOKEN=""))
    count = adapter.parse_scrip_master_csv(csv_sample)
    assert count == 2
    assert 55001 in adapter.instruments_by_id
    assert len(adapter.options_by_underlying["NIFTY"]) == 1
    assert len(adapter.futures_by_underlying["NIFTY"]) == 1
    assert adapter.options_by_underlying["NIFTY"][0].lot_size == 75


@pytest.mark.asyncio
async def test_binary_websocket_packet_decoding():
    adapter = DhanMarketDataAdapter(Settings(DHAN_CLIENT_ID="c", DHAN_ACCESS_TOKEN="t"))
    ws = DhanWebSocketFeed(adapter.settings)

    # 1. Ticker packet (resp_code=2, seg=0 IDX_I, sec_id=13, ltp=24650.5, ltt=1700000000)
    header = struct.pack("<BHBI", 2, 16, 0, 13)
    body = struct.pack("<fI", 24650.5, 1700000000)
    decoded = decode_dhan_binary_packet(header + body)
    assert decoded is not None
    assert decoded["type"] == "TICKER"
    assert decoded["security_id"] == 13
    assert abs(decoded["ltp"] - 24650.5) < 0.01

    tick = await ws.process_binary_frame(header + body)
    assert tick is not None
    assert 13 in ws.latest_ticks
    assert abs(ws.latest_ticks[13].ltp - 24650.5) < 0.01

    # 2. OI packet (resp_code=5, seg=2 NSE_FNO, sec_id=55001, oi=123456)
    oi_pkt = struct.pack("<BHBI", 5, 12, 2, 55001) + struct.pack("<I", 123456)
    tick_oi = await ws.process_binary_frame(oi_pkt)
    assert tick_oi is not None
    assert ws.latest_ticks[55001].oi == 123456

    # 3. Disconnect frame (resp_code=50)
    disc_pkt = struct.pack("<BHBI", 50, 10, 0, 13) + struct.pack("<H", 805)
    disc_res = await ws.process_binary_frame(disc_pkt)
    assert disc_res is None


def test_session_engine_calendar_and_hours():
    eng = MarketSessionEngine()
    # Tuesday 2026-12-01 10:15 IST -> Regular Session
    p1, _ = eng.get_phase(datetime(2026, 12, 1, 10, 15, tzinfo=IST))
    assert p1 == MarketSessionPhase.REGULAR_SESSION
    assert eng.is_live_processing_active(datetime(2026, 12, 1, 10, 15, tzinfo=IST)) is True

    # Tuesday 2026-12-01 08:40 IST -> Pre-Market
    p2, _ = eng.get_phase(datetime(2026, 12, 1, 8, 40, tzinfo=IST))
    assert p2 == MarketSessionPhase.PRE_MARKET
    assert eng.should_prepare_premarket(datetime(2026, 12, 1, 8, 40, tzinfo=IST)) is True

    # Christmas Holiday 2026-12-25 -> Closed Holiday
    p3, _ = eng.get_phase(datetime(2026, 12, 25, 11, 0, tzinfo=IST))
    assert p3 == MarketSessionPhase.CLOSED_HOLIDAY

    # Saturday 2026-12-05 -> Closed Weekend
    p4, _ = eng.get_phase(datetime(2026, 12, 5, 11, 0, tzinfo=IST))
    assert p4 == MarketSessionPhase.CLOSED_WEEKEND
