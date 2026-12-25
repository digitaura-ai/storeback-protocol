import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Wave 2A: storeback.org ships external scripts only (strict CSP, script-src 'self').
// Fail on any inline <script> block (CSP script-src 'self' blocks it), and syntax-check
// every same-origin external script referenced by site/index.html.
const siteDir = new URL("../site/", import.meta.url);
const html = readFileSync(new URL("index.html", siteDir), "utf8");

let failed = false;
function fail(message) {
  console.error(message);
  failed = true;
}

function checkSource(label, source) {
  if (/<script[\s>]/i.test(source)) {
    fail(label + " contains a nested <script> tag");
    return;
  }
  const outFile = join(tmpdir(), "storeback-site-" + label.replace(/[^a-z0-9]+/gi, "-") + ".js");
  const { writeFileSync } = require("node:fs");
  writeFileSync(outFile, source);
  const checked = spawnSync(process.execPath, ["--check", outFile], { encoding: "utf8" });
  if (checked.status !== 0) {
    fail(label + " failed node --check\n" + (checked.stderr || checked.stdout || ""));
  }
}

const { createRequire } = await import("node:module");
const require = createRequire(import.meta.url);

const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
if (inline.length > 0) fail(`site/index.html has ${inline.length} inline <script> block(s); CSP script-src 'self' forbids inline scripts`);

const external = [...html.matchAll(/<script[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'>]+))[^>]*>/g)].map((m) => m[1] || m[2] || m[3]);
if (inline.length === 0 && external.length === 0) fail("site/index.html has no scripts");
for (const src of external) {
  if (/^https?:\/\//i.test(src)) {
    fail("site/index.html loads a cross-origin script: " + src);
    continue;
  }
  const rel = src.replace(/^\//, "");
  const file = new URL(rel, siteDir);
  if (!existsSync(file)) {
    fail("Missing script referenced by site/index.html: " + src);
    continue;
  }
  checkSource(rel, readFileSync(file, "utf8"));
}

if (/[\s"']on[a-z]+\s*=/i.test(html)) fail("site/index.html contains inline on* event handler attributes");
if (/\sstyle\s*=/i.test(html)) fail("site/index.html contains inline style attributes (CSP style-src 'self')");

const h1Count = (html.match(/<h1[\s>]/gi) || []).length;
if (h1Count !== 1) fail("site/index.html must contain exactly one <h1>, found " + h1Count);

if (failed) process.exit(1);
console.log(
  "site/index.html scripts parse cleanly (" + inline.length + " inline, " + external.length + " external); no inline handlers; one <h1>",
);
