# InvestIQ — Institutional AI Quantitative Intelligence Engine Architecture

## 1. Repository Audit

| Layer | Existing Assets | Audit Findings & Gaps Closed in v4.0 |
| --- | --- | --- |
| **Frontend (`src/`)** | React 18 + TypeScript + Vite + TanStack Start (`src/routes/desktop.*`, `TradingTerminalWorkstation.tsx`, `LiveGeekViewPanel.tsx`, `GeopoliticalMacroIntelligence.tsx`, `BacktestValidationModal.tsx`) | Strong F&O LIVE + Independent Geek View + Combined Best Trades (`fno-greeks-fusion.ts`). Needed unified terminal hubs for 9-state Regime Detection, Multi-Horizon Stock Engines (Intraday / Swing / Long-Term), Crisis & Geopolitical Transmission, Complete Company Intelligence, Prediction Diagnostics, and Walk-Forward Validation. |
| **SSR / Edge API (`src/routes/api/`)** | TanStack Start `defineApiRoute` handlers (`/api/quant/*`, `/api/upstox/*`, `/api/market-feed`, `/api/option-chain`, `/api/signals`, `/api/health`) running on Vercel / Cloudflare Workers | `quant-worker.server.ts` already runs independent TypeScript BSM Greeks + scoring fallback when `QUANT_ENGINE_URL` is unset. Extended cleanly with `/api/quant/intelligence` bridging Python FastAPI or running isomorphic institutional models directly over live Upstox + verified macro/news data. |
| **Python Quant Service (`quant-engine/`)** | FastAPI + Pydantic v2 + NumPy/SciPy/Pandas (`app/main.py`, `app/workers/orchestrator.py`, `app/quant/{bsm_greeks,gamma_exposure,greeks_validation,volatility,positioning,futures,scoring,technical,risk_engine,backtester}.py`, `providers/upstox/*`) | Upstox v2/v3 market data client (personal endpoints strictly blocked by allowlist), independent BSM Greeks + IV smile + GEX + Indian tax/slippage risk rules + basic walk-forward backtester. Extended with `providers/intel/` and `app/intelligence/` covering Modules 1–12. |
| **Storage (`supabase/migrations/` & `quant-engine/db/`)** | Supabase PostgreSQL (`market_snapshots`, `broker_credentials`, `api_keys`, `paper_orders`, `quant_*` tables) + TimescaleDB hypertables + Redis pub/sub | Extended with point-in-time historical storage, crisis event library, macro/geopolitical event metadata (`source`, `publication_ts`, `retrieval_ts`, `confidence`, `verification_status`), company filings/order-book separation, prediction ledger, model champion/challenger registry, and backtest run records. |
| **Policy & Security** | `scripts/assert-upstox-policy.mjs`, `providers/upstox/allowlist.py`, `ORDER_EXECUTION_ENABLED=false`, Cloud Vault credential store | Zero personal account endpoints exposed (`user`, `portfolio`, `order`, `charges` excluded); no client-side secrets; no automatic order execution (`execution_authorized=false`, `NO_TRADE` gating). |

---

## 2. Data-Source Inventory & Licensing / Attribution Policy

| Domain | Primary Adapter(s) | Attribution Fields Stored | Access / Licensing & Honest Degradation |
| --- | --- | --- | --- |
| **Indian Market Data & F&O** | Upstox API v2/v3 REST + WebSocket (`providers/upstox/`) | `source="upstox_v2"`, `publication_ts`, `retrieval_ts`, `confidence`, `verification_status="PRIMARY_EXCHANGE_API"` | Requires active Upstox Market Data credential. Respects rate limits (`0.5s` quotes, `2.0s` option chain). If unconfigured or expired, reports `available=false` explicitly — never fabricates prices. |
| **Company Filings & Disclosures** | NSE Corporate Announcements / BSE Filings RSS & API (`providers/intel/filings_adapter.py`) + Upstox Instrument Quotes | `source`, `publication_ts`, `retrieval_ts`, `filing_type`, `verification_status` | Official corporate filings & timestamps stored separately from model estimates. Announced orders are tagged `ORDER_ANNOUNCEMENT_UNRECOGNIZED` and never treated as guaranteed revenue. |
| **Macroeconomic Indicators** | RBI DBIE / Press Releases, IMF DataMapper, World Bank Indicators API, MOSPI (`providers/intel/macro_adapter.py`) | `source`, `series_id`, `publication_ts`, `retrieval_ts`, `confidence`, `verification_status` | Public institutional APIs/RSS with conditional caching (`TTL >= 900s`). Returns explicit `status="UNAVAILABLE"` when network requests fail or rate-limit. |
| **Global Cross-Asset Benchmarks** | Authorized public benchmark feeds / RSS (S&P 500, NASDAQ 100, Dow Jones, GIFT NIFTY, Brent Crude, Gold, USD/INR, US 10Y Yield, India VIX) | `source`, `publication_ts`, `retrieval_ts`, `confidence`, `verification_status` | Strictly attributed; cross-asset shocks feed regime + crisis transmission models without single-headline directional assumptions. |
| **Geopolitical & Crisis Wire** | GDELT Project Event Stream v2 + Verified Institutional Financial RSS (`marketNewsService` / `providers/intel/geopolitics_adapter.py`) | `source`, `url`, `publication_ts`, `retrieval_ts`, `confidence`, `verification_status` | Unverified headlines weighted conservatively; headline sentiment alone never triggers directional trades without statistical regime & volatility confirmation. |

---

## 3. Data Availability Matrix

| Data Feed | Historical Depth | Real-Time Cadence | Point-in-Time Guard | Offline / Missing Behavior |
| --- | --- | --- | --- | --- |
| Upstox Spot / Intraday Candles (1m/5m/15m) | Rolling intraday + multi-month 30m/1D via Upstox Historical API v2 | WebSocket tick / 2s–15s REST | Strictly indexed by candle close timestamp | Returns `available=false, reason="UPSTOX_DISCONNECTED"` |
| Option Chain & IV / Greeks | Live chain + snapshot hypertables (`option_chain_snapshots`, `iv_history`) | 2s–15s | `retrieval_ts` monotonic | Geek View & Fusion show `INVALID_INPUTS` / `DISCONNECTED` |
| Historical Crisis Event Library (Module 2) | 2008 GFC, 2020 COVID, 2022 Inflation/Rates, Russia-Ukraine, Iran-Israel, Banking Crises, Oil Shocks, Indian Corrections, Recessions | Static + continuous updates | `event_start_ts`, `peak_stress_ts`, `recovery_ts` with zero future leakage | Always available as `HISTORICAL_CRISIS_BENCHMARK` |
| Macro & Global Series | Quarterly/Monthly/Daily series where accessible | 15m–6h | `publication_ts` (release date, not period end!) | Explicitly marked `UNAVAILABLE` per indicator |
| Company Fundamentals & Order Books | Filing-stamped snapshots (`company_fundamentals`, `company_filings`) | Daily / per corporate announcement | `filing_timestamp` strictly prior to evaluation date | Facts from filings shown separately from analytical estimates; missing fields shown as `null` |

---

## 4. Model Architecture (Modules 1–12)

1. **Module 1–2 (`providers/intel/` & `app/intelligence/historical_engine.py`)**: Multi-source ingestion envelope + strict Point-in-Time (`as_of_ts`) slicer + Curated Historical Crisis Event Library.
2. **Module 3 (`regime_engine.py`)**:
   - **Gaussian Hidden Markov Model (EM-fitted)** estimating posterior state probabilities `P(Regime | Observed Market Data)` across returns, realized volatility, volume ratio, and trend slope.
   - **Bayesian Online Change-Point Detection (BOCPD)** estimating hazard-weighted run-length reset probabilities.
   - **CUSUM Structural Break & Market Breadth Analyzer** classifying the 9 canonical regimes (`STRONG_BULLISH`, `WEAK_BULLISH`, `STRONG_BEARISH`, `WEAK_BEARISH`, `SIDEWAYS`, `HIGH_VOLATILITY`, `CRISIS`, `RECOVERY`, `LIQUIDITY_STRESS`) plus empirically measured transition delay and false-alarm rate.
3. **Module 4 (`geopolitics_crisis.py`)**:
   - NLP event classifier across 13 geopolitical/crisis classes.
   - Normalized severity equation: `Event Severity = Impact * Source Confidence * Market Relevance * Transmission Risk`, with every factor explicitly normalized to `[0, 1]`.
   - 11-sector Indian transmission sensitivity model + Historical Crisis Analogue matcher + 4 statistically calibrated scenarios (`BASE`, `BULLISH`, `BEARISH`, `SEVERE_STRESS`) summing to `1.0`.
4. **Module 5 (`prediction_models.py`)**:
   - **Directional**: L2-regularized Logistic Regression (IRLS), Gradient-Boosted Decision Stumps (additive tree ensemble), Random Subspace Decision Forest.
   - **Time-Series**: Exponential State-Space / ARX forecaster + Lightweight Temporal Sequence Attention model (pure NumPy/SciPy, explicitly benchmarked against statistical baselines without assuming deep learning superiority).
   - **Volatility**: Maximum-likelihood / QML **GARCH(1,1)**, **EGARCH(1,1)** (asymmetric leverage term), and **GJR-GARCH(1,1)** conditional volatility forecasters.
   - **Scenarios & Ensemble**: Jump-augmented Monte Carlo paths + Historical Stress Replay + Brier-calibrated inverse-error weighting against Buy & Hold, Moving Average, Logistic Regression, Historical Vol, and Naive directional benchmarks.
5. **Module 6 (`app/quant/` + `fno-greeks-fusion.ts`)**: Independent BSM & Black-76 Greeks + provider delta/rho/price diff validation + IV Rank/Percentile/Smile + GEX + Combined Live + Geeks View setups.
6. **Module 7 (`company_intelligence.py`)**: Full Fundamental, Valuation, Business/Order-book, Governance/Ownership, and Multi-Dimensional Risk evaluator separating filing-stamped facts from estimates.
7. **Module 8 (`investment_engines.py`)**: Three independent engines (`Intraday`, `Swing`, `Long-Term`) with distinct feature vectors, target horizons, holding rules, and validation stats.
8. **Module 9 (`adaptive_risk.py`)**: Historical & Parametric VaR, Expected Shortfall (CVaR), Max Drawdown governor, Volatility & Liquidity sizing, Correlation breakdown alert, Sector cap enforcement, and Crisis auto-derisking / `NO_TRADE` enforcement (`ORDER_EXECUTION_ENABLED=false`).
9. **Module 10 (`continuous_learning.py`)**: Append-only Prediction Ledger (`model_version`, `feature_snapshot`, `data_ts`, `horizon`, `predicted_probs`, `actual_outcome`, `forecast_error`), Population Stability Index (PSI) + KS drift checks, and strict Champion/Challenger promotion gate (`min_observations` + out-of-sample Brier/Sharpe improvement required).
10. **Module 11 (`InstitutionalIntelligenceHub.tsx` & `/api/quant/intelligence`)**: Unified research UI inside `/desktop/terminal` alongside F&O LIVE & Geeks View.
11. **Module 12 (`validation_suite.py`)**: Chronological Train/Validation/Test splits, Walk-Forward simulation, Historical Crisis Replay, Precision/Recall/F1, Brier Score, Expected Calibration Error (ECE), MAE, RMSE, Sharpe, Sortino, Profit Factor, Max Drawdown, Expected Shortfall, Crisis Detection Delay, Indian brokerage/STT/slippage, and survivorship/look-ahead checks.

---

## 5. Implementation Roadmap

- **Phase A (Completed in Release v4.0)**: Unified DB schema (`supabase/migrations/20261212120000_institutional_intelligence_engine.sql` + `quant-engine/db/timescaledb_init.sql`) & Architecture Documentation.
- **Phase B**: Python Modules 1–4 (`providers/intel/*`, `historical_engine.py`, `regime_engine.py`, `geopolitics_crisis.py`).
- **Phase C**: Python Modules 5, 7, 8, 9, 10, 12 & FastAPI `/api/intelligence/*` router (`app/routers/intelligence.py`).
- **Phase D**: TypeScript algorithmic bridge (`src/lib/institutional-quant.ts`, `src/lib/intelligence-engine.server.ts`, `src/routes/api/quant/intelligence.ts`) & `InstitutionalIntelligenceHub.tsx` terminal UI.
- **Phase E**: Unit, integration, crisis-replay, policy, lint, typecheck, Vite/Cloudflare/Vercel build verification & production rollout.
