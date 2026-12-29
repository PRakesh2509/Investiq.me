#!/usr/bin/env node
/**
 * CI / Pre-commit Policy Guardrail:
 * 1. Enforces ZERO Yahoo Finance hosts or modules anywhere in source/tests.
 * 2. Enforces ZERO Dhan market data provider code in active source/tests.
 * 3. Permits dual concurrent market-data-only providers: Upstox (Stocks/F&O) & Groww (ETFs),
 *    while blocking any personal account, Demat holdings, portfolio, or order execution URLs.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

const SCAN_DIRS = ["src", "quant-engine", "scripts", ".github"];
const ALLOWED_LEGACY_FILES = new Set(["scripts/assert-upstox-policy.mjs"]);

const FORBIDDEN_PATTERNS = [
  { name: "Yahoo Finance URL", regex: /query[12]?\.finance\.yahoo\.com/i },
  { name: "Yahoo Python library", regex: /\byfinance\b/i },
  { name: "DhanHQ API host", regex: /api\.dhan\.co/i },
];

const UPSTOX_PERSONAL_LEAKS = [
  /api\.upstox\.com\/v\d+\/user\b/i,
  /api\.upstox\.com\/v\d+\/portfolio\b/i,
  /api\.upstox\.com\/v\d+\/order\b/i,
  /api\.upstox\.com\/v\d+\/charges\b/i,
  /api\.groww\.in\/v\d+\/user\b/i,
  /api\.groww\.in\/v\d+\/holdings\b/i,
  /api\.groww\.in\/v\d+\/portfolio\b/i,
  /api\.groww\.in\/v\d+\/orders\b/i,
  /api\.groww\.in\/v\d+\/margin\b/i,
];

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".output",
  ".vercel",
  "dist",
  ".venv",
  "__pycache__",
  ".pytest_cache",
]);

const violations = [];

function walk(dirRel) {
  const full = path.join(ROOT, dirRel);
  if (!fs.existsSync(full)) return;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel.replace(/\\/g, "/"), entry.name);
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      walk(rel);
      continue;
    }
    if (!/\.(ts|tsx|js|mjs|cjs|py|json|ya?ml|sql)$/i.test(entry.name)) continue;
    if (ALLOWED_LEGACY_FILES.has(rel)) continue;
    if (/^supabase\/migrations\/2026120[123]/.test(rel)) continue;

    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const { name, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(text)) {
        violations.push(`${rel}: forbidden reference (${name})`);
      }
    }
    for (const regex of UPSTOX_PERSONAL_LEAKS) {
      if (regex.test(text)) {
        violations.push(`${rel}: forbidden Upstox personal/order endpoint (${regex})`);
      }
    }
  }
}

for (const dir of SCAN_DIRS) {
  walk(dir);
}

const tsAllowlist = path.join(ROOT, "src/lib/upstox-allowlist.ts");
const pyAllowlist = path.join(ROOT, "quant-engine/providers/upstox/allowlist.py");
if (!fs.existsSync(tsAllowlist) || !fs.existsSync(pyAllowlist)) {
  violations.push("Missing Upstox personal-data exclusion allowlist module.");
}

if (violations.length > 0) {
  console.error("Upstox Policy Check FAILED:");
  for (const v of violations) console.error("  -", v);
  process.exit(1);
}

console.log("OK: InvestIQ Upstox Market Data Policy & Personal-Data Exclusion verified.");
