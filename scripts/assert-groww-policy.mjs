import fs from "node:fs";
import path from "node:path";

const FORBIDDEN_PATTERNS = [
  { name: "yahoo", regex: /yahoo/i },
  { name: "yfinance", regex: /yfinance/i },
  { name: "finance.yahoo", regex: /finance\.yahoo/i },
  { name: "dhan-word", regex: /\bdhan(?:hq)?\b/i },
  { name: "dhan-env", regex: /dhan_(?:access_token|client_id|api_key)/i },
  { name: "dhan-host", regex: /api\.dhan\.co|dhan\.co/i },
  {
    name: "groww-personal-endpoint",
    regex: /\b(?:getGrowwHoldings|fetchGrowwHoldings|fetchGrowwPortfolio|fetchGrowwPositions|fetchGrowwFunds)\b/i,
  },
  {
    name: "groww-personal-path",
    regex: /https?:\/\/[^\s"'`]*groww[^\s"'`]*\/(?:holdings|positions|funds|balance|profile|account|orders|trades|margin|portfolio|bank|payment)/i,
  },
];

const INCLUDE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".sql",
  ".yml",
  ".yaml",
  ".md",
]);

const IGNORE_DIRS = new Set([
  "node_modules",
  ".venv",
  ".git",
  ".output",
  "dist",
  ".wrangler",
  ".vercel",
  ".nitro",
  ".tanstack",
  "__pycache__",
]);

const ALLOWED_FILES = new Set([
  path.normalize("scripts/assert-groww-policy.mjs"),
  path.normalize("scripts/assert-no-yahoo.mjs"),
  path.normalize("src/lib/__tests__/groww-allowlist-and-migration.test.ts"),
  path.normalize("src/lib/groww-allowlist.ts"),
  path.normalize("quant-engine/app/groww/allowlist.py"),
  path.normalize("quant-engine/tests/test_groww_allowlist.py"),
  path.normalize("quant-engine/tests/test_groww_migration.py"),
  path.normalize("supabase/migrations/20261201120000_quant_fno_engine_tables.sql"),
  path.normalize("supabase/migrations/20261202120000_broker_credentials.sql"),
  path.normalize("supabase/migrations/20261203120000_groww_market_data_migration.sql"),
]);

const DOCUMENTATION_ALLOW_FILES = new Set([
  path.normalize("README.md"),
]);

function walk(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, results);
    } else if (INCLUDE_EXTS.has(path.extname(entry.name)) || entry.name === ".env.example") {
      results.push(fullPath);
    }
  }
  return results;
}

const repoRoot = process.cwd();
const files = walk(repoRoot);
let violations = 0;

for (const file of files) {
  const relPath = path.relative(repoRoot, file);
  const normRel = path.normalize(relPath);
  if (ALLOWED_FILES.has(normRel)) continue;

  const content = fs.readFileSync(file, "utf8");
  const lines = content.split(/\r?\n/);

  lines.forEach((line, idx) => {
    for (const pat of FORBIDDEN_PATTERNS) {
      if (DOCUMENTATION_ALLOW_FILES.has(normRel) && pat.name === "dhan-word") {
        // README migration notes may explain Dhan removal, but must not include Dhan credentials or hosts.
        continue;
      }
      if (pat.regex.test(line)) {
        console.error(`[FORBIDDEN: ${pat.name}] ${relPath}:${idx + 1}: ${line.trim()}`);
        violations += 1;
      }
    }
  });
}

if (violations > 0) {
  console.error(`\nFAILED: Found ${violations} forbidden reference(s). Groww Market Data policy violated.`);
  process.exit(1);
} else {
  console.log("✅ PASSED: Groww Market Data policy verified (Zero Yahoo, Zero Dhan integration, Zero personal Groww endpoints).");
}
