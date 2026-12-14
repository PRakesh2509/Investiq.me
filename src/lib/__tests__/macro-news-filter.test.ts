import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { selectImportantMacroEvents, type MacroEventItem } from "../macro-news-filter.ts";

function makeEvent(overrides: Partial<MacroEventItem>): MacroEventItem {
  return {
    id: overrides.id ?? "evt-1",
    headline: overrides.headline ?? "Headline",
    source: overrides.source ?? "Reuters",
    url: overrides.url ?? "https://example.com",
    publishedAt: overrides.publishedAt ?? new Date().toISOString(),
    category: overrides.category ?? "EARNINGS_CORPORATE",
    categoryLabel: overrides.categoryLabel ?? "Corporate",
    factSummary: overrides.factSummary ?? "",
    potentialIndianMarketExposure: overrides.potentialIndianMarketExposure ?? "LOW",
    affectedSectors: overrides.affectedSectors ?? [],
    affectedInstruments: overrides.affectedInstruments ?? [],
    bullishScenario: "",
    bearishScenario: "",
    status: "OBSERVED",
    significance: overrides.significance,
  };
}

describe("selectImportantMacroEvents", () => {
  it("keeps high-impact geopolitics & RBI news and removes dividend/bonus/stock-pick noise", () => {
    const items: MacroEventItem[] = [
      makeEvent({
        id: "noise-1",
        headline: "Best 3 stocks to buy: Analyst recommends Asian Paints, Eicher Motors",
        category: "EARNINGS_CORPORATE",
        potentialIndianMarketExposure: "LOW",
      }),
      makeEvent({
        id: "noise-2",
        headline: "Upcoming Bonus issue and reverse stock split record dates next week",
        category: "EARNINGS_CORPORATE",
        potentialIndianMarketExposure: "LOW",
      }),
      makeEvent({
        id: "geo-1",
        headline: "Brent Crude surges above $95/bbl amid Middle East shipping disruption",
        category: "GEOPOLITICS_ENERGY",
        potentialIndianMarketExposure: "HIGH",
        significance: "HIGH",
      }),
      makeEvent({
        id: "rbi-1",
        headline: "RBI MPC keeps repo rate unchanged as core CPI inflation cools",
        category: "CENTRAL_BANKS_INFLATION",
        potentialIndianMarketExposure: "HIGH",
        significance: "HIGH",
      }),
    ];

    const filtered = selectImportantMacroEvents(items);
    assert.equal(filtered.length, 2);
    assert.deepEqual(
      filtered.map((x) => x.id),
      ["geo-1", "rbi-1"],
    );
  });

  it("deduplicates repeated headlines and respects the bullet limit", () => {
    const items = Array.from({ length: 15 }, (_, i) =>
      makeEvent({
        id: `geo-${i}`,
        headline:
          i < 2 ? "OPEC crude supply cut pushes Brent oil higher" : `RBI liquidity update ${i}`,
        category: "GEOPOLITICS_ENERGY",
        potentialIndianMarketExposure: "HIGH",
      }),
    );

    const filtered = selectImportantMacroEvents(items, [], 8);
    assert.equal(filtered.length, 8);
    assert.equal(
      filtered.filter((e) => e.headline === "OPEC crude supply cut pushes Brent oil higher").length,
      1,
    );
  });
});
