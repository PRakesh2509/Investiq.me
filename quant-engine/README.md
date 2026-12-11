# InvestIQ Quantitative F&O Intelligence Engine (Python + FastAPI + Upstox API v2/v3)

Independent institutional quantitative research and derivatives intelligence service powering InvestIQ:
- **Upstox Market Data Engine (`./quant-engine/providers/upstox/`)**: Allowlisted market-data integration using Upstox REST v2/v3 & WebSocket feeds (`/v2/market-quote/quotes`, `/v2/market-quote/ltp`, `/v2/market-quote/ohlc`, `/v2/option/contract`, `/v2/option/chain`, `/v3/historical-candle/`, `/v2/search/instruments`, `NSE.json.gz`, and `/v3/feed/market-data-feed/authorize`).
- **Strict Personal Data Exclusion**: Backend allowlist blocks `/user`, portfolio, holdings, positions, margins, funds, balance, profile, orders, trades, GTT, MTF, and payment endpoints.
- **Independent Dividend-Adjusted BSM Greeks Engine**: Analytical Call/Put pricing & Greeks (Delta, Gamma, Theta, Vega, Rho, Vanna, Charm, Volga) + Newton-Raphson/Bisection IV solver (`r=6.8%`, dividend yield `q`), stored and compared side-by-side against Upstox provider Greeks.
- **Asia/Kolkata Market Scheduler & Validation**: Pre-market preparation, regular/special NSE session monitoring, post-close EOD archival, null/outlier/duplicate/out-of-order/crossed-quote validation (`LIVE`, `DELAYED`, `HISTORICAL`, `STALE`, `UNAVAILABLE`).

## Quick Start

```bash
cd quant-engine
uv venv .venv
uv pip install -r requirements.txt
# Configure UPSTOX_ANALYTICS_TOKEN (or UPSTOX_API_KEY + UPSTOX_API_SECRET + UPSTOX_ACCESS_TOKEN) in .env
.venv/Scripts/uvicorn app.main:app --host 0.0.0.0 --port 8000
```

## Tests

```bash
cd quant-engine
.venv/Scripts/pytest tests -v
```
