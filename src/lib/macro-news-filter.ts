import type { MacroIntelligenceReport } from "./ai-market-analysis.server";
import type { VerifiedNewsItem } from "./market-news-service.server";

export type MacroEventItem = MacroIntelligenceReport["verifiedEvents"][number];

const HIGH_SIGNAL_REGEX =
  /\b(nifty|sensex|bank\s*nifty|india\s*vix|rbi|mpc|repo|fomc|federal reserve|fed|ecb|crude|brent|oil|opec|hormuz|red sea|shipping|war|missile|conflict|sanction|tariff|trade war|inflation|cpi|gdp|rupee|usd\/inr|fii|fpi|yield|bond|recession|rate cut|rate hike|gold|geopolitic|iran|israel|russia|ukraine|us market|nasdaq|s&p)\b/i;

const NOISE_REGEX =
  /\b(dividend|bonus issue|stock split|reverse split|best \d+ stocks|stocks to buy|pick of the week|multibagger|ipo allotment|gmp|record date|share price target|index reshuffle)\b/i;

export function scoreMacroEventImportance(evt: MacroEventItem): number {
  const headline = evt.headline || "";
  if (NOISE_REGEX.test(headline) && !HIGH_SIGNAL_REGEX.test(headline)) {
    return -10;
  }

  let score = 0;
  if (evt.significance === "HIGH") score += 40;
  if (evt.potentialIndianMarketExposure === "HIGH") score += 35;
  else if (evt.potentialIndianMarketExposure === "MEDIUM") score += 15;

  if (
    evt.category === "GEOPOLITICS_ENERGY" ||
    evt.category === "CENTRAL_BANKS_INFLATION" ||
    evt.category === "VOLATILITY_FLOWS" ||
    evt.category === "FISCAL_REGULATION" ||
    evt.category === "GLOBAL_MACRO"
  ) {
    score += 25;
  }

  if (HIGH_SIGNAL_REGEX.test(`${headline} ${evt.factSummary ?? ""}`)) {
    score += 30;
  }

  const ageHours = Math.max(0, (Date.now() - new Date(evt.publishedAt).getTime()) / 3_600_000);
  if (Number.isFinite(ageHours) && ageHours <= 6) score += 12;
  else if (Number.isFinite(ageHours) && ageHours <= 24) score += 6;

  return score;
}

/**
 * Selects only genuinely market-moving geopolitical & macroeconomic headlines,
 * filtering out individual stock chatter/dividend/split noise.
 */
export function selectImportantMacroEvents(
  verifiedEvents: MacroEventItem[],
  fallbackNewsItems: VerifiedNewsItem[] = [],
  limit = 12,
): MacroEventItem[] {
  const sourceList: MacroEventItem[] =
    verifiedEvents.length > 0
      ? verifiedEvents
      : fallbackNewsItems.map((n) => ({
          id: n.id,
          headline: n.headline,
          source: n.source,
          url: n.url,
          publishedAt: n.publishedAt,
          category: n.category,
          categoryLabel: n.categoryLabel,
          factSummary: n.factSummary,
          potentialIndianMarketExposure: n.potentialIndianMarketExposure,
          affectedSectors: n.affectedSectors,
          affectedInstruments: n.affectedInstruments,
          bullishScenario: n.bullishImplications,
          bearishScenario: n.bearishImplications,
          status: n.marketReactionType,
          significance: n.potentialIndianMarketExposure,
        }));

  const seenHeadlines = new Set<string>();
  const scored = sourceList
    .filter((e) => {
      const key = e.headline.trim().toLowerCase();
      if (!key || seenHeadlines.has(key)) return false;
      seenHeadlines.add(key);
      return true;
    })
    .map((evt) => ({ evt, score: scoreMacroEventImportance(evt) }))
    .filter((x) => x.score >= 30)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return new Date(b.evt.publishedAt).getTime() - new Date(a.evt.publishedAt).getTime();
    });

  // If every story in a very quiet feed scored below threshold, fall back to top non-noise headlines
  if (scored.length === 0) {
    return sourceList.filter((e) => !NOISE_REGEX.test(e.headline)).slice(0, Math.min(limit, 6));
  }

  return scored.slice(0, limit).map((x) => x.evt);
}
