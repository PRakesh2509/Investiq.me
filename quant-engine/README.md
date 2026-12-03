# InvestIQ Quantitative F&O Intelligence Engine (Python + FastAPI + Groww API)

Independent institutional quantitative research and derivatives intelligence service powering InvestIQ:
- **Groww Market Data Engine (`./quant-engine/providers/groww/`)**: Allowlisted market-data integration using official `growwapi` SDK (`get_quote`, `get_ltp`, `get_ohlc`, `get_option_chain`, `get_greeks`, `get_expiries`, `get_contracts`, V2 `get_historical_candles`, `instrument.csv`, and NATS `GrowwFeed`).
- **Strict Personal Data Exclusion**: Backend allowlist blocks portfolio, holdings, positions, margins, funds, balance, profile, orders, trades, and payment endpoints.
- **Independent Dividend-Adjusted BSM Greeks Engine**: Analytical Call/Put pricing & Greeks (Delta, Gamma, Theta, Vega, Rho, Vanna, Charm, Volga) + Newton-Raphson/Bisection IV solver (`r=6.8%`, dividend yield `q`), stored and compared side-by-side against Groww provider Greeks.
- **Asia/Kolkata Market Scheduler & Validation**: Pre-market preparation, regular/special NSE session monitoring, post-close EOD archival, null/outlier/duplicate/out-of-order/crossed-quote validation (`LIVE`, `DELAYED`, `HISTORICAL`, `STALE`, `UNAVAILABLE`).

## Quick Start

```bash
cd quant-engine
uv venv .venv
uv pip install -r requirements.txt
# Configure GROWW_API_KEY + GROWW_API_SECRET (+ optional GROWW_TOTP_SECRET) in .env
.venv/Scripts/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

## Tests

```bash
cd quant-engine
.venv/Scripts/pytest tests -v
```
