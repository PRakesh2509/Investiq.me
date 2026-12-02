# InvestIQ Quantitative F&O Intelligence Engine (Python + FastAPI + DhanHQ v2)

Institutional-grade quantitative derivatives backend implementing Modules 1–18:
- **DhanHQ v2 Exclusive Feed**: Live Market Feed WebSocket binary packet decoder, rate-limited `/v2/optionchain` & `/v2/marketfeed/quote` (with depth), `/v2/charts/intraday` & `/v2/charts/historical`, and Dhan scrip master resolver.
- **Independent Dividend-Adjusted BSM Greeks Engine**: Analytical Call/Put pricing & Greeks + Newton-Raphson/Bisection IV solver (`r=6.8%`, continuous dividend yield `q`), market microstructure flags (`ZERO_BID`, `CROSSED_MARKET`, `WIDE_BID_ASK_SPREAD`, `ILLIQUID_CONTRACT`), and Dhan Greek divergence audit.
- **Quantitative Analytics**: CE/PE OI & Price-confirmed buildup, IV Smile/Skew/Rank/Percentile/HV/RV, OI-based GEX Proxy + Gamma Flip, Futures Basis & Rollover, Multi-Timeframe Closed-Candle Technicals (`5m`, `15m`, `30m`, `1h`, `1d`), Observed Institutional Flow & Verified Macro filtering, 9-Factor weighted Confluence Scoring `[-100, +100]`, Candidate Discovery + Hard Institutional Risk Limits, and Causal Walk-Forward Backtester.

## Local Development

```bash
cd quant-backend
cp .env.example .env
# Populate DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN inside .env
.venv/Scripts/uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

## Docker Compose Deployment (FastAPI + Redis + TimescaleDB)

```bash
cd quant-backend
cp .env.example .env
docker compose up -d --build
```

## Supabase Migration

Apply [20261201120000_quant_fno_engine_tables.sql](../supabase/migrations/20261201120000_quant_fno_engine_tables.sql) to provision all 15 quantitative PostgreSQL tables with monthly partitioning and `service_role`-only RLS.

## Running Verification Tests

```bash
cd quant-backend
.venv/Scripts/python.exe -m pytest -v
```
