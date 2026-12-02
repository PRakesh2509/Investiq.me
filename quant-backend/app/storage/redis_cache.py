from __future__ import annotations

import asyncio
import json
import logging
from datetime import date, datetime
from typing import Any, AsyncIterator, Optional

import redis.asyncio as aioredis

logger = logging.getLogger(__name__)


def _json_default(obj: Any) -> Any:
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    return str(obj)


class QuantRedisCache:
    """
    Redis cache & Pub/Sub manager with automatic in-memory fallback when Redis is
    unreachable or not configured, keeping single-node / offline dev seamless while
    providing distributed cache + pubsub in multi-worker production.
    """

    def __init__(self, redis_url: str = "") -> None:
        self._redis_url = redis_url.strip()
        self._client: Optional[aioredis.Redis] = None
        self._connected: bool = False
        self._mem_kv: dict[str, str] = {}
        self._mem_lists: dict[str, list[str]] = {}
        self._local_subscribers: set[asyncio.Queue[dict[str, Any]]] = set()

    @property
    def is_redis_connected(self) -> bool:
        return self._connected

    async def connect(self) -> bool:
        if not self._redis_url:
            self._connected = False
            return False
        try:
            client = aioredis.from_url(
                self._redis_url,
                encoding="utf-8",
                decode_responses=True,
                socket_connect_timeout=2.0,
            )
            await client.ping()
            self._client = client
            self._connected = True
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("Redis unavailable (%s); falling back to in-memory cache.", exc)
            self._client = None
            self._connected = False
            return False

    async def close(self) -> None:
        if self._client is not None:
            try:
                await self._client.aclose()
            except Exception:  # noqa: BLE001
                pass
            self._client = None
        self._connected = False

    async def set_json(self, key: str, value: Any, ttl_sec: int = 3600) -> None:
        payload = json.dumps(value, default=_json_default)
        self._mem_kv[key] = payload
        if self._client is not None and self._connected:
            try:
                await self._client.set(key, payload, ex=ttl_sec)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Redis set_json failed (%s); cached in memory only.", exc)

    async def get_json(self, key: str) -> Optional[Any]:
        if self._client is not None and self._connected:
            try:
                raw = await self._client.get(key)
                if raw is not None:
                    return json.loads(raw)
            except Exception:  # noqa: BLE001
                pass
        raw_mem = self._mem_kv.get(key)
        return json.loads(raw_mem) if raw_mem is not None else None

    async def append_history_json(
        self, key: str, item: Any, max_len: int = 120
    ) -> list[Any]:
        """Stores rolling time-series history (e.g. Greeks vs Time, PCR History, IV History)."""
        serialized = json.dumps(item, default=_json_default)
        mem = self._mem_lists.setdefault(key, [])
        mem.append(serialized)
        if len(mem) > max_len:
            del mem[: len(mem) - max_len]

        if self._client is not None and self._connected:
            try:
                pipe = self._client.pipeline()
                pipe.rpush(key, serialized)
                pipe.ltrim(key, -max_len, -1)
                await pipe.execute()
            except Exception as exc:  # noqa: BLE001
                logger.warning("Redis append_history_json failed (%s)", exc)

        return [json.loads(x) for x in mem]

    async def get_history_json(self, key: str) -> list[Any]:
        if self._client is not None and self._connected:
            try:
                items = await self._client.lrange(key, 0, -1)
                if items:
                    return [json.loads(x) for x in items]
            except Exception:  # noqa: BLE001
                pass
        return [json.loads(x) for x in self._mem_lists.get(key, [])]

    async def publish_snapshot(self, channel: str, message: dict[str, Any]) -> None:
        encoded = json.dumps(message, default=_json_default)
        decoded = json.loads(encoded)
        for q in list(self._local_subscribers):
            try:
                if q.full():
                    q.get_nowait()
                q.put_nowait(decoded)
            except Exception:  # noqa: BLE001
                pass
        if self._client is not None and self._connected:
            try:
                await self._client.publish(channel, encoded)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Redis publish failed (%s)", exc)

    async def subscribe_local(self) -> AsyncIterator[dict[str, Any]]:
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=32)
        self._local_subscribers.add(queue)
        try:
            while True:
                msg = await queue.get()
                yield msg
        finally:
            self._local_subscribers.discard(queue)
