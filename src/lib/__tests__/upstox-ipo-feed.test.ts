import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractNextFlightRefs,
  extractNextFlightText,
  mapUpstoxRecordToIpo,
  parseUpstoxIpoDetailHtml,
  parseUpstoxIpoListHtml,
} from "../upstox-ipo-feed.server.ts";

const SAMPLE_LIST_HTML = `
<html><body>
<script>self.__next_f.push([1,"82:{\\"preApplyStartDate\\":\\"2026-12-14\\",\\"applicationStartDate\\":\\"2026-12-15\\",\\"applicationEndDate\\":\\"2026-12-17\\",\\"allotmentDate\\":\\"2026-12-21\\",\\"listingDate\\":\\"2026-12-22\\"}\\n84:{\\"ipoRefId\\":\\"alps-1\\",\\"ipoName\\":\\"Alps Digital Devices Limited\\",\\"logoUrl\\":\\"https://assets.upstox.com/alps.png\\"}\\n81:{\\"ipoRefId\\":\\"alps-1\\",\\"slug\\":\\"alps-digital-devices-limited-ipo\\",\\"symbol\\":\\"ADD\\",\\"status\\":\\"open\\",\\"name\\":\\"Alps Digital Devices IPO\\",\\"issueSize\\":56,\\"issueType\\":\\"SME\\",\\"lotSize\\":1200,\\"minimumQuantity\\":2400,\\"cutOffPrice\\":118,\\"minimumPrice\\":112,\\"maximumPrice\\":118,\\"biddingStartDate\\":\\"2026-12-15\\",\\"biddingEndDate\\":\\"2026-12-17\\",\\"dailyStartTime\\":\\"10:00:00\\",\\"dailyEndTime\\":\\"17:00:00\\",\\"industry\\":\\"Electric Equipment\\",\\"listingExchange\\":\\"NSE\\",\\"rhpUrl\\":\\"https://example.com/rhp.pdf\\",\\"allotmentLinkUrl\\":\\"https://ipo.cameoindia.com/\\",\\"nseEnabled\\":true,\\"bseEnabled\\":false,\\"timeline\\":\\"$82\\",\\"totalSubscription\\":\\"2.45\\",\\"createdBy\\":\\"ipo-nextgen-service-server\\",\\"mediaInfo\\":\\"$84\\"}\\n"])</script>
<script>self.__next_f.push([1,"c2:{\\"listingDate\\":\\"2026-12-14\\"}\\nc1:{\\"ipoRefId\\":\\"shreyas-1\\",\\"slug\\":\\"shreyas-fabtech-limited-ipo\\",\\"symbol\\":\\"SFABTECH\\",\\"status\\":\\"listed\\",\\"name\\":\\"Shreyas Fabtech IPO\\",\\"issueSize\\":40,\\"issueType\\":\\"SME\\",\\"lotSize\\":2000,\\"minimumQuantity\\":4000,\\"cutOffPrice\\":70,\\"minimumPrice\\":66,\\"maximumPrice\\":70,\\"listingPrice\\":79.95,\\"listingGain\\":14.21,\\"biddingStartDate\\":\\"2026-12-07\\",\\"biddingEndDate\\":\\"2026-12-09\\",\\"timeline\\":\\"$c2\\",\\"totalSubscription\\":\\"7.6\\",\\"createdBy\\":\\"ipo-nextgen-service-server\\"}\\n"])</script>
</body></html>
`;

const detailPayload = {
  state: {
    mutations: [],
    queries: [
      {
        queryKey: ["ipo-content-details", "atomberg-ipo"],
        state: {
          data: {
            about: [["Atomberg builds energy-efficient BLDC appliances."]],
            overview: [["Fresh issue of ₹425 crore and offer for sale of ₹904.57 crore."]],
            performance: {
              revenue: [
                { year: "FY 25", value: 959.51 },
                { year: "FY 26", value: 1293.77 },
              ],
              pat: [
                { year: "FY 25", value: -117.41 },
                { year: "FY 26", value: -148.88 },
              ],
            },
            kpis: { debtToEquityRatio: 1.27, ebitdaMargin: -2.49 },
            strength: [{ title: "Leader in BLDC fans", description: "46% premium segment share." }],
            weakness: [{ title: "Operating losses", description: "Negative PAT in FY26." }],
            objectives: [
              { title: "Loan repayment", ratio: 21.1, description: "Repay borrowings." },
            ],
            leadManagersAndRegistrar: { registrarToTheIssue: "MUFG Intime India Private Limited" },
            comparison: {
              peRatio: {
                thisIpo: { value: null },
                companiesList: [{ companyName: "PG Electroplast Ltd", value: 61.13 }],
              },
            },
          },
        },
      },
      {
        queryKey: ["ipo-next-gen-details", "atomberg-ipo"],
        state: {
          data: {
            totalSubscription: "16.82",
            allotmentLinkUrl: "https://in.mpms.mufg.com/",
          },
        },
      },
      {
        queryKey: ["ipo-subscription-by-slug", "atomberg-ipo"],
        state: {
          data: [
            {
              subscription: [
                { subscriptionType: "QIB", subscriptionValue: "0.54" },
                { subscriptionType: "NII", subscriptionValue: "39.19" },
                { subscriptionType: "Retail", subscriptionValue: "30.57" },
                { subscriptionType: "Total", subscriptionValue: "16.82" },
              ],
            },
          ],
        },
      },
    ],
  },
};

const SAMPLE_DETAIL_HTML = `<html><body><script>self.__next_f.push([1,${JSON.stringify(
  `9:${JSON.stringify(["$", "$L1b", null, detailPayload])}\n`,
)}])</script></body></html>`;

describe("Upstox Real-Time IPO Feed Parser", () => {
  it("extracts and resolves RSC flight IPO list objects including open, pre-apply, and listed records", () => {
    const flight = extractNextFlightText(SAMPLE_LIST_HTML);
    const refs = extractNextFlightRefs(flight);
    assert.ok(refs["$82"], "Should parse $82 timeline reference");

    const parsed = parseUpstoxIpoListHtml(SAMPLE_LIST_HTML, "2026-12-14T10:30:00Z");
    assert.equal(parsed.records.length, 2);

    const alps = parsed.records.find((r) => r.symbol === "ADD");
    assert.ok(alps);
    assert.equal(alps.timeline?.listingDate, "2026-12-22");
    assert.equal(alps.mediaInfo?.logoUrl, "https://assets.upstox.com/alps.png");

    const mapped = mapUpstoxRecordToIpo(alps, {
      todayIso: "2026-12-14",
      fetchedAt: "2026-12-14T10:30:00Z",
    });
    assert.equal(mapped.status, "open");
    assert.equal(mapped.isPreApply, true);
    assert.equal(mapped.category, "SME");
    assert.equal(mapped.exchange, "NSE Emerge");
    assert.equal(mapped.minInvestment, 118 * 2400);
    assert.equal(mapped.subscription.total, 2.45);
    assert.equal(mapped.gmp, null); // Never fabricated
    assert.equal(mapped.registrar, "Cameo Corporate Services Ltd");
    assert.equal(mapped.rhpUrl, "https://example.com/rhp.pdf");

    const listedRaw = parsed.records.find((r) => r.symbol === "SFABTECH");
    assert.ok(listedRaw);
    const listedMapped = mapUpstoxRecordToIpo(listedRaw, { todayIso: "2026-12-14" });
    assert.equal(listedMapped.status, "listed");
    assert.equal(listedMapped.listingPrice, 79.95);
    assert.equal(listedMapped.listingGainPct, 14.21);
  });

  it("extracts QIB/NII/Retail breakdown, 3-year financials, and strengths from Upstox detail RSC payload", () => {
    const detail = parseUpstoxIpoDetailHtml(SAMPLE_DETAIL_HTML, "atomberg-ipo");
    assert.ok(detail);
    assert.equal(detail.subscription.qib, 0.54);
    assert.equal(detail.subscription.nii, 39.19);
    assert.equal(detail.subscription.retail, 30.57);
    assert.equal(detail.subscription.total, 16.82);
    assert.equal(detail.financials.length, 2);
    assert.equal(detail.financials[1].revenueCr, 1293.77);
    assert.equal(detail.peers[0].name, "PG Electroplast Ltd");
    assert.equal(detail.peers[0].pe, 61.13);
    assert.ok(detail.strengths[0].includes("Leader in BLDC fans"));
    assert.ok(detail.risks[0].includes("Operating losses"));
    assert.ok(detail.freshIssueText?.includes("425"));
    assert.ok(detail.ofsText?.includes("904.57"));
  });
});
