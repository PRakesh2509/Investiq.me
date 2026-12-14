import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchQuantGeekView, fetchQuantTerminal } from "../quant-client.ts";

describe("Quant client resilient fetch retries", () => {
  it("retries automatically once on transient Failed to fetch errors", async () => {
    const origFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("Failed to fetch");
      }
      return new Response(
        JSON.stringify({ available: true, status: "LIVE", underlying: "NIFTY" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }) as typeof fetch;

    try {
      const term = await fetchQuantTerminal({ underlying: "NIFTY 50" });
      assert.equal(calls, 2);
      assert.equal(term.available, true);

      calls = 0;
      const gv = await fetchQuantGeekView({ underlying: "BANK NIFTY" });
      assert.equal(calls, 2);
      assert.equal(gv.available, true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
