import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const html = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

if (scripts.length !== 1) {
  console.error(`Expected exactly one inline <script> block in site/index.html, found ${scripts.length}`);
  process.exit(1);
}

if (/<script[\s>]/i.test(scripts[0])) {
  console.error("Inline script block in site/index.html still contains a nested <script> tag");
  process.exit(1);
}

const outFile = join(tmpdir(), "storeback-site-index-inline.js");
writeFileSync(outFile, scripts[0]);
const checked = spawnSync(process.execPath, ["--check", outFile], { encoding: "utf8" });
if (checked.status !== 0) {
  process.stderr.write(checked.stderr || checked.stdout || "node --check failed\n");
  process.exit(checked.status || 1);
}

console.log("site/index.html inline JavaScript parses cleanly");
