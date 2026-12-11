#!/usr/bin/env node
// Builds every frontend against one stable T3 Code release, and optionally publishes the builds.
// Usage: node scripts/build.mjs --source <t3code checkout at the tag> --tag <vX.Y.Z> --out <dir> [--only <name>] [--publish]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

const repoRoot = path.resolve(import.meta.dirname, "..");
const { values } = parseArgs({
  options: {
    source: { type: "string" },
    tag: { type: "string" },
    out: { type: "string" },
    only: { type: "string", multiple: true },
    publish: { type: "boolean", default: false },
  },
});
if (!values.source || !values.tag || !values.out) {
  console.error("Usage: build.mjs --source <checkout> --tag <vX.Y.Z> --out <dir> [--only <name>] [--publish]");
  process.exit(2);
}
if (!/^v\d+\.\d+\.\d+$/.test(values.tag)) {
  console.error(`${values.tag} isn't a stable release tag. t3f only builds stable releases (vX.Y.Z).`);
  process.exit(2);
}

const source = path.resolve(values.source);
const out = path.resolve(values.out);
const web = path.join(source, "apps", "web");

function run(command, args, cwd, { quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: quiet ? "pipe" : "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function git(...args) {
  return run("git", ["-C", source, ...args], source, { quiet: true });
}

function resetSource() {
  git("reset", "--hard", "-q");
  git("clean", "-fdq", "--", ".");
}

const head = git("rev-parse", "HEAD^{commit}").output.trim();
const tagCommit = git("rev-parse", `${values.tag}^{commit}`).output.trim();
if (!head || head !== tagCommit) {
  console.error(`${source} isn't checked out at ${values.tag}.`);
  process.exit(2);
}
if (git("status", "--porcelain", "--untracked-files=no").output.trim()) {
  console.error(`${source} has uncommitted changes. Use a dedicated build checkout.`);
  process.exit(2);
}

const frontendsDir = path.join(repoRoot, "frontends");
const frontends = fs
  .readdirSync(frontendsDir)
  .filter((name) => !values.only || values.only.includes(name))
  .map((name) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(frontendsDir, name, "frontend.json"), "utf8"));
    return { name, manifest, patch: path.join(frontendsDir, name, `${name}.patch`) };
  });

fs.mkdirSync(out, { recursive: true });
console.log(`Installing T3 Code ${values.tag} dependencies…`);
if (!run("vp", ["install"], source).ok) {
  console.error("vp install failed on the clean release.");
  process.exit(1);
}

const results = {};
for (const { name, manifest, patch } of frontends) {
  const base = { title: manifest.title, description: manifest.description, author: manifest.author };
  console.log(`\n▶ ${name}`);
  resetSource();

  const applied = git("apply", "--3way", "--whitespace=nowarn", patch);
  if (!applied.ok || git("diff", "--name-only", "--diff-filter=U").output.trim()) {
    console.log(`  patch doesn't apply to ${values.tag}:\n${applied.output}`);
    results[name] = { ...base, status: "patch-conflict" };
    continue;
  }
  // 3-way apply stages its result; unstage so the next reset/clean sees a normal tree.
  git("reset", "-q");

  const touched = git("diff", "--name-only").output;
  if (/(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/m.test(touched)) {
    if (!run("vp", ["install"], source).ok) {
      results[name] = { ...base, status: "install-failed" };
      continue;
    }
  }

  fs.rmSync(path.join(web, "dist"), { recursive: true, force: true });
  if (!run("vp", ["build"], web).ok || !fs.existsSync(path.join(web, "dist", "index.html"))) {
    results[name] = { ...base, status: "build-failed" };
    continue;
  }

  const asset = `${name}.tar.gz`;
  const archive = path.join(out, asset);
  if (!run("tar", ["-czf", archive, "--exclude=*.map", "-C", path.join(web, "dist"), "."], web).ok) {
    results[name] = { ...base, status: "pack-failed" };
    continue;
  }
  const bytes = fs.readFileSync(archive);
  results[name] = {
    ...base,
    status: "ok",
    asset,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  console.log(`  ✓ ${asset} (${(bytes.length / 1e6).toFixed(1)} MB)`);
}
resetSource();

const index = {
  schema: 1,
  t3code: values.tag.replace(/^v/, ""),
  tag: values.tag,
  upstreamCommit: tagCommit,
  frontendsCommit: run("git", ["-C", repoRoot, "rev-parse", "--verify", "-q", "HEAD"], repoRoot, {
    quiet: true,
  }).output.trim() || null,
  builtAt: new Date().toISOString(),
  frontends: results,
};
fs.writeFileSync(path.join(out, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
console.log(`\nWrote ${path.join(out, "index.json")}`);
for (const [name, entry] of Object.entries(results)) console.log(`  ${name}: ${entry.status}`);

if (values.publish) {
  // Each release is named after the T3 Code tag it was built against; the CLI and site look it up by that name.
  const files = fs.readdirSync(out).map((file) => path.join(out, file));
  const exists = run("gh", ["release", "view", values.tag], repoRoot, { quiet: true }).ok;
  if (!exists) {
    const notes = `Frontends built against T3 Code ${values.tag}. Install with \`npx t3f use <name>\`.`;
    if (!run("gh", ["release", "create", values.tag, "--title", `T3 Code ${values.tag}`, "--notes", notes], repoRoot).ok) {
      process.exit(1);
    }
  }
  if (!run("gh", ["release", "upload", values.tag, ...files, "--clobber"], repoRoot).ok) process.exit(1);
  console.log(`\nPublished ${files.length} files to the ${values.tag} release.`);
}
