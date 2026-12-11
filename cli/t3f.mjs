#!/usr/bin/env node
// Installs a prebuilt T3 Code frontend that matches the installed desktop app,
// then points the desktop app at it (the same setting View → Use Custom Frontend… saves).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_SOURCE = "https://t3f.vercel.app/r";
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,40}$/;
// The first stable desktop release that can load a custom frontend.
const MINIMUM_VERSION = [0, 1, 16];

const RUN = "npx github:HiteshRohira/t3-frontends";

const HELP = `t3f — community frontends for the T3 Code desktop app (unofficial)

Usage: ${RUN} <command>

Commands
  list            Frontends built for your installed version
  use <name>      Download, verify and switch to a frontend
  update          Re-install your frontend after T3 Code updates
  status          Show your version and the frontend in use
  restore         Switch back to the default frontend

Options
  --version <v>       T3 Code version to target (default: the last version you started)
  --source <dir|url>  Read builds from here instead of ${DEFAULT_SOURCE}
  --force             Write the setting even if T3 Code looks like it's running

Quit T3 Code before use, update or restore. A custom frontend runs with your
desktop app's permissions, so only install frontends you trust.`;

class CliError extends Error {}

function t3Home() {
  const configured = process.env.T3CODE_HOME?.trim();
  return configured ? configured : path.join(os.homedir(), ".t3");
}

function paths() {
  const home = t3Home();
  return {
    home,
    settings: path.join(home, "userdata", "desktop-settings.json"),
    lastVersion: path.join(home, "userdata", "desktop-last-started-version"),
    frontends: path.join(home, "frontends"),
  };
}

function readInstalledVersion(override) {
  if (override) return override.replace(/^v/, "");
  const file = paths().lastVersion;
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    throw new CliError(
      `Couldn't find your T3 Code version (${file}). Start T3 Code once, or pass --version.`,
    );
  }
}

function installedVersion(override) {
  const version = readInstalledVersion(override);
  const stable = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!stable) {
    throw new CliError(`t3f supports stable T3 Code releases only. You're on ${version}.`);
  }
  const parts = stable.slice(1).map(Number);
  const order = parts.findIndex((part, i) => part !== MINIMUM_VERSION[i]);
  if (order !== -1 && parts[order] < MINIMUM_VERSION[order]) {
    throw new CliError(
      `T3 Code ${version} can't load custom frontends. Update to ${MINIMUM_VERSION.join(".")} or later.`,
    );
  }
  return version;
}

function readSettings() {
  const file = paths().settings;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new CliError(`Couldn't read ${file}: ${error.message}`);
  }
}

function writeSettings(settings) {
  const file = paths().settings;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.t3f-${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(temp, file);
}

// The desktop app rewrites its whole settings file, so a running app would undo our change.
function desktopAppRunning() {
  const list =
    process.platform === "win32"
      ? spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" })
      : spawnSync("ps", ["-axo", "comm="], { encoding: "utf8" });
  if (list.status !== 0) return false;
  return list.stdout.split(/\r?\n/).some((line) => {
    if (process.platform === "darwin") return /\/T3 Code[^/]*\.app\/Contents\/MacOS\/T3 Code/.test(line);
    if (process.platform === "win32") return /^"T3 Code[^"]*\.exe"/i.test(line);
    return /(^|\/)(t3code|t3-code|T3 Code[^/]*)$/.test(line.trim());
  });
}

function guardAppClosed(force) {
  if (force || !desktopAppRunning()) return;
  throw new CliError(
    "T3 Code is running. Quit it first (it would overwrite this change), or pass --force.",
  );
}

async function fetchFrom(source, file) {
  if (!/^https?:\/\//.test(source)) {
    const local = path.join(source, file);
    try {
      return fs.readFileSync(local);
    } catch {
      return undefined;
    }
  }
  const response = await fetch(`${source.replace(/\/$/, "")}/${file}`, {
    headers: { "user-agent": "t3f-cli" },
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new CliError(`Download failed (${response.status}): ${response.url}`);
  return Buffer.from(await response.arrayBuffer());
}

// Sources mirror the release layout: <source>/v<version>/index.json
function releaseSource(options, version) {
  const source = options.source ?? DEFAULT_SOURCE;
  return /^https?:\/\//.test(source)
    ? `${source.replace(/\/$/, "")}/v${version}`
    : path.join(path.resolve(source), `v${version}`);
}

async function loadIndex(options, version) {
  const source = releaseSource(options, version);
  const raw = await fetchFrom(source, "index.json");
  if (!raw) {
    throw new CliError(
      `No frontends are published for T3 Code ${version} yet. See https://t3f.vercel.app for supported versions.`,
    );
  }
  const index = JSON.parse(raw.toString("utf8"));
  if (index.schema !== 1) throw new CliError("This build index needs a newer t3f. Run it again to fetch the latest version.");
  return { index, source };
}

function extract(archive, destination) {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync("tar", ["-xzf", archive, "-C", destination], { encoding: "utf8" });
  if (result.status !== 0) throw new CliError(`Couldn't unpack the build: ${result.stderr}`);
  for (const entry of walk(destination)) {
    const relative = path.relative(destination, fs.realpathSync(entry));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      fs.rmSync(destination, { recursive: true, force: true });
      throw new CliError("The build archive points outside its folder. Refusing to install it.");
    }
  }
}

function* walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    yield full;
    if (entry.isDirectory()) yield* walk(full);
  }
}

async function install(name, options) {
  if (!NAME_PATTERN.test(name)) throw new CliError(`"${name}" isn't a valid frontend name.`);
  const version = installedVersion(options.version);
  const { index, source } = await loadIndex(options, version);
  const entry = index.frontends?.[name];
  if (!entry) {
    const names = Object.keys(index.frontends ?? {}).join(", ") || "none";
    throw new CliError(`No frontend named "${name}" for T3 Code ${version}. Available: ${names}.`);
  }
  if (entry.status !== "ok") {
    throw new CliError(
      `${entry.title ?? name} doesn't build against T3 Code ${version} yet (${entry.status}). Keep the default frontend for now.`,
    );
  }

  console.log(`Downloading ${entry.title ?? name} for T3 Code ${version}…`);
  const archive = await fetchFrom(source, entry.asset);
  if (!archive) throw new CliError(`The build ${entry.asset} is missing from the release.`);
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== entry.sha256) throw new CliError("The download doesn't match its checksum. Try again.");

  const { frontends } = paths();
  fs.mkdirSync(frontends, { recursive: true });
  const archivePath = path.join(frontends, `.${name}-${version}.tar.gz`);
  fs.writeFileSync(archivePath, archive);
  try {
    const destination = path.join(frontends, name, version);
    extract(archivePath, destination);
    if (!fs.existsSync(path.join(destination, "index.html"))) {
      throw new CliError("The build has no index.html. Refusing to install it.");
    }
    return { directory: fs.realpathSync(destination), version, entry };
  } finally {
    fs.rmSync(archivePath, { force: true });
  }
}

function activate(directory) {
  const settings = readSettings();
  settings.customFrontend = { directory };
  writeSettings(settings);
}

function currentFrontend() {
  const directory = readSettings().customFrontend?.directory;
  if (!directory) return undefined;
  const relative = path.relative(fs.realpathSync.native(paths().frontends).toString(), directory);
  const [name, version] = relative.split(path.sep);
  const managed = !relative.startsWith("..") && !path.isAbsolute(relative) && name && version;
  return { directory, name: managed ? name : undefined, version: managed ? version : undefined };
}

function safeCurrentFrontend() {
  try {
    return currentFrontend();
  } catch {
    const directory = readSettings().customFrontend?.directory;
    return directory ? { directory } : undefined;
  }
}

function prune(name, keepVersion) {
  const root = path.join(paths().frontends, name);
  for (const version of fs.readdirSync(root)) {
    if (version !== keepVersion) fs.rmSync(path.join(root, version), { recursive: true, force: true });
  }
}

async function commandUse(name, options) {
  if (!name) throw new CliError(`Name a frontend, e.g. \`${RUN} use quiet\`.`);
  guardAppClosed(options.force);
  const { directory, version, entry } = await install(name, options);
  activate(directory);
  prune(name, version);
  console.log(`\n✓ ${entry.title ?? name} is set. Open T3 Code to use it.`);
  console.log(`  Switch back any time with \`${RUN} restore\` or View → Restore Default Frontend.`);
}

async function commandUpdate(options) {
  const current = safeCurrentFrontend();
  if (!current?.name) {
    throw new CliError(`No frontend installed by t3f is in use. Run \`${RUN} use <name>\`.`);
  }
  const version = installedVersion(options.version);
  if (current.version === version) {
    console.log(`${current.name} already matches T3 Code ${version}.`);
    return;
  }
  await commandUse(current.name, options);
}

async function commandList(options) {
  const version = installedVersion(options.version);
  const { index } = await loadIndex(options, version);
  const current = safeCurrentFrontend();
  console.log(`Frontends for T3 Code ${version}\n`);
  for (const [name, entry] of Object.entries(index.frontends ?? {})) {
    const inUse = current?.name === name ? " (in use)" : "";
    const state = entry.status === "ok" ? "" : `  — unavailable: ${entry.status}`;
    console.log(`  ${name.padEnd(14)} ${entry.title ?? ""}${inUse}${state}`);
    if (entry.description) console.log(`  ${"".padEnd(14)} ${entry.description}`);
  }
  console.log(`\nInstall one with \`${RUN} use <name>\`.`);
}

function commandStatus(options) {
  let version = "unknown";
  try {
    version = readInstalledVersion(options.version);
  } catch {}
  const current = safeCurrentFrontend();
  console.log(`T3 Code ${version}`);
  if (!current) {
    console.log("Frontend: default");
    return;
  }
  console.log(`Frontend: ${current.name ?? current.directory}`);
  if (current.version && current.version !== version) {
    console.log(`  Built for ${current.version}, not ${version}. Run \`${RUN} update\`.`);
  }
}

function commandRestore(options) {
  guardAppClosed(options.force);
  const settings = readSettings();
  if (!settings.customFrontend) {
    console.log("Already using the default frontend.");
    return;
  }
  delete settings.customFrontend;
  writeSettings(settings);
  console.log("✓ Switched back to the default frontend. Installed builds stay in", paths().frontends);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "string" },
      source: { type: "string", default: process.env.T3F_SOURCE },
      force: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, name] = positionals;
  if (values.help || !command) return console.log(HELP);
  switch (command) {
    case "list":
      return commandList(values);
    case "use":
    case "install":
      return commandUse(name, values);
    case "update":
      return commandUpdate(values);
    case "status":
      return commandStatus(values);
    case "restore":
      return commandRestore(values);
    default:
      throw new CliError(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main().catch((error) => {
  console.error(error instanceof CliError ? `✗ ${error.message}` : error);
  process.exit(1);
});
