import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getWorkerQuantHealth, normalizeUnderlyingCode } from "../quant-worker.server.ts";

describe("Cloudflare Worker Quant Endpoints Helper", () => {
  it("normalizes NSE/BSE index labels to clean Groww symbols", () => {
    assert.equal(normalizeUnderlyingCode("NIFTY 50"), "NIFTY");
    assert.equal(normalizeUnderlyingCode("BANK NIFTY"), "BANKNIFTY");
    assert.equal(normalizeUnderlyingCode("Nifty Bank"), "BANKNIFTY");
    assert.equal(normalizeUnderlyingCode("FIN NIFTY"), "FINNIFTY");
    assert.equal(normalizeUnderlyingCode("SENSEX"), "SENSEX");
    assert.equal(normalizeUnderlyingCode("RELIANCE.NS"), "RELIANCE");
  });

  it("reports Groww-backed quant worker health without exposing secrets", () => {
    const h = getWorkerQuantHealth();
    assert.equal(h.status, "ok");
    assert.equal(h.data_source, "groww");
    assert.ok(h.session.phase.length > 0);
    const json = JSON.stringify(h);
    assert.equal(json.includes("accessToken"), false);
    assert.equal(json.includes("apiSecret"), false);
    assert.equal(json.includes("totpSecret"), false);
    assert.equal("dhan_trading_api" in h, false);
  });
});
