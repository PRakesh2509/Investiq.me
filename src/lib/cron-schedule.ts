/**
 * Cloudflare Cron Trigger schedule -> alert hook mapping.
 *
 * Cloudflare evaluates cron expressions in UTC, so every entry documents its IST (UTC+5:30)
 * equivalent. The expressions here MUST match `triggers.crons` in wrangler.jsonc exactly
 * (enforced by src/lib/__tests__/cron-schedule.test.ts).
 *
 * Kept free of app/runtime imports so it can be unit-tested with plain `node --test`.
 */

export type CronJob = {
  /** Cron expression (UTC). */
  cron: string;
  /** Human description including the IST equivalent. */
  description: string;
  /** Hook paths (all POST) invoked in order when the trigger fires. */
  hooks: string[];
};

export const CRON_SECRET_HEADER = "x-cron-secret";

const HOOK_BASE = "/api/public/hooks";

export const CRON_JOBS: readonly CronJob[] = [
  {
    cron: "30,40 3 * * 1-5",
    description:
      "Pre-market 5-index brief & Telegram alert - 09:00 & 09:10 AM IST, Mon-Fri (separate from 09:15-15:30 signals)",
    hooks: [`${HOOK_BASE}/premarket-alert`],
  },
  {
    // 09:30 IST & 13:30 IST Mon-Fri: ipo-alert checks new IPOs twice daily; funds-alert runs Mon 09:30 IST only.
    cron: "0 4,8 * * 1-5",
    description: "IPO alerts (09:30 & 13:30 IST) + Mutual Fund Monday digest (09:30 IST)",
    hooks: [`${HOOK_BASE}/funds-alert`, `${HOOK_BASE}/ipo-alert`],
  },
  {
    // 03:00-10:50 UTC = 08:30-16:20 IST (covers NSE 09:15-15:30; hook skips outside hours)
    cron: "*/10 3-10 * * 1-5",
    description: "Stock & ETF news - every 10 min during market hours, Mon-Fri",
    hooks: [`${HOOK_BASE}/news-alert`],
  },
  {
    // 03:00-11:45 UTC = 08:30-17:15 IST: dispatches F&O sniper (09:15-15:30), RSI (11:45), and post-market (16:15/16:30/16:45).
    // Each hook self-gates to its exact IST window and skips immediately outside it.
    cron: "*/15 3-11 * * 1-5",
    description:
      "NSE session dispatcher: F&O sniper, Daily RSI (11:45 IST), Post-market (16:15-16:45 IST)",
    hooks: [
      `${HOOK_BASE}/ai-trade-alert`,
      `${HOOK_BASE}/rsi-alert`,
      `${HOOK_BASE}/postmarket-alert`,
      `${HOOK_BASE}/premarket-intelligence`,
    ],
  },
  {
    // The hook itself returns {skipped:true} outside 09:30-16:00 ET (US cash session).
    cron: "*/15 13-20 * * 1-5",
    description:
      "US market TradingView best-trades alert - every 15 min during US session, Mon-Fri",
    hooks: [`${HOOK_BASE}/us-market-alert`],
  },
];

export function cronExpressions(): string[] {
  return CRON_JOBS.map((job) => job.cron);
}

export function hooksForCron(cron: string): string[] {
  return CRON_JOBS.find((job) => job.cron === cron)?.hooks ?? [];
}

export type CronHookResult = { hook: string; status: number; ok: boolean; error?: string };

export type RunCronOptions = {
  /** Value for the x-cron-secret header (env.CRON_SECRET). */
  secret?: string;
  /** Builds an absolute URL for a hook path (use appUrl()). */
  urlFor: (path: string) => string;
  /** The app's own fetch handler - no network hop. */
  dispatch: (request: Request) => Promise<Response> | Response;
  log?: Pick<Console, "error" | "warn" | "info">;
};

/** Runs every hook mapped to `cron` sequentially; one failing hook never blocks the others. */
export async function runCronHooks(
  cron: string,
  { secret, urlFor, dispatch, log = console }: RunCronOptions,
): Promise<CronHookResult[]> {
  const hooks = hooksForCron(cron);
  if (hooks.length === 0) {
    log.warn(`[cron] no hooks mapped for "${cron}"`);
    return [];
  }
  if (!secret) {
    log.warn("[cron] CRON_SECRET is not set; hooks that require it will reject this call");
  }

  const results: CronHookResult[] = [];
  for (const hook of hooks) {
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (secret) headers[CRON_SECRET_HEADER] = secret;
      const response = await dispatch(
        new Request(urlFor(hook), { method: "POST", headers, body: "{}" }),
      );
      // Drain the body so the connection/stream is released.
      await response.text().catch(() => "");
      results.push({ hook, status: response.status, ok: response.ok });
      if (!response.ok) log.error(`[cron] ${hook} responded ${response.status}`);
    } catch (error) {
      log.error(`[cron] ${hook} failed`, error);
      results.push({
        hook,
        status: 0,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
