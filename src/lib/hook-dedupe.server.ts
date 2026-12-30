/**
 * Race-safe "send once" dedupe for alert hooks (news_sent, ipo_sent, ai_trade_sent).
 *
 * Durability hierarchy:
 * 1. Supabase table (`news_sent`, `ipo_sent`, `ai_trade_sent`) via SERVICE ROLE key (atomic insert-first PK).
 * 2. AES-GCM Encrypted Cloud Vault (`vault/dedupe-<table>-v1.json`) via BLOB_READ_WRITE_TOKEN.
 * 3. Optional Cloudflare Worker KV binding (`DEDUPE_KV` / `INVESTIQ_KV`).
 * 4. Local Node persistent `.data/hook-dedupe-<table>.json` (when filesystem is writable).
 *
 * If NO durable backend confirms persistence, `claimOnce` degrades loudly and returns
 * `"unavailable"` (recording into in-isolate memory so at least single-worker runs dedupe),
 * letting strict once-ever callers (such as IPO alerts) fail closed instead of spamming duplicates.
 */

import { invalidateVaultCache, readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import { canonicalIpoCompanySlug } from "./ipo-alerts.ts";

export type ClaimResult = "claimed" | "duplicate" | "unavailable";
export type DedupeTable = "news_sent" | "ipo_sent" | "ai_trade_sent";

export interface ClaimOnceOptions {
  aliasKeys?: readonly string[];
}

export interface AlreadySentOptions {
  aliasGroups?: ReadonlyArray<readonly string[]>;
  companyNames?: readonly string[];
}

type LooseClient = {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => PromiseLike<{
      error: { code?: string; message?: string } | null;
    }>;
    delete: () => {
      match: (m: Record<string, unknown>) => PromiseLike<{ error: { message?: string } | null }>;
    };
    select: (cols: string) => {
      in: (
        col: string,
        values: string[],
      ) => PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string } | null;
      }>;
      limit: (count: number) => PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message?: string } | null;
      }>;
    };
  };
};

interface WorkerKvNamespace {
  get: (key: string) => Promise<string | null>;
  put: (key: string, value: string) => Promise<void>;
  delete: (key: string) => Promise<void>;
}

interface StoredDedupeDoc {
  entries: Record<string, { company?: string; sentAt: string }>;
}

const memory = new Set<string>();
const MEMORY_MAX = 2000;
const VAULT_MAX_ENTRIES = 1200;
let warnedUnavailable = false;

function remember(key: string) {
  if (memory.size >= MEMORY_MAX) memory.clear();
  memory.add(key);
}

function rememberAll(table: DedupeTable, keys: readonly string[]) {
  for (const k of keys) {
    if (k) remember(`${table}:${k}`);
  }
}

function allKeysFor(memoryKey: string, aliasKeys?: readonly string[]): string[] {
  return Array.from(new Set([memoryKey, ...(aliasKeys ?? [])].filter(Boolean)));
}

function shouldSkipLocalSideEffects(): boolean {
  return (
    typeof process !== "undefined" &&
    Boolean(process.env["NODE_TEST_CONTEXT"] || process.env["NODE_ENV"] === "test")
  );
}

async function getSupabaseClient(): Promise<LooseClient | null> {
  try {
    const { tryGetServiceClient } = await import("../integrations/supabase/client.server.ts");
    return tryGetServiceClient() as unknown as LooseClient | null;
  } catch (e) {
    console.error("[hook-dedupe] service client import failed:", (e as Error).message);
    return null;
  }
}

function getWorkerKv(): WorkerKvNamespace | null {
  const cfEnv = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  const cand = cfEnv?.DEDUPE_KV ?? cfEnv?.INVESTIQ_KV;
  if (
    cand &&
    typeof (cand as WorkerKvNamespace).get === "function" &&
    typeof (cand as WorkerKvNamespace).put === "function"
  ) {
    return cand as WorkerKvNamespace;
  }
  return null;
}

function vaultPathFor(table: DedupeTable): string {
  return `vault/dedupe-${table}-v1.json`;
}

function pruneDedupeDoc(
  entries: Record<string, { company?: string; sentAt: string }>,
): StoredDedupeDoc {
  const keys = Object.keys(entries);
  if (keys.length <= VAULT_MAX_ENTRIES) return { entries };
  keys.sort((a, b) => (entries[a]?.sentAt ?? "").localeCompare(entries[b]?.sentAt ?? ""));
  const trimCount = keys.length - VAULT_MAX_ENTRIES;
  const pruned: Record<string, { company?: string; sentAt: string }> = {};
  for (let i = trimCount; i < keys.length; i++) {
    const k = keys[i]!;
    pruned[k] = entries[k]!;
  }
  return { entries: pruned };
}

async function readLocalDedupeDoc(table: DedupeTable): Promise<StoredDedupeDoc | null> {
  if (shouldSkipLocalSideEffects()) return null;
  if (typeof process === "undefined" || !process.versions?.node) return null;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", `hook-dedupe-${table}.json`);
    if (!fs.existsSync(file)) return { entries: {} };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as StoredDedupeDoc;
    return { entries: parsed?.entries && typeof parsed.entries === "object" ? parsed.entries : {} };
  } catch {
    return null;
  }
}

async function writeLocalDedupeDoc(table: DedupeTable, doc: StoredDedupeDoc): Promise<boolean> {
  if (shouldSkipLocalSideEffects()) return false;
  if (typeof process === "undefined" || !process.versions?.node) return false;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", `hook-dedupe-${table}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function warnOnce(reason: string) {
  if (warnedUnavailable) return;
  warnedUnavailable = true;
  console.error(
    `[hook-dedupe] DURABLE DEDUPE UNAVAILABLE (${reason}). ` +
      "Set SUPABASE_SERVICE_ROLE_KEY or BLOB_READ_WRITE_TOKEN to guarantee cross-worker persistence.",
  );
}

/**
 * Try to claim `row` in `table` cleanly across all configured durable stores.
 * `"claimed"` => durable persistence succeeded, caller may send.
 * `"duplicate"` => already notified previously, caller must skip.
 * `"unavailable"` => no durable store succeeded (strict callers should skip instead of spamming duplicates).
 */
export async function claimOnce(
  table: DedupeTable,
  row: Record<string, unknown>,
  memoryKey: string,
  options?: ClaimOnceOptions,
): Promise<ClaimResult> {
  const keys = allKeysFor(memoryKey, options?.aliasKeys);
  if (keys.some((k) => memory.has(`${table}:${k}`))) {
    rememberAll(table, keys);
    return "duplicate";
  }

  let durableClaimed = false;
  const companyLabel = typeof row.company === "string" ? row.company : undefined;
  const nowIso = new Date().toISOString();

  // 1. Supabase atomic insert-first check
  const client = await getSupabaseClient();
  if (client) {
    try {
      // For IPO alerts, check any known alias keys / company slug already stored before inserting
      if (table === "ipo_sent" && keys.length > 0) {
        const { data: existingRows } = await client
          .from(table)
          .select("ipo_id, company")
          .limit(500);
        if (Array.isArray(existingRows) && existingRows.length > 0) {
          const wantSet = new Set(keys.map((k) => k.toLowerCase()));
          const wantCoSlug = companyLabel ? canonicalIpoCompanySlug(companyLabel) : "";
          const hit = existingRows.some((r) => {
            const rid = String(r.ipo_id ?? "").trim();
            const rco = typeof r.company === "string" ? canonicalIpoCompanySlug(r.company) : "";
            return (
              (rid && wantSet.has(rid.toLowerCase())) ||
              (rid && wantSet.has(`id:${rid.toLowerCase()}`)) ||
              Boolean(wantCoSlug && rco && wantCoSlug === rco)
            );
          });
          if (hit) {
            rememberAll(table, keys);
            return "duplicate";
          }
        }
      }

      const { error } = await client.from(table).insert(row);
      if (!error) {
        durableClaimed = true;
      } else if (error.code === "23505" || /duplicate key/i.test(error.message ?? "")) {
        rememberAll(table, keys);
        return "duplicate";
      } else {
        warnOnce(`${table} insert failed: ${error.message ?? "unknown"}`);
      }
    } catch (e) {
      warnOnce(`${table} insert threw: ${(e as Error).message}`);
    }
  }

  // 2. Encrypted Cloud Vault durable check + claim
  const vKey = vaultPathFor(table);
  invalidateVaultCache(vKey);
  const vaultRes = await readVaultJson<StoredDedupeDoc>(vKey);
  const vaultEntries: Record<string, { company?: string; sentAt: string }> =
    vaultRes.found && vaultRes.data?.entries ? { ...vaultRes.data.entries } : {};
  if (keys.some((k) => Boolean(vaultEntries[k]))) {
    rememberAll(table, keys);
    return "duplicate";
  }

  // 3. Optional Cloudflare Workers KV binding
  const kv = getWorkerKv();
  if (kv) {
    try {
      const checks = await Promise.all(keys.map((k) => kv.get(`${table}:${k}`)));
      if (checks.some(Boolean)) {
        rememberAll(table, keys);
        return "duplicate";
      }
    } catch {
      /* non-fatal */
    }
  }

  // 4. Local filesystem durable check (when Node FS writable)
  const localDoc = await readLocalDedupeDoc(table);
  if (localDoc && keys.some((k) => Boolean(localDoc.entries[k]))) {
    rememberAll(table, keys);
    return "duplicate";
  }

  // Persist into Cloud Vault, KV, and Local FS alongside Supabase
  for (const k of keys) {
    vaultEntries[k] = { company: companyLabel, sentAt: nowIso };
  }
  const vaultSaved = await writeVaultJson(vKey, pruneDedupeDoc(vaultEntries));
  if (vaultSaved) durableClaimed = true;

  if (kv) {
    try {
      await Promise.all(keys.map((k) => kv.put(`${table}:${k}`, nowIso)));
      durableClaimed = true;
    } catch {
      /* non-fatal */
    }
  }

  if (localDoc) {
    const nextLocal = { ...localDoc.entries };
    for (const k of keys) {
      nextLocal[k] = { company: companyLabel, sentAt: nowIso };
    }
    if (await writeLocalDedupeDoc(table, pruneDedupeDoc(nextLocal))) {
      durableClaimed = true;
    }
  }

  rememberAll(table, keys);
  if (durableClaimed) return "claimed";

  if (!client) warnOnce("service client, Cloud Vault, KV, and local store unavailable");
  return "unavailable";
}

/** Undo a claim after a failed delivery so the next run retries. Never throws. */
export async function releaseClaim(
  table: DedupeTable,
  match: Record<string, unknown>,
  memoryKey: string,
  options?: ClaimOnceOptions,
): Promise<void> {
  const keys = allKeysFor(memoryKey, options?.aliasKeys);
  for (const k of keys) memory.delete(`${table}:${k}`);

  try {
    const client = await getSupabaseClient();
    if (client) {
      const { error } = await client.from(table).delete().match(match);
      if (error) console.error(`[hook-dedupe] release ${table} failed:`, error.message);
    }
  } catch (e) {
    console.error(`[hook-dedupe] release ${table} threw:`, (e as Error).message);
  }

  try {
    const vKey = vaultPathFor(table);
    invalidateVaultCache(vKey);
    const vaultRes = await readVaultJson<StoredDedupeDoc>(vKey);
    if (vaultRes.found && vaultRes.data?.entries) {
      const next = { ...vaultRes.data.entries };
      let changed = false;
      for (const k of keys) {
        if (k in next) {
          delete next[k];
          changed = true;
        }
      }
      if (changed) await writeVaultJson(vKey, { entries: next });
    }
  } catch {
    /* non-fatal */
  }

  const kv = getWorkerKv();
  if (kv) {
    await Promise.all(keys.map((k) => kv.delete(`${table}:${k}`).catch(() => {})));
  }

  const localDoc = await readLocalDedupeDoc(table);
  if (localDoc) {
    const next = { ...localDoc.entries };
    let changed = false;
    for (const k of keys) {
      if (k in next) {
        delete next[k];
        changed = true;
      }
    }
    if (changed) await writeLocalDedupeDoc(table, { entries: next });
  }
}

/** Read-side pre-filter across memory, Supabase, Cloud Vault, KV, and local store. */
export async function alreadySent(
  table: "news_sent" | "ipo_sent",
  column: "guid" | "ipo_id",
  values: string[],
  options?: AlreadySentOptions,
): Promise<Set<string>> {
  const seen = new Set<string>();
  const flatValues = Array.from(
    new Set([...values, ...(options?.aliasGroups?.flat() ?? [])].filter(Boolean)),
  );
  if (!flatValues.length) return seen;

  for (const v of flatValues) {
    if (memory.has(`${table}:${v}`)) seen.add(v);
  }

  try {
    const client = await getSupabaseClient();
    if (client) {
      if (table === "ipo_sent") {
        const { data, error } = await client.from(table).select("ipo_id, company").limit(500);
        if (error) {
          console.error(`[hook-dedupe] read ${table} failed:`, error.message);
        } else {
          const slugToValues = new Map<string, string[]>();
          for (const rawCo of options?.companyNames ?? []) {
            const slug = canonicalIpoCompanySlug(rawCo);
            if (slug) slugToValues.set(slug, [...(slugToValues.get(slug) ?? []), `co:${slug}`]);
          }
          for (const r of data ?? []) {
            const rid = String(r.ipo_id ?? "").trim();
            if (rid) {
              seen.add(rid);
              seen.add(`id:${rid.toLowerCase()}`);
            }
            const rco = typeof r.company === "string" ? canonicalIpoCompanySlug(r.company) : "";
            if (rco) {
              seen.add(`co:${rco}`);
              for (const mapped of slugToValues.get(rco) ?? []) seen.add(mapped);
            }
          }
        }
      } else {
        const { data, error } = await client.from(table).select(column).in(column, values);
        if (error) {
          console.error(`[hook-dedupe] read ${table} failed:`, error.message);
        } else {
          for (const r of data ?? []) seen.add(String(r[column]));
        }
      }
    }
  } catch (e) {
    console.error(`[hook-dedupe] read ${table} threw:`, (e as Error).message);
  }

  try {
    const vKey = vaultPathFor(table);
    invalidateVaultCache(vKey);
    const vaultRes = await readVaultJson<StoredDedupeDoc>(vKey);
    if (vaultRes.found && vaultRes.data?.entries) {
      for (const k of Object.keys(vaultRes.data.entries)) seen.add(k);
    }
  } catch {
    /* non-fatal */
  }

  const kv = getWorkerKv();
  if (kv) {
    try {
      const hits = await Promise.all(
        flatValues.slice(0, 60).map(async (k) => ((await kv.get(`${table}:${k}`)) ? k : null)),
      );
      for (const h of hits) if (h) seen.add(h);
    } catch {
      /* non-fatal */
    }
  }

  const localDoc = await readLocalDedupeDoc(table);
  if (localDoc) {
    for (const k of Object.keys(localDoc.entries)) seen.add(k);
  }

  return seen;
}
