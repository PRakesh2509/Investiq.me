import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { VERIFIED_IPOS } from "../ipos/data.ts";
import {
  calculateListingScenarios,
  computeIpoScore,
  ipoStatusLabel,
  resolveIpoStatus,
} from "../ipos/scoring.ts";
import {
  buildIpoDedupeKeys,
  canonicalIpoCompanySlug,
  selectAlertCandidateIpos,
} from "../ipo-alerts.ts";
import { alreadySent, claimOnce, releaseClaim } from "../hook-dedupe.server.ts";
import type { IPO } from "../ipos.ts";

describe("IPO Research Engine & Scoring", () => {
  it("resolves status dynamically according to current system clock", () => {
    // Status resolution unit test with dynamic dates relative to current date
    const d = (offsetDays: number) => {
      const date = new Date();
      date.setDate(date.getDate() + offsetDays);
      return date.toISOString().split("T")[0];
    };

    const openSample = {
      openDate: d(-2),
      closeDate: d(2),
      allotmentDate: d(5),
      listingDate: d(8),
    };
    assert.equal(resolveIpoStatus(openSample), "open");

    const upcomingSample = {
      openDate: d(5),
      closeDate: d(8),
      allotmentDate: d(10),
      listingDate: d(13),
    };
    assert.equal(resolveIpoStatus(upcomingSample), "upcoming");

    const listedSample = {
      openDate: d(-20),
      closeDate: d(-17),
      allotmentDate: d(-14),
      listingDate: d(-10),
    };
    assert.equal(resolveIpoStatus(listedSample), "listed");
  });

  it("computes accurate listing scenarios based on issue price and GMP", () => {
    const sc = calculateListingScenarios(700, 21, 320);
    assert.equal(sc.base.price, 1020);
    assert.equal(sc.base.profitPerLot, 6720);
    assert.ok(sc.base.gainPct > 40);

    assert.ok(sc.upside.price > sc.base.price);
    assert.ok(sc.downside.price < sc.base.price);
  });

  it("generates correct human-readable status labels", () => {
    assert.equal(ipoStatusLabel("open"), "Subscription Open");
    assert.equal(ipoStatusLabel("closed"), "Bidding Closed");
    assert.equal(ipoStatusLabel("upcoming"), "Upcoming");
    assert.equal(ipoStatusLabel("allotted"), "Allotment Done");
    assert.equal(ipoStatusLabel("listed"), "Listed");
  });

  it("calculates 5-factor AI composite score accurately", () => {
    const res = computeIpoScore({
      demandScore: 90,
      financialScore: 80,
      valuationScore: 75,
      gmpScore: 85,
      structureScore: 80,
    });
    // 90*0.3 + 80*0.25 + 75*0.2 + 85*0.15 + 80*0.1 = 27 + 20 + 15 + 12.75 + 8 = 82.75 -> 83
    assert.equal(res.score, 83);
    assert.equal(res.recommendation, "APPLY");
  });

  it("VERIFIED_IPOS has active Open, Upcoming, and Closed issues on the current system date", () => {
    assert.ok(
      VERIFIED_IPOS.length >= 15,
      `Expected at least 15 IPOs, found ${VERIFIED_IPOS.length}`,
    );

    const withResolved = VERIFIED_IPOS.map((i) => ({ ...i, status: resolveIpoStatus(i) }));
    const openIpos = withResolved.filter((i) => i.status === "open");
    const upcomingIpos = withResolved.filter((i) => i.status === "upcoming");
    const closedIpos = withResolved.filter(
      (i) => i.status === "closed" || i.status === "allotted" || i.status === "listed",
    );

    // Verify Open tab has both Mainboard and SME
    assert.ok(openIpos.length >= 5, `Expected >= 5 open IPOs, got ${openIpos.length}`);
    assert.ok(
      openIpos.some((i) => i.category === "MAINBOARD"),
      "Open IPOs must include MAINBOARD",
    );
    assert.ok(
      openIpos.some((i) => i.category === "SME"),
      "Open IPOs must include SME",
    );

    // Verify Upcoming tab has both Mainboard and SME
    assert.ok(upcomingIpos.length >= 5, `Expected >= 5 upcoming IPOs, got ${upcomingIpos.length}`);
    assert.ok(
      upcomingIpos.some((i) => i.category === "MAINBOARD"),
      "Upcoming IPOs must include MAINBOARD",
    );
    assert.ok(
      upcomingIpos.some((i) => i.category === "SME"),
      "Upcoming IPOs must include SME",
    );

    // Verify Closed tab has both Mainboard and SME
    assert.ok(closedIpos.length >= 3, `Expected >= 3 closed IPOs, got ${closedIpos.length}`);
    assert.ok(
      closedIpos.some((i) => i.category === "MAINBOARD"),
      "Closed IPOs must include MAINBOARD",
    );
    assert.ok(
      closedIpos.some((i) => i.category === "SME"),
      "Closed IPOs must include SME",
    );

    // Verify data integrity of all records
    for (const ipo of VERIFIED_IPOS) {
      assert.ok(ipo.id, "IPO must have an id");
      assert.ok(ipo.symbol, "IPO must have a symbol");
      assert.ok(ipo.company, "IPO must have a company name");
      assert.ok(ipo.maxPrice > 0, "IPO maxPrice must be positive");
      assert.ok(ipo.lotSize > 0, "IPO lotSize must be positive");
      assert.ok(
        ipo.minInvestment === ipo.maxPrice * ipo.lotSize,
        `minInvestment must equal maxPrice * lotSize for ${ipo.symbol}`,
      );
      assert.ok(ipo.financials.length > 0, `IPO ${ipo.symbol} must have audited financials`);
      assert.ok(ipo.aboutCompany, `IPO ${ipo.symbol} must have aboutCompany text`);
      assert.ok(ipo.businessModel, `IPO ${ipo.symbol} must have businessModel text`);
      assert.ok(ipo.strengths.length > 0, `IPO ${ipo.symbol} must have strengths`);
      assert.ok(ipo.risks.length > 0, `IPO ${ipo.symbol} must have risks`);
    }
  });
});

describe("Strict Once-Per-IPO Dedupe & Target Selection", () => {
  it("normalizes IPO company names and builds canonical multi-key aliases", () => {
    assert.equal(
      canonicalIpoCompanySlug("Alps Digital Devices Limited IPO"),
      "alps-digital-devices",
    );
    assert.equal(canonicalIpoCompanySlug("Alps Digital Devices Ltd."), "alps-digital-devices");

    const a = buildIpoDedupeKeys({
      id: "alps-1",
      symbol: "ADD",
      company: "Alps Digital Devices Limited IPO",
      upstoxSlug: "alps-digital-devices-limited-ipo",
    });
    const b = buildIpoDedupeKeys({
      id: "99999",
      symbol: "TBA",
      company: "Alps Digital Devices Ltd",
      upstoxSlug: undefined,
    });
    assert.ok(a.aliasKeys.some((k) => b.aliasKeys.includes(k)));
    assert.equal(b.aliasKeys.includes("sym:tba"), false);
  });

  it("never falls back to historical closed, allotted, or listed IPOs", () => {
    const base = VERIFIED_IPOS[0]!;
    const now = new Date("2026-12-30T04:00:00Z"); // 09:30 IST
    const onlyClosed: IPO[] = [
      { ...base, id: "c1", status: "closed", openDate: "2026-12-10" },
      { ...base, id: "l1", status: "listed", openDate: "2026-12-01" },
      { ...base, id: "far1", status: "upcoming", openDate: "2027-03-01" },
    ];
    assert.deepEqual(selectAlertCandidateIpos(onlyClosed, now), []);

    const mixed: IPO[] = [
      ...onlyClosed,
      { ...base, id: "o1", status: "open", openDate: "2026-12-29" },
      { ...base, id: "u1", status: "upcoming", openDate: "2027-01-05" },
    ];
    const picked = selectAlertCandidateIpos(mixed, now);
    assert.deepEqual(
      picked.map((x) => x.id),
      ["o1", "u1"],
    );
  });

  it("enforces once-ever IPO claim across alias keys via durable store and fails closed without one", async () => {
    const noStoreKeys = buildIpoDedupeKeys({
      id: "nodurable-1",
      symbol: "NDR",
      company: "No Durable Store Ltd IPO",
    });
    const noStoreRes = await claimOnce(
      "ipo_sent",
      { ipo_id: noStoreKeys.primaryId, company: "No Durable Store Ltd IPO" },
      noStoreKeys.primaryId,
      { aliasKeys: noStoreKeys.aliasKeys },
    );
    assert.equal(noStoreRes, "unavailable");

    const kvMap = new Map<string, string>();
    const g = globalThis as unknown as { __env__?: Record<string, unknown> };
    const prevEnv = g.__env__;
    g.__env__ = {
      ...prevEnv,
      DEDUPE_KV: {
        async get(k: string) {
          return kvMap.get(k) ?? null;
        },
        async put(k: string, v: string) {
          kvMap.set(k, v);
        },
        async delete(k: string) {
          kvMap.delete(k);
        },
      },
    };

    try {
      const k1 = buildIpoDedupeKeys({
        id: "alps-ref-101",
        symbol: "ALPSDIG",
        company: "Alps Digital Devices Limited IPO",
        upstoxSlug: "alps-digital-devices-ipo",
      });
      const first = await claimOnce(
        "ipo_sent",
        { ipo_id: k1.primaryId, company: "Alps Digital Devices Limited IPO" },
        k1.primaryId,
        { aliasKeys: k1.aliasKeys },
      );
      assert.equal(first, "claimed");
      assert.equal(kvMap.has("ipo_sent:co:alps-digital-devices"), true);
      assert.equal(kvMap.has("ipo_sent:sym:alpsdig"), true);

      // Second attempt with a different feed ID but matching company/symbol must be blocked
      const k2 = buildIpoDedupeKeys({
        id: "fallback-alps-999",
        symbol: "ALPSDIG",
        company: "Alps Digital Devices Ltd",
      });
      const seen = await alreadySent("ipo_sent", "ipo_id", [k2.primaryId], {
        aliasGroups: [k2.aliasKeys],
        companyNames: ["Alps Digital Devices Ltd"],
      });
      assert.equal(
        k2.aliasKeys.some((k) => seen.has(k)),
        true,
      );

      const second = await claimOnce(
        "ipo_sent",
        { ipo_id: k2.primaryId, company: "Alps Digital Devices Ltd" },
        k2.primaryId,
        { aliasKeys: k2.aliasKeys },
      );
      assert.equal(second, "duplicate");

      // Delivery failure releases all claimed aliases cleanly so the real notification can retry once
      await releaseClaim("ipo_sent", { ipo_id: k1.primaryId }, k1.primaryId, {
        aliasKeys: k1.aliasKeys,
      });
      assert.equal(kvMap.size, 0);
      const afterRelease = await claimOnce(
        "ipo_sent",
        { ipo_id: k1.primaryId, company: "Alps Digital Devices Limited IPO" },
        k1.primaryId,
        { aliasKeys: k1.aliasKeys },
      );
      assert.equal(afterRelease, "claimed");
    } finally {
      g.__env__ = prevEnv;
    }
  });
});
