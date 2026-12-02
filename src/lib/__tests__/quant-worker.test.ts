import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getWorkerQuantHealth, normalizeUnderlyingCode } from "../quant-worker.server.ts";

describe("Cloudflare Worker Quant Endpoints Helper", () => {
  it("normalizes NSE index labels to Dhan symbols cleanly", () => {
    assert.equal(normalizeUnderlyingCode("NIFTY 50"), "NIFTY");
    assert.equal(normalizeUnderlyingCode("BANK NIFTY"), "BANKNIFTY");
    assert.equal(normalizeUnderlyingCode("Nifty Bank"), "BANKNIFTY");
    assert.equal(normalizeUnderlyingCode("FIN NIFTY"), "FINNIFTY");
    assert.equal(normalizeUnderlyingCode("SENSEX"), "SENSEX");
    assert.equal(normalizeUnderlyingCode("RELIANCE.NS"), "RELIANCE");
  });

  it("reports Dhan-only quant worker health without exposing secrets", () => {
    const h = getWorkerQuantHealth();
    assert.equal(h.status, "ok");
    assert.equal(h.data_source, "dhan");
    assert.ok(h.session.phase.length > 0);
    assert.equal(JSON.stringify(h).includes("accessToken"), false);
  });
});
