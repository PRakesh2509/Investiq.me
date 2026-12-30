import { defineApiRoute } from "../../../../lib/api-route.ts";
import { getLiveIpos } from "@/lib/rpc/ipos.server";
import { researchIpo } from "@/lib/ipo-research.server";
import { formatResearchForTelegram } from "@/lib/ipo-research";
import { buildIpoDedupeKeys, selectAlertCandidateIpos } from "@/lib/ipo-alerts";
import { hookFailure, hookResponse, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { getBotToken, resolveChatIds, sendToMany } from "@/lib/telegram.server";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_IPOS_PER_RUN = 6;

export const Route = defineApiRoute("/api/public/hooks/ipo-alert")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await requireCronAuth(request);
        if (denied) return denied;
        try {
          const token = getBotToken();
          if (!token) return hookFailure("TELEGRAM_BOT_TOKEN not configured", 503);

          const live = await getLiveIpos();
          const IPOS = live.ipos;
          if (IPOS.length === 0) {
            return hookResponse({ sent: 0, skipped: 1, errors: [], reason: "no IPOs" });
          }

          // Strict once-per-IPO deduplication: `force`/`bypassWeekend` bypasses Sat/Sun gating only,
          // NEVER bypassing once-ever IPO dedupe unless `allowDuplicateResend: true` is explicitly set.
          const body = await readJsonBody<{
            force?: boolean;
            bypassWeekend?: boolean;
            allowDuplicateResend?: boolean;
            match?: string;
            all?: boolean;
            chatIds?: string[];
          }>(request);
          const bypassWeekend = Boolean(body.bypassWeekend || body.force);
          const allowDuplicateResend = body.allowDuplicateResend === true;

          const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
          const day = istNow.getUTCDay();
          if (!bypassWeekend && (day === 0 || day === 6)) {
            return hookResponse({
              sent: 0,
              skipped: 1,
              errors: [],
              reason: "weekend (Mon-Fri only)",
            });
          }
          const chatIds = resolveChatIds(body.chatIds);
          const { alreadySent, claimOnce, releaseClaim } = await import("@/lib/hook-dedupe.server");

          let candidates = body.all ? IPOS : selectAlertCandidateIpos(IPOS);
          if (typeof body.match === "string" && body.match) {
            const q = body.match.toLowerCase();
            candidates = IPOS.filter(
              (i) => i.company.toLowerCase().includes(q) || i.id.toLowerCase().includes(q),
            );
          }

          if (candidates.length === 0) {
            return hookResponse({
              sent: 0,
              skipped: 1,
              errors: [],
              reason: "no open or upcoming IPOs",
              scanned: 0,
            });
          }

          // Filter already-notified IPOs across ALL canonical keys BEFORE batch capping
          let targets = candidates;
          if (!allowDuplicateResend) {
            const keyBundles = candidates.map((ipo) => ({ ipo, keys: buildIpoDedupeKeys(ipo) }));
            const seen = await alreadySent(
              "ipo_sent",
              "ipo_id",
              keyBundles.map((b) => b.keys.primaryId),
              {
                aliasGroups: keyBundles.map((b) => b.keys.aliasKeys),
                companyNames: keyBundles.map((b) => b.ipo.company),
              },
            );
            targets = keyBundles
              .filter(({ keys }) => !keys.aliasKeys.some((k) => seen.has(k)))
              .map(({ ipo }) => ipo);
          }

          if (targets.length === 0) {
            return hookResponse({
              sent: 0,
              skipped: candidates.length,
              errors: [],
              reason: "all candidate IPOs already notified once",
              scanned: candidates.length,
            });
          }

          const batchTargets = targets.slice(0, MAX_IPOS_PER_RUN);
          let sent = 0;
          let skipped = candidates.length - targets.length;
          let processed = 0;
          let dedupeUnavailable = false;
          const errors: string[] = [];

          for (const ipo of batchTargets) {
            const keys = buildIpoDedupeKeys(ipo);
            let claimed = false;
            try {
              if (!allowDuplicateResend) {
                const claim = await claimOnce(
                  "ipo_sent",
                  { ipo_id: keys.primaryId, company: ipo.company },
                  keys.primaryId,
                  { aliasKeys: keys.aliasKeys },
                );
                if (claim === "duplicate") {
                  skipped++;
                  continue;
                }
                if (claim === "unavailable") {
                  // Fail CLOSED: never risk notifying the same IPO twice when durable dedupe is offline
                  dedupeUnavailable = true;
                  skipped += batchTargets.length - processed;
                  break;
                }
                claimed = true;
              }
              const research = await researchIpo(ipo);
              const text = formatResearchForTelegram(research, ipo);
              const res = await sendToMany(token, chatIds, text, { delayMs: 400 });
              sent += res.delivered;
              errors.push(...res.errors);
              processed++;
              if (res.delivered === 0 && claimed) {
                await releaseClaim("ipo_sent", { ipo_id: keys.primaryId }, keys.primaryId, {
                  aliasKeys: keys.aliasKeys,
                });
              }
            } catch (e) {
              errors.push(`${ipo.company}: ${(e as Error).message}`);
              if (claimed) {
                await releaseClaim("ipo_sent", { ipo_id: keys.primaryId }, keys.primaryId, {
                  aliasKeys: keys.aliasKeys,
                });
              }
            }
            await sleep(1200);
          }

          return hookResponse({
            sent,
            skipped,
            errors,
            delivered: sent,
            processed,
            scanned: candidates.length,
            recipients: chatIds.length,
            dedupe: dedupeUnavailable ? "unavailable" : "ok",
            ...(dedupeUnavailable
              ? {
                  reason:
                    "Durable IPO dedupe unavailable (configure SUPABASE_SERVICE_ROLE_KEY or BLOB_READ_WRITE_TOKEN); blocked send so each IPO notifies at most once.",
                }
              : {}),
          });
        } catch (e) {
          console.error("[ipo-alert]", (e as Error).message);
          return hookFailure((e as Error).message);
        }
      },
    },
  },
});
