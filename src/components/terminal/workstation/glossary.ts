export type GlossaryKey =
  | "ATM"
  | "OI"
  | "PCR"
  | "IV"
  | "DELTA"
  | "THETA"
  | "VWAP"
  | "SUPERTREND"
  | "CONFLUENCE";

export interface GlossaryEntry {
  key: GlossaryKey;
  term: string;
  fullName: string;
  shortTitle: string;
  plainMeaning: string;
  howToRead: string;
}

export const FNO_GLOSSARY: readonly GlossaryEntry[] = [
  {
    key: "ATM",
    term: "ATM",
    fullName: "At-The-Money Strike",
    shortTitle: "At-The-Money Strike",
    plainMeaning:
      "The option strike price closest to the current index or stock price (Spot). Usually has the highest liquidity and balanced speed.",
    howToRead:
      "Use ATM or 1-step ITM strikes for intraday trades to avoid sluggish out-of-the-money decay.",
  },
  {
    key: "OI",
    term: "OI",
    fullName: "Open Interest",
    shortTitle: "Open Interest",
    plainMeaning:
      "Total number of open active option or futures contracts not yet closed. Heavy Call OI acts like resistance; heavy Put OI acts like support.",
    howToRead:
      "Look for large Put OI building below price as support, or Call OI unwinding on breakouts.",
  },
  {
    key: "PCR",
    term: "PCR",
    fullName: "Put-Call Ratio",
    shortTitle: "Put-Call Ratio",
    plainMeaning: "Total Put OI divided by Total Call OI across strikes.",
    howToRead:
      "Above 1.15 suggests strong put-writer support below market; below 0.80 suggests heavy call writing overhead.",
  },
  {
    key: "IV",
    term: "IV",
    fullName: "Implied Volatility",
    shortTitle: "Implied Volatility",
    plainMeaning:
      "How much price movement the option market expects (annualised %). High IV makes options expensive and vulnerable to IV crush after news.",
    howToRead:
      "Avoid buying expensive options right when IV spikes above normal unless momentum is very strong.",
  },
  {
    key: "DELTA",
    term: "Delta",
    fullName: "Option Price Speed (Δ)",
    shortTitle: "Option Price Sensitivity",
    plainMeaning:
      "How many rupees an option changes for a 1-point move in the underlying index. A Delta of 0.50 means a 20-point Nifty rise adds ~₹10.",
    howToRead:
      "Call Delta ranges from 0 to +1; Put Delta ranges from -1 to 0. Higher magnitude moves closer to spot.",
  },
  {
    key: "THETA",
    term: "Theta",
    fullName: "Daily Time Decay (Θ)",
    shortTitle: "Daily Time Decay",
    plainMeaning:
      "How much option value drops each day purely from time passing if price stalls. Always works against option buyers.",
    howToRead:
      "Do not hold sideways options for hours near expiry when Theta decay exceeds expected move.",
  },
  {
    key: "VWAP",
    term: "VWAP",
    fullName: "Volume-Weighted Average Price",
    shortTitle: "Volume-Weighted Average",
    plainMeaning:
      "Today's average price weighted by traded volume — the key institutional intraday benchmark.",
    howToRead: "Spot holding above VWAP favors buyers; staying below VWAP favors sellers.",
  },
  {
    key: "SUPERTREND",
    term: "Supertrend",
    fullName: "Volatility Trend Trailing Line",
    shortTitle: "Volatility Trend Line",
    plainMeaning:
      "A trend-following overlay based on Average True Range (ATR) that trails behind price.",
    howToRead:
      "Price above the green line confirms an active uptrend; below the red line confirms a downtrend.",
  },
  {
    key: "CONFLUENCE",
    term: "Confluence",
    fullName: "Multi-Check Agreement",
    shortTitle: "Multi-Gate Confirmation",
    plainMeaning:
      "When trend, momentum, VWAP, volume, volatility (VIX), timing, and option liquidity all agree simultaneously.",
    howToRead:
      "All confluence risk gates must pass before a BUY CALL or BUY PUT verdict is active; if any fails, stay NO TRADE.",
  },
];

export const FNO_GLOSSARY_MAP = Object.fromEntries(
  FNO_GLOSSARY.map((entry) => [entry.key, entry]),
) as Record<GlossaryKey, GlossaryEntry>;
