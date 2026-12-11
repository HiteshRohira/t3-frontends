#!/usr/bin/env node
// One command to build and publish every frontend for a stable T3 Code release:
//   npm run release -- 0.1.16 [--t3code ../t3code] [--dry-run]
// It makes a temporary checkout of the tag next to your T3 Code clone and removes it afterwards.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

const repoRoot = path.resolve(import.meta.dirname, "..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    t3code: { type: "string", default: process.env.T3CODE_REPO ?? path.join(repoRoot, "..", "t3code") },
    "dry-run": { type: "boolean", default: false },
  },
});

const version = positionals[0]?.replace(/^v/, "");
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: npm run release -- <stable version, e.g. 0.1.16> [--t3code <clone>] [--dry-run]");
  process.exit(2);
}
const tag = `v${version}`;
const clone = path.resolve(values.t3code);
if (!fs.existsSync(path.join(clone, ".git"))) {
  console.error(`No T3 Code clone at ${clone}. Pass --t3code <path> or set T3CODE_REPO.`);
  process.exit(2);
}

function run(command, args, cwd = repoRoot) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

const checkout = path.join(path.dirname(clone), `t3code-release-${version}`);
run("git", ["-C", clone, "fetch", "--tags", "--quiet", "origin"]);
run("git", ["-C", clone, "worktree", "add", "--detach", checkout, tag]);
try {
  run("node", [
    path.join(repoRoot, "scripts", "build.mjs"),
    "--source", checkout,
    "--tag", tag,
    "--out", path.join(repoRoot, "out", tag),
    ...(values["dry-run"] ? [] : ["--publish"]),
  ]);
} finally {
  run("git", ["-C", clone, "worktree", "remove", "--force", checkout]);
}
