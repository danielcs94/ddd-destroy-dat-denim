#!/usr/bin/env node
/* =========================================================
   Cache-busting: stamps css/ and js/ links in every page with ?v=<timestamp>
   so browsers fetch the new files right after a publish
   (GitHub Pages lets them keep old CSS/JS for 10 minutes otherwise).
   Run before committing:  node tools/bump-version.mjs
   ========================================================= */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const v = new Date().toISOString().replace(/\D/g, "").slice(0, 12); // yyyymmddhhmm
for (const file of readdirSync(root).filter(f => f.endsWith(".html"))) {
  const p = join(root, file);
  const before = readFileSync(p, "utf8");
  const after = before.replace(/((?:href|src)="(?:css|js)\/[^"?]+)(?:\?v=[^"]*)?"/g, `$1?v=${v}"`);
  if (after !== before) { writeFileSync(p, after); console.log(`✓ ${file}`); }
}
console.log(`version ${v}`);
