import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CRON_JOBS,
  CRON_SECRET_HEADER,
  cronExpressions,
  hooksForCron,
  runCronHooks,
} from "../cron-schedule.ts";

function readWranglerCrons(): string[] {
  const raw = readFileSync(new URL("../../../wrangler.jsonc", import.meta.url), "utf8");
  // Strip whole-line // comments and trailing commas (jsonc).
  const json = raw.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1");
  return (JSON.parse(json) as { triggers: { crons: string[] } }).triggers.crons;
}

test("cron expressions in wrangler.jsonc match CRON_JOBS", () => {
  assert.deepEqual([...readWranglerCrons()].sort(), [...cronExpressions()].sort());
});

test("every cron expression is unique, within Workers Free 5-trigger limit, and maps to existing hooks", () => {
  assert.ok(
    CRON_JOBS.length <= 5,
    `Cloudflare Workers Free allows <= 5 cron triggers (got ${CRON_JOBS.length})`,
  );
  assert.equal(new Set(cronExpressions()).size, CRON_JOBS.length);
  for (const job of CRON_JOBS) {
    assert.ok(job.hooks.length > 0);
    for (const hook of job.hooks) assert.match(hook, /^\/api\/public\/hooks\/[a-z-]+$/);
  }
});

test("runCronHooks POSTs each hook with the secret header and survives failures", async () => {
  const cron = "30,40 3 * * 1-5";
  const seen: Array<{ url: string; method: string; secret: string | null }> = [];
  const results = await runCronHooks(cron, {
    secret: "s3cret",
    urlFor: (path) => `https://example.test${path}`,
    log: { error() {}, warn() {}, info() {} },
    dispatch: async (request) => {
      seen.push({
        url: request.url,
        method: request.method,
        secret: request.headers.get(CRON_SECRET_HEADER),
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });

  assert.deepEqual(
    seen.map((s) => s.url),
    hooksForCron(cron).map((p) => `https://example.test${p}`),
  );
  assert.ok(seen.every((s) => s.method === "POST" && s.secret === "s3cret"));
  assert.deepEqual(
    results.map((r) => r.ok),
    [true],
  );

  // Failure handling verification
  const failedResults = await runCronHooks("*/15 3-11 * * 1-5", {
    secret: "s3cret",
    urlFor: (path) => `https://example.test${path}`,
    log: { error() {}, warn() {}, info() {} },
    dispatch: async () => {
      throw new Error("hook network error");
    },
  });
  assert.ok(failedResults.length >= 1 && failedResults.every((r) => !r.ok));
});

test("runCronHooks ignores unknown cron expressions", async () => {
  const results = await runCronHooks("* * * * *", {
    urlFor: (p) => p,
    dispatch: () => assert.fail("must not dispatch"),
    log: { error() {}, warn() {}, info() {} },
  });
  assert.deepEqual(results, []);
});
