import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = process.cwd();
const syntaxFiles = [
  "src/worker.js",
  "public/app.js",
  "public/kixa-router.js",
  "public/film-exporter.js",
  "public/sw.js",
];
const requiredFiles = [
  "wrangler.jsonc",
  "public/index.html",
  "public/styles.css",
  "public/manifest.webmanifest",
  "public/vendor/mp4-muxer.mjs",
];

let failed = false;

for (const file of [...syntaxFiles, ...requiredFiles]) {
  if (!existsSync(resolve(root, file))) {
    console.error(`[FAIL] Missing required file: ${file}`);
    failed = true;
  }
}

for (const file of syntaxFiles) {
  if (!existsSync(resolve(root, file))) continue;
  const result = spawnSync(process.execPath, ["--check", file], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    console.error(`[FAIL] JavaScript syntax: ${file}`);
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    failed = true;
  } else {
    console.log(`[PASS] JavaScript syntax: ${file}`);
  }
}

if (existsSync(resolve(root, "public/index.html"))) {
  const html = await (await import("node:fs/promises")).readFile(
    resolve(root, "public/index.html"),
    "utf8"
  );
  const refs = [...html.matchAll(/(?:src|href)=[\"'](\/[^\"']*)[\"']/g)]
    .map((match) => match[1].split(/[?#]/, 1)[0])
    .filter((path) => path && path !== "/");

  for (const ref of new Set(refs)) {
    const target = resolve(root, "public", ref.replace(/^\//, ""));
    if (!existsSync(target)) {
      console.error(`[FAIL] Missing local asset referenced by index.html: ${ref}`);
      failed = true;
    }
  }
  if (!failed) console.log("[PASS] Local assets referenced by index.html");
}

if (failed) {
  console.error("\nBachStudio pre-deploy checks failed.");
  process.exit(1);
}

console.log("\nBachStudio pre-deploy checks passed.");
