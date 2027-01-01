#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const wranglerPath = path.resolve("wrangler.jsonc");
const raw = fs.readFileSync(wranglerPath, "utf8");

if (!raw.includes('"PROJECTS_KV"')) {
  console.log("Checking or creating Cloudflare KV namespace PROJECTS_KV for cross-device sync...");
  try {
    const listOut = execSync("npx wrangler kv namespace list", { encoding: "utf8" });
    const list = JSON.parse(listOut);
    let existing = list.find((ns) => ns.title && ns.title.includes("PROJECTS_KV"));
    let kvId = existing?.id;

    if (!kvId) {
      const createOut = execSync("npx wrangler kv namespace create PROJECTS_KV", { encoding: "utf8" });
      const idMatch = createOut.match(/"id"\s*:\s*"([a-f0-9]+)"/i);
      if (idMatch) kvId = idMatch[1];
    }

    if (kvId) {
      const stripped = raw.replace(/\/\/.*$/gm, "").trim();
      const cfg = JSON.parse(stripped);
      cfg.kv_namespaces = [{ binding: "PROJECTS_KV", id: kvId }];
      fs.writeFileSync(wranglerPath, JSON.stringify(cfg, null, 2) + "\n");
      console.log(`Bound PROJECTS_KV (${kvId}) in wrangler.jsonc`);
    }
  } catch (err) {
    console.warn("Proceeding without KV auto-binding (device local storage remains active):", err.message);
  }
}

execSync("npx wrangler deploy", { stdio: "inherit" });
