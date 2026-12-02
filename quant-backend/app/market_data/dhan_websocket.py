from __future__ import annotations

import asyncio
import json
import struct
import time
from datetime import datetime, timezone
from typing import Awaitable, Callable, Optional
from zoneinfo import ZoneInfo

import websockets

from app.config import Settings, get_settings
from app.models.schemas import MarketTick

IST = ZoneInfo("Asia/Kolkata")

EXCHANGE_SEGMENT_REVERSE = {
    0: "IDX_I",
    1: "NSE_EQ",
    2: "NSE_FNO",
    3: "NSE_CURR",
    4: "BSE_EQ",
    5: "MCX_COMM",
    7: "BSE_CURR",
    8: "BSE_FNO",
}

EXCHANGE_SEGMENT_CODE = {v: k for k, v in EXCHANGE_SEGMENT_REVERSE.items()}


def decode_dhan_binary_packet(
    payload: bytes, received_at: Optional[datetime] = None
) -> Optional[dict]:
    """
    Decodes DhanHQ Live Market Feed v2 binary packets:
    8-byte Response Header:
      - byte 0: feed response code (2=Ticker, 4=Quote, 5=OI, 6=PrevClose, 8=Full/Depth, 50=Disconnect)
      - uint16 (1..2): message length
      - byte 3: exchange segment code
      - int32 (4..7): security id
    """
    if len(payload) < 8:
        return None
    resp_code, msg_len, seg_code, security_id = struct.unpack("<BHB I", payload[:8])
    segment = EXCHANGE_SEGMENT_REVERSE.get(seg_code, f"SEG_{seg_code}")
    now = received_at or datetime.now(IST)

    result: dict = {
        "response_code": resp_code,
        "message_length": msg_len,
        "exchange_segment": segment,
        "security_id": security_id,
        "received_at": now,
    }

    body = payload[8:]
    if resp_code == 2 and len(body) >= 8:
        # Ticker packet: float32 LTP + int32 LTT
        ltp, ltt = struct.unpack("<fI", body[:8])
        result["type"] = "TICKER"
        result["ltp"] = round(float(ltp), 4)
        result["exchange_timestamp"] = (
            datetime.fromtimestamp(ltt, tz=timezone.utc).astimezone(IST) if ltt > 0 else None
        )
    elif resp_code == 5 and len(body) >= 4:
        # OI packet: int32 OI
        (oi,) = struct.unpack("<I", body[:4])
        result["type"] = "OI"
        result["oi"] = int(oi)
    elif resp_code == 6 and len(body) >= 8:
        # Prev close packet: float32 prev_close + int32 prev_oi
        prev_close, prev_oi = struct.unpack("<fI", body[:8])
        result["type"] = "PREV_CLOSE"
        result["prev_close"] = round(float(prev_close), 4)
        result["prev_oi"] = int(prev_oi)
    elif resp_code == 4 and len(body) >= 42:
        # Quote packet: ltp(f), ltq(h), ltt(I), atp(f), vol(I), tot_sell(I), tot_buy(I), day_open(f), day_close(f), day_high(f), day_low(f)
        (
            ltp,
            _ltq,
            ltt,
            _atp,
            volume,
            _tot_sell,
            _tot_buy,
            day_open,
            day_close,
            day_high,
            day_low,
        ) = struct.unpack("<fHI fIII ffff".replace(" ", ""), body[:40])
        result["type"] = "QUOTE"
        result["ltp"] = round(float(ltp), 4)
        result["volume"] = int(volume)
        result["open"] = round(float(day_open), 4)
        result["close"] = round(float(day_close), 4)
        result["high"] = round(float(day_high), 4)
        result["low"] = round(float(day_low), 4)
        result["exchange_timestamp"] = (
            datetime.fromtimestamp(ltt, tz=timezone.utc).astimezone(IST) if ltt > 0 else None
        )
    elif resp_code == 50:
        reason_code = struct.unpack("<H", body[:2])[0] if len(body) >= 2 else 0
        result["type"] = "DISCONNECT"
        result["disconnect_reason"] = reason_code
    else:
        result["type"] = "RAW"

    return result


class DhanWebSocketFeed:
    """
    Resilient asyncio DhanHQ WebSocket v2 client:
    - Handles chunked subscriptions (<=100 instruments/frame)
    - Reconnects automatically with bounded exponential backoff
    - Measures actual observed packet arrival frequency per security_id
    """

    def __init__(
        self,
        settings: Optional[Settings] = None,
        on_tick: Optional[Callable[[MarketTick], Awaitable[None]]] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.on_tick = on_tick
        self.subscriptions: list[tuple[str, int]] = []
        self.latest_ticks: dict[int, MarketTick] = {}
        self.connected: bool = False
        self.reconnect_count: int = 0
        self.last_message_mono: float = 0.0
        self._last_arrival_by_sec: dict[int, float] = {}
        self._stop_event = asyncio.Event()

    def build_ws_uri(self) -> str:
        return (
            f"{self.settings.dhan_ws_url}?version=2"
            f"&token={self.settings.dhan_access_token.strip()}"
            f"&clientId={self.settings.dhan_client_id.strip()}&authType=2"
        )

    def update_subscriptions(self, pairs: list[tuple[str, int]]) -> None:
        self.subscriptions = list(dict.fromkeys(pairs))

    async def process_binary_frame(self, data: bytes) -> Optional[MarketTick]:
        now_mono = time.monotonic()
        self.last_message_mono = now_mono
        decoded = decode_dhan_binary_packet(data)
        if not decoded or decoded.get("type") == "DISCONNECT":
            return None

        sec_id = decoded["security_id"]
        prev_mono = self._last_arrival_by_sec.get(sec_id)
        interval_ms = (now_mono - prev_mono) * 1000.0 if prev_mono is not None else None
        self._last_arrival_by_sec[sec_id] = now_mono

        prev = self.latest_ticks.get(sec_id)
        ltp = decoded.get("ltp") if decoded.get("ltp") is not None else (prev.ltp if prev else 0.0)
        tick = MarketTick(
            security_id=sec_id,
            symbol=prev.symbol if prev else str(sec_id),
            exchange_segment=decoded["exchange_segment"],
            ltp=ltp,
            prev_close=decoded.get("prev_close") or (prev.prev_close if prev else None),
            open=decoded.get("open") or (prev.open if prev else None),
            high=decoded.get("high") or (prev.high if prev else None),
            low=decoded.get("low") or (prev.low if prev else None),
            volume=decoded.get("volume", prev.volume if prev else 0),
            oi=decoded.get("oi") if decoded.get("oi") is not None else (prev.oi if prev else None),
            prev_oi=decoded.get("prev_oi") or (prev.prev_oi if prev else None),
            exchange_timestamp=decoded.get("exchange_timestamp")
            or (prev.exchange_timestamp if prev else None),
            received_at=decoded["received_at"],
            update_interval_ms=round(interval_ms, 2) if interval_ms is not None else None,
            data_source="dhan_ws",
        )
        self.latest_ticks[sec_id] = tick
        if self.on_tick and tick.ltp > 0:
            await self.on_tick(tick)
        return tick

    async def _send_subscriptions(self, ws) -> None:
        # Dhan limits 100 instruments per subscribe frame
        for i in range(0, len(self.subscriptions), 100):
            batch = self.subscriptions[i : i + 100]
            msg = {
                "RequestCode": 17,  # Subscribe Full/Quote packet
                "InstrumentCount": len(batch),
                "InstrumentList": [
                    {"ExchangeSegment": seg, "SecurityId": str(sec_id)} for seg, sec_id in batch
                ],
            }
            await ws.send(json.dumps(msg))

    async def run_forever(self, max_reconnects: Optional[int] = None) -> None:
        backoff = 1.0
        attempts = 0
        while not self._stop_event.is_set():
            if not self.settings.dhan_client_id or not self.settings.dhan_access_token:
                await asyncio.sleep(5.0)
                continue
            try:
                async with websockets.connect(
                    self.build_ws_uri(), ping_interval=15, ping_timeout=10
                ) as ws:
                    self.connected = True
                    backoff = 1.0
                    await self._send_subscriptions(ws)
                    while not self._stop_event.is_set():
                        raw = await asyncio.wait_for(ws.recv(), timeout=30.0)
                        if isinstance(raw, bytes):
                            await self.process_binary_frame(raw)
            except Exception:  # noqa: BLE001
                self.connected = False
                self.reconnect_count += 1
                attempts += 1
                if max_reconnects is not None and attempts > max_reconnects:
                    break
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2.0, 30.0)

    def stop(self) -> None:
        self._stop_event.set()
