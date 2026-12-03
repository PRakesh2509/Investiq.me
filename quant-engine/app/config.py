from __future__ import annotations

from functools import lru_cache
import json
import os
from pathlib import Path
from typing import Any

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "InvestIQ Quant Engine"
    environment: str = "production"
    log_level: str = "INFO"

    # Primary Indian Market Data Provider: Groww Trade API (backend-only; NEVER exposed in frontend/logs)
    groww_api_key: str = Field(default="", alias="GROWW_API_KEY")
    groww_api_secret: str = Field(default="", alias="GROWW_API_SECRET")
    groww_totp_secret: str = Field(default="", alias="GROWW_TOTP_SECRET")
    groww_access_token: str = Field(default="", alias="GROWW_ACCESS_TOKEN")

    # Optional Secondary Authorized Market Data Provider (non-broker fallback)
    market_data_provider: str = Field(default="groww", alias="MARKET_DATA_PROVIDER")
    upstox_access_token: str = Field(default="", alias="UPSTOX_ACCESS_TOKEN")
    market_data_feed_url: str = Field(default="", alias="MARKET_DATA_FEED_URL")
    market_data_api_key: str = Field(default="", alias="MARKET_DATA_API_KEY")

    # Rate limits & staleness thresholds (respects Groww 10 req/s, 300 req/min quotas)
    groww_option_chain_min_interval_sec: float = 2.0
    groww_quote_min_interval_sec: float = 0.5
    stale_tick_threshold_sec: float = 15.0
    stale_chain_threshold_sec: float = 30.0

    # Infrastructure
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")
    database_url: str = Field(default="", alias="DATABASE_URL")
    order_execution_auth_secret: str = Field(default="", alias="ORDER_EXECUTION_AUTH_SECRET")
    execution_enabled: bool = Field(default=False, alias="ORDER_EXECUTION_ENABLED")
    allowed_origins: str = "http://localhost:8080,https://www.investiqq.me"

    # Pricing & Quant Model Defaults (RBI 91-day T-bill / Repo Rate & Index Dividend Yields)
    default_risk_free_rate: float = 0.068
    dividend_yields: dict[str, float] = {
        "NIFTY": 0.012,
        "BANKNIFTY": 0.008,
        "FINNIFTY": 0.009,
        "MIDCPNIFTY": 0.011,
        "SENSEX": 0.012,
        "DEFAULT_STOCK": 0.010,
    }
    model_version: str = "BSM_DIV_v1.2"

    # Conservative Institutional Risk Defaults
    default_account_capital: float = 500_000.0
    max_risk_per_trade_pct: float = 0.015
    max_daily_loss_pct: float = 0.03
    max_open_positions: int = 4
    max_portfolio_delta_lots: float = 5.0
    min_dte_for_naked_buying: float = 0.25


@lru_cache
def get_settings() -> Settings:
    return Settings()


def _parse_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    try:
        for raw_line in path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip()
            if len(v) >= 2 and ((v[0] == '"' and v[-1] == '"') or (v[0] == "'" and v[-1] == "'")):
                v = v[1:-1]
            out[k] = v.strip()
    except Exception:
        return out
    return out


def _find_store_root() -> Path:
    cwd = Path.cwd()
    for base in (cwd, cwd.parent, Path(__file__).resolve().parents[2]):
        if (base / ".data" / "market-data-provider.json").exists() or (base / ".env").exists():
            return base
    return cwd


def mask_credential_token(token: str) -> str:
    clean = "".join((token or "").split())
    if not clean:
        return "none"
    if len(clean) < 14:
        return "****"
    return f"{clean[:6]}...{clean[-4:]}"


def read_shared_market_data_store(fallback_settings: Settings | None = None) -> dict[str, Any]:
    """Reads backend-only Groww / secondary market-data provider configuration without exposing secrets."""
    root = _find_store_root()
    store_path = Path(
        os.environ.get("MARKET_DATA_STORE_PATH", str(root / ".data" / "market-data-provider.json"))
    )
    if store_path.exists():
        try:
            raw = json.loads(store_path.read_text(encoding="utf-8"))
            disconnected = bool(raw.get("disconnected"))
            provider = "none" if disconnected else str(raw.get("provider") or "groww").strip().lower()
            return {
                "provider": provider,
                "api_key": "" if disconnected else str(raw.get("apiKey") or "").strip(),
                "api_secret": "" if disconnected else str(raw.get("apiSecret") or "").strip(),
                "totp_secret": "" if disconnected else str(raw.get("totpSecret") or "").strip(),
                "access_token": "" if disconnected else str(raw.get("accessToken") or "").strip(),
                "base_url": "" if disconnected else str(raw.get("baseUrl") or "").strip().rstrip("/"),
                "provider_label": str(raw.get("providerLabel") or provider),
                "generation": int(raw.get("generation") or 0),
                "disconnected": disconnected,
            }
        except Exception:
            pass

    if fallback_settings is not None and (
        "groww_api_key" in fallback_settings.model_fields_set
        or "groww_access_token" in fallback_settings.model_fields_set
        or "market_data_provider" in fallback_settings.model_fields_set
    ):
        p = (fallback_settings.market_data_provider or "groww").strip().lower()
        return {
            "provider": p,
            "api_key": fallback_settings.groww_api_key.strip(),
            "api_secret": fallback_settings.groww_api_secret.strip(),
            "totp_secret": fallback_settings.groww_totp_secret.strip(),
            "access_token": (fallback_settings.groww_access_token or fallback_settings.upstox_access_token).strip(),
            "base_url": fallback_settings.market_data_feed_url.strip().rstrip("/"),
            "provider_label": "Groww Market Data API" if p == "groww" else p,
            "generation": 0,
            "disconnected": p == "none",
        }

    fb = fallback_settings or get_settings()
    merged: dict[str, str] = {}
    for candidate in (root.parent / ".env", root / ".env"):
        merged.update(_parse_env_file(candidate))

    provider = (
        merged.get("MARKET_DATA_PROVIDER")
        or os.environ.get("MARKET_DATA_PROVIDER", "").strip()
        or fb.market_data_provider
        or "groww"
    ).strip().lower()
    return {
        "provider": provider,
        "api_key": (merged.get("GROWW_API_KEY") or os.environ.get("GROWW_API_KEY", "") or fb.groww_api_key).strip(),
        "api_secret": (merged.get("GROWW_API_SECRET") or os.environ.get("GROWW_API_SECRET", "") or fb.groww_api_secret).strip(),
        "totp_secret": (merged.get("GROWW_TOTP_SECRET") or os.environ.get("GROWW_TOTP_SECRET", "") or fb.groww_totp_secret).strip(),
        "access_token": (
            merged.get("GROWW_ACCESS_TOKEN")
            or os.environ.get("GROWW_ACCESS_TOKEN", "")
            or fb.groww_access_token
            or merged.get("UPSTOX_ACCESS_TOKEN")
            or os.environ.get("UPSTOX_ACCESS_TOKEN", "")
            or fb.upstox_access_token
        ).strip(),
        "base_url": (merged.get("MARKET_DATA_FEED_URL") or os.environ.get("MARKET_DATA_FEED_URL", "") or fb.market_data_feed_url).strip().rstrip("/"),
        "provider_label": "Groww Market Data API" if provider == "groww" else provider,
        "generation": 0,
        "disconnected": provider == "none",
    }
