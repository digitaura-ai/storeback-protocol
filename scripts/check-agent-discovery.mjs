import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

const requiredPaths = [
  "Agentic / MCP",
  "Websites & Edge",
  "Magento & E-Commerce",
  "Sell Without Gladice",
];

const requiredPathIds = [
  "agentic_mcp",
  "websites_edge",
  "magento_ecommerce",
  "sell_without_gladice",
];

function read(relPath) {
  return readFileSync(resolve(root, relPath), "utf8");
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const llmsOrg = read("site/llms.txt");
const llmsRadar = read("site-radar/llms.txt");
if (!llmsOrg.trim()) fail("site/llms.txt is empty");
if (!llmsRadar.trim()) fail("site-radar/llms.txt is empty");
if (llmsOrg !== llmsRadar) fail("site/llms.txt and site-radar/llms.txt drifted");
if (!llmsOrg.startsWith("# Storeback")) fail("llms.txt must start with an H1 title");
for (const name of requiredPaths) {
  if (!llmsOrg.includes(name)) fail(`llms.txt missing integration path: ${name}`);
}

const jsonOrgRaw = read("site/.well-known/storeback.json");
const jsonRadarRaw = read("site-radar/.well-known/storeback.json");
if (jsonOrgRaw !== jsonRadarRaw) {
  fail("site and site-radar /.well-known/storeback.json drifted");
}

let manifest;
try {
  manifest = JSON.parse(jsonOrgRaw);
} catch (err) {
  fail(`storeback.json is not valid JSON: ${err.message}`);
}

if (manifest.protocol !== "RFC-0402") fail("protocol must be RFC-0402");
if (manifest.version !== "1.2") fail("version must be 1.2");
if (manifest.header_prefix !== "X-Storeback-") fail("header_prefix must be X-Storeback-");
if (!manifest.relay || typeof manifest.relay !== "object") fail("relay object is required");
if (!manifest.demo_node || typeof manifest.demo_node !== "object") fail("demo_node object is required");
if (!Array.isArray(manifest.integration_paths)) fail("integration_paths must be an array");

const names = manifest.integration_paths.map((item) => item.name);
const ids = manifest.integration_paths.map((item) => item.id);
for (const name of requiredPaths) {
  if (!names.includes(name)) fail(`integration_paths missing name: ${name}`);
}
for (const id of requiredPathIds) {
  if (!ids.includes(id)) fail(`integration_paths missing id: ${id}`);
}

const schema = JSON.parse(read("schemas/well-known-storeback.schema.json"));
if (schema.$id !== "https://storeback.org/schemas/well-known-storeback.schema.json") {
  fail("well-known schema $id mismatch");
}
const siteSchema = read("site/schemas/well-known-storeback.schema.json");
if (siteSchema !== read("schemas/well-known-storeback.schema.json")) {
  fail("site/schemas/well-known-storeback.schema.json drifted from schemas/");
}

console.log("agent discovery contract is present, valid, and in sync");
