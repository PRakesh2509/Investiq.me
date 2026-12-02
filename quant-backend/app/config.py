from functools import lru_cache
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "InvestIQ Quant Engine"
    environment: str = "production"
    log_level: str = "INFO"

    # DhanHQ API Credentials (exclusively backend; never serialized or exposed)
    dhan_client_id: str = Field(default="", alias="DHAN_CLIENT_ID")
    dhan_access_token: str = Field(default="", alias="DHAN_ACCESS_TOKEN")
    dhan_base_url: str = "https://api.dhan.co"
    dhan_ws_url: str = "wss://api-feed.dhan.co"
    dhan_scrip_master_url: str = "https://images.dhan.co/api-data/api-scrip-master.csv"

    # Rate limits & staleness thresholds
    dhan_option_chain_min_interval_sec: float = 3.2
    dhan_quote_min_interval_sec: float = 1.0
    stale_tick_threshold_sec: float = 15.0
    stale_chain_threshold_sec: float = 30.0

    # Infrastructure
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")
    database_url: str = Field(default="", alias="DATABASE_URL")
    order_execution_auth_secret: str = Field(default="", alias="ORDER_EXECUTION_AUTH_SECRET")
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

    # Conservative Institutional Risk Defaults (Module 13)
    default_account_capital: float = 500_000.0
    max_risk_per_trade_pct: float = 0.015
    max_daily_loss_pct: float = 0.03
    max_open_positions: int = 4
    max_portfolio_delta_lots: float = 5.0
    min_dte_for_naked_buying: float = 0.25  # 6 trading hours before expiry


@lru_cache
def get_settings() -> Settings:
    return Settings()
