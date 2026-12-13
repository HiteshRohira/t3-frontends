#!/usr/bin/env node
// Creates an isolated dummy T3 Code state (no personal chats or repos) and captures
// standardized 16:10 marketplace preview screenshots (dark + light, multiple views)
// for one or more frontends.
//
// Usage:
//   npm run preview -- exact quiet
//   npm run preview -- --all
//   npm run preview -- exact --dist ../t3code/apps/web/dist
//   npm run preview -- seed --dist ../t3code/apps/web/dist
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const repoRoot = path.resolve(import.meta.dirname, "..");
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 2 };
const PROXIED_PREFIXES = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];

export const PREVIEW_SHOTS = [
  { id: "thread-dark", label: "Thread", theme: "dark", view: "thread" },
  { id: "thread-light", label: "Thread", theme: "light", view: "thread" },
  { id: "draft-dark", label: "New thread", theme: "dark", view: "draft" },
  { id: "palette-light", label: "Command palette", theme: "light", view: "palette" },
];

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const DEMO_PROJECTS = [
  {
    name: "lumen",
    branch: "feat/clamp-helper",
    files: {
      "package.json": JSON.stringify(
        {
          name: "lumen",
          version: "0.4.0",
          type: "module",
          scripts: { test: "vp test run" },
        },
        null,
        2,
      ),
      "src/math.ts": "export function sum(a: number, b: number) {\n  return a + b;\n}\n",
      "src/math.test.ts":
        'import { expect, test } from "vitest";\nimport { sum } from "./math";\n\ntest("sum", () => {\n  expect(sum(2, 3)).toBe(5);\n});\n',
    },
  },
  {
    name: "atelier",
    branch: "main",
    files: {
      "package.json": JSON.stringify({ name: "atelier", version: "1.2.0", type: "module" }, null, 2),
      "src/tokens.css": ":root {\n  --surface: #18181b;\n  --accent: #f59e0b;\n}\n",
    },
  },
  {
    name: "harbor",
    branch: "fix/retry-header",
    files: {
      "package.json": JSON.stringify({ name: "harbor", version: "0.9.1", type: "module" }, null, 2),
      "src/router.ts": "export const retryAfterSeconds = 30;\n",
    },
  },
];

const DEMO_THREADS = [
  {
    project: "harbor",
    model: "multi-turn",
    title: "Audit rate limiter retry headers",
    prompt: "Check whether 429 responses always include Retry-After and summarize any gaps.",
    hero: false,
  },
  {
    project: "atelier",
    model: "command-output",
    title: "Verify contrast tokens in dark mode",
    prompt: "Run the contrast check script against the dark palette and report any failures.",
    hero: false,
  },
  {
    project: "atelier",
    model: "todo-list",
    title: "Tighten sidebar row density",
    prompt: "Review the sidebar row spacing and list what we should adjust for two-line rows.",
    hero: false,
  },
  {
    project: "lumen",
    model: "showcase",
    title: "Add clamp helper and unit tests",
    prompt: "Add a clamp helper next to sum in src/math.ts and run the unit tests.",
    hero: true,
  },
];

const HELP = `Create an isolated dummy T3 Code state and capture standardized 16:10 previews.

Each frontend gets 4 shots saved under site/previews/<name>/:
  thread-dark.webp    Completed thread view (dark)
  thread-light.webp   Completed thread view (light)
  draft-dark.webp     New thread / draft view (dark)
  palette-light.webp  Command palette overlay (light)

Usage:
  npm run preview -- <name...> [options]
  npm run preview -- --all [options]
  npm run preview -- seed [options]

Options:
  --all                 Capture previews for every frontend in frontends/
  --t3code <path>       T3 Code checkout with dependencies installed (default: ../t3code)
  --version <v>         Build version folder under out/ to read archives from (default: newest)
  --dist <dir>          Serve an unpacked build directory (e.g. apps/web/dist) instead of out/
  --out-dir <dir>       Output folder (single frontend only; default: site/previews/<name>)
  --browser <path>      Chromium-based browser binary (auto-detected if omitted)
  --state-dir <dir>     Keep the seeded dummy state in this folder instead of a temp dir
  -h, --help            Show this help`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  });
  if (result.status !== 0) {
    const details = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status})${details ? `:\n${details}` : ""}`);
  }
  return result.stdout ?? "";
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function isProxiedPath(pathname) {
  return PROXIED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function createFrontendProxyServer(backendPort) {
  let activeDistDir = null;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (isProxiedPath(url.pathname)) {
      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port: backendPort,
          method: req.method,
          path: req.url,
          headers: req.headers,
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstream.on("error", (error) => {
        if (!res.headersSent) res.writeHead(502);
        res.end(String(error));
      });
      req.pipe(upstream);
      return;
    }

    if (!activeDistDir) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("No frontend dist mounted yet.");
      return;
    }

    const decoded = decodeURIComponent(url.pathname);
    const relative = decoded.replace(/^\/+/, "");
    let filePath = path.resolve(activeDistDir, relative || "index.html");
    if (!filePath.startsWith(activeDistDir + path.sep) && filePath !== activeDistDir) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(activeDistDir, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(backendPort, "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  return {
    server,
    setDistDir(dir) {
      activeDistDir = path.resolve(dir);
    },
    listen() {
      return new Promise((resolve, reject) => {
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
          resolve(server.address().port);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function createDemoWorkspaces(rootDir) {
  const workspacesDir = path.join(rootDir, "workspaces");
  fs.mkdirSync(workspacesDir, { recursive: true });
  const paths = {};
  for (const project of DEMO_PROJECTS) {
    const dir = path.join(workspacesDir, project.name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [relativeFile, contents] of Object.entries(project.files)) {
      const target = path.join(dir, relativeFile);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, contents);
    }
    if (!fs.existsSync(path.join(dir, ".git"))) {
      runChecked("git", ["init", "-q", "-b", project.branch], { cwd: dir });
      runChecked("git", ["config", "user.name", "Alex Rivera"], { cwd: dir });
      runChecked("git", ["config", "user.email", "alex@example.com"], { cwd: dir });
      runChecked("git", ["add", "."], { cwd: dir });
      runChecked("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    }
    paths[project.name] = dir;
  }
  return paths;
}

function latestOutVersion() {
  const outRoot = path.join(repoRoot, "out");
  if (!fs.existsSync(outRoot)) return undefined;
  const tags = fs
    .readdirSync(outRoot)
    .filter((entry) => /^v\d+\.\d+\.\d+$/.test(entry))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return tags[0];
}

function resolveFrontendDist(name, options, extractRoot) {
  if (options.dist) {
    const dir = path.resolve(options.dist);
    if (!fs.existsSync(path.join(dir, "index.html"))) {
      throw new Error(`No index.html found in ${dir}.`);
    }
    return dir;
  }
  const tag = options.version ? `v${options.version.replace(/^v/, "")}` : latestOutVersion();
  if (!tag) {
    throw new Error("No builds found under out/. Run `npm run release -- <version> --dry-run` first, or pass --dist.");
  }
  const archive = path.join(repoRoot, "out", tag, `${name}.tar.gz`);
  if (!fs.existsSync(archive)) {
    throw new Error(`No build archive at ${archive}. Run \`npm run release -- ${tag.slice(1)} --dry-run\` first.`);
  }
  const dest = path.join(extractRoot, name);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  runChecked("tar", ["-xzf", archive, "-C", dest]);
  return dest;
}

function findBrowser(explicit) {
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new Error(`Browser binary not found: ${explicit}`);
    return explicit;
  }
  const candidates = [];
  if (process.env.T3F_BROWSER) candidates.push(process.env.T3F_BROWSER);

  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Helium.app/Contents/MacOS/Helium",
    );
    const pwCache = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
    if (fs.existsSync(pwCache)) {
      const dirs = fs
        .readdirSync(pwCache)
        .filter((d) => d.startsWith("chromium-"))
        .sort()
        .reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(pwCache, dir, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          path.join(pwCache, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        );
      }
    }
  } else if (process.platform === "linux") {
    for (const bin of ["google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"]) {
      const found = spawnSync("which", [bin], { encoding: "utf8" });
      if (found.status === 0 && found.stdout.trim()) candidates.push(found.stdout.trim());
    }
  } else if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] ?? "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    candidates.push(
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    );
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Couldn't find a Chromium-based browser. Pass --browser <path> or set T3F_BROWSER.");
}

async function waitForServerReady(port, child, getLogs) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`T3 Code server exited early (code ${child.exitCode}):\n${getLogs()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/server/config`);
      if (response.status < 500) return;
    } catch {}
    await sleep(300);
  }
  throw new Error(`Timed out waiting for T3 Code server on port ${port}.\n${getLogs()}`);
}

function runServerCli(t3codeRoot, args, env) {
  return runChecked(process.execPath, [path.join(t3codeRoot, "apps", "server", "src", "bin.ts"), ...args], {
    cwd: t3codeRoot,
    env,
  }).trim();
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();

    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (!msg.id) return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.rej(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
      else entry.res(msg.result);
    });

    ws.addEventListener("error", (event) => reject(event.error ?? new Error("CDP WebSocket error")));
  });
}

async function waitForCondition(cdp, expression, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result?.result?.value) return result.result.value;
    } catch (error) {
      const message = String(error?.message ?? error);
      if (!message.includes("navigated") && !message.includes("Execution context was destroyed")) {
        throw error;
      }
    }
    await sleep(250);
  }
  return false;
}

async function applyTheme(cdp, theme) {
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });
  await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      localStorage.setItem("t3code:theme", ${JSON.stringify(theme)});
      localStorage.setItem("t3code:theme-appearance-mode", ${JSON.stringify(theme)});
      localStorage.setItem("t3code:theme-follow-system", "false");
    })()`,
  });
  await cdp.send("Page.reload", { ignoreCache: false });
  await sleep(600);
  await waitForCondition(
    cdp,
    `(() => {
      const isDark = document.documentElement.classList.contains("dark");
      const themeMatches = ${JSON.stringify(theme)} === "dark" ? isDark : !isDark;
      const text = document.body?.innerText || "";
      return themeMatches && text.includes("lumen") && document.fonts.status === "loaded";
    })()`,
    25_000,
  );
}

async function openSidebarRow(cdp, label) {
  const clicked = await waitForCondition(
    cdp,
    `(() => {
      const targets = [...document.querySelectorAll("button, a, [role='button'], [role='listitem']")];
      const row = targets.find((el) => (el.textContent || "").includes(${JSON.stringify(label)}));
      if (row) { row.click(); return true; }
      return false;
    })()`,
    15_000,
  );
  if (!clicked) {
    throw new Error(`Could not find sidebar row "${label}".`);
  }
}

async function openCommandPalette(cdp) {
  // Press Meta+K / Ctrl+K via CDP so the real global shortcut opens the command palette.
  const modifier = process.platform === "darwin" ? 4 : 2;
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "k",
    code: "KeyK",
    windowsVirtualKeyCode: 75,
    nativeVirtualKeyCode: 75,
    modifiers: modifier,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "k",
    code: "KeyK",
    windowsVirtualKeyCode: 75,
    nativeVirtualKeyCode: 75,
    modifiers: modifier,
  });
  const opened = await waitForCondition(
    cdp,
    `(() => Boolean(document.querySelector("[role='dialog'], [cmdk-root], [data-slot='command']")))()`,
    5_000,
  );
  if (opened) return;

  // Fallback: click the sidebar search trigger if the shortcut didn't fire.
  await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const el = [...document.querySelectorAll("button, input")].find((node) => {
        const text = (node.textContent || node.getAttribute("placeholder") || node.getAttribute("aria-label") || "").trim();
        return /^Search/i.test(text);
      });
      if (el) el.click();
    })()`,
  });
  await waitForCondition(
    cdp,
    `(() => Boolean(document.querySelector("[role='dialog'], [cmdk-root], [data-slot='command']")))()`,
    5_000,
  );
}

async function captureFrontendShots({ browserPath, uiOrigin, pairingToken, heroThreadTitle, outputDir, profileDir }) {
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });

  const browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--hide-scrollbars",
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let stderr = "";
  const wsReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for headless browser:\n${stderr}`)), 20_000);
    browser.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    browser.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited before DevTools ready (code ${code}):\n${stderr}`));
    });
  });

  try {
    const browserWsUrl = await wsReady;
    const debugPort = new URL(browserWsUrl).port;
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === "page") ?? targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("No page target available in headless browser.");
    }

    const cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    const written = [];
    try {
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        deviceScaleFactor: VIEWPORT.deviceScaleFactor,
        mobile: false,
      });
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-color-scheme", value: "dark" },
          { name: "prefers-reduced-motion", value: "reduce" },
        ],
      });

      const pairUrl = `${uiOrigin}/pair#token=${encodeURIComponent(pairingToken)}`;
      await cdp.send("Page.navigate", { url: pairUrl });

      const paired = await waitForCondition(
        cdp,
        `(() => {
          const text = document.body?.innerText || "";
          return !location.pathname.startsWith("/pair") && text.includes("lumen");
        })()`,
        30_000,
      );
      if (!paired) {
        const snapshot = await cdp.send("Runtime.evaluate", {
          expression: "JSON.stringify({ href: location.href, text: (document.body?.innerText || '').slice(0, 500) })",
          returnByValue: true,
        });
        throw new Error(`App did not finish pairing in time: ${snapshot?.result?.value}`);
      }

      // Ensure the showcase hero thread is opened and completed once before capturing shots.
      await openSidebarRow(cdp, heroThreadTitle);
      await waitForCondition(
        cdp,
        `(() => {
          const text = document.body?.innerText || "";
          return text.includes("clamp") && !text.includes("Page not found");
        })()`,
        20_000,
      );
      const approved = await cdp.send("Runtime.evaluate", {
        expression: `(() => {
          const buttons = [...document.querySelectorAll("button")];
          const approve = buttons.find((b) => /^(Allow once|Yes|Approve)$/i.test(b.textContent?.trim() || ""));
          if (approve) { approve.click(); return true; }
          return false;
        })()`,
        returnByValue: true,
      });
      if (approved?.result?.value) {
        await waitForCondition(
          cdp,
          `(() => (document.body?.innerText || "").includes("12 passed"))()`,
          15_000,
        );
      }

      let currentTheme = null;
      for (const shot of PREVIEW_SHOTS) {
        if (shot.theme !== currentTheme) {
          await applyTheme(cdp, shot.theme);
          currentTheme = shot.theme;
        }

        if (shot.view === "thread") {
          await openSidebarRow(cdp, heroThreadTitle);
          await waitForCondition(
            cdp,
            `(() => (document.body?.innerText || "").includes("12 passed"))()`,
            15_000,
          );
        } else if (shot.view === "draft") {
          await openSidebarRow(cdp, "New thread");
          await waitForCondition(
            cdp,
            `(() => !(document.body?.innerText || "").includes("12 passed"))()`,
            10_000,
          );
        } else if (shot.view === "palette") {
          await openSidebarRow(cdp, heroThreadTitle);
          await waitForCondition(
            cdp,
            `(() => (document.body?.innerText || "").includes("12 passed"))()`,
            15_000,
          );
          await sleep(250);
          await openCommandPalette(cdp);
        }

        await cdp.send("Runtime.evaluate", {
          expression: "document.fonts.ready.then(() => true)",
          awaitPromise: true,
        });
        await sleep(600);

        const outFile = path.join(outputDir, `${shot.id}.webp`);
        const { data } = await cdp.send("Page.captureScreenshot", {
          format: "webp",
          quality: 92,
          fromSurface: true,
        });
        fs.writeFileSync(outFile, Buffer.from(data, "base64"));
        written.push(outFile);

        if (shot.view === "palette") {
          await cdp.send("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "Escape",
            code: "Escape",
            windowsVirtualKeyCode: 27,
          });
          await sleep(150);
        }
      }
      return written;
    } finally {
      cdp.close();
    }
  } finally {
    browser.kill("SIGTERM");
  }
}

async function waitForDevReplayReady(t3codeRoot, homeDir, workspaceDir, serverEnv) {
  const deadline = Date.now() + 25_000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const out = runServerCli(
        t3codeRoot,
        [
          "thread",
          "start",
          "--base-dir",
          homeDir,
          "--provider",
          "devReplay",
          "--model",
          DEMO_THREADS[0].model,
          "--title",
          DEMO_THREADS[0].title,
          workspaceDir,
          DEMO_THREADS[0].prompt,
        ],
        serverEnv,
      );
      return out.split(/\r?\n/).filter(Boolean).at(-1)?.trim();
    } catch (error) {
      lastError = error;
      if (!String(error.message).includes("not advertised")) throw error;
      await sleep(500);
    }
  }
  throw lastError ?? new Error("Timed out waiting for devReplay models.");
}

async function seedDummyState({ t3codeRoot, stateDir, uiOrigin, serverPort }) {
  const homeDir = path.join(stateDir, "home");
  fs.mkdirSync(homeDir, { recursive: true });

  const workspaces = createDemoWorkspaces(stateDir);
  const serverEnv = {
    ...process.env,
    T3CODE_HOME: homeDir,
    T3CODE_NO_BROWSER: "1",
  };

  // Override the local machine name so previews never leak the contributor's real hostname.
  runServerCli(
    t3codeRoot,
    ["environment", "name", "Studio Mac", "--base-dir", homeDir],
    serverEnv,
  );

  let logs = "";
  const server = spawn(
    process.execPath,
    [
      path.join(t3codeRoot, "apps", "server", "src", "bin.ts"),
      "--base-dir",
      homeDir,
      "--port",
      String(serverPort),
      "--dev-url",
      uiOrigin,
      "--no-browser",
    ],
    {
      cwd: workspaces.lumen,
      env: serverEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout.on("data", (chunk) => (logs += chunk.toString()));
  server.stderr.on("data", (chunk) => (logs += chunk.toString()));

  await waitForServerReady(serverPort, server, () => logs);

  for (const project of DEMO_PROJECTS) {
    runServerCli(
      t3codeRoot,
      ["project", "add", workspaces[project.name], "--title", project.name, "--base-dir", homeDir],
      serverEnv,
    );
  }

  let heroThreadId = null;
  const firstId = await waitForDevReplayReady(
    t3codeRoot,
    homeDir,
    workspaces[DEMO_THREADS[0].project],
    serverEnv,
  );
  if (DEMO_THREADS[0].hero) heroThreadId = firstId;
  await sleep(300);

  for (const thread of DEMO_THREADS.slice(1)) {
    const out = runServerCli(
      t3codeRoot,
      [
        "thread",
        "start",
        "--base-dir",
        homeDir,
        "--provider",
        "devReplay",
        "--model",
        thread.model,
        "--title",
        thread.title,
        workspaces[thread.project],
        thread.prompt,
      ],
      serverEnv,
    );
    const id = out.split(/\r?\n/).filter(Boolean).at(-1)?.trim();
    if (thread.hero) heroThreadId = id;
    await sleep(300);
  }

  await sleep(3500);

  return {
    server,
    homeDir,
    heroThreadId,
    issuePairingToken() {
      const raw = runServerCli(
        t3codeRoot,
        ["auth", "pairing", "create", "--base-dir", homeDir, "--json"],
        serverEnv,
      );
      return JSON.parse(raw).credential;
    },
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      all: { type: "boolean", default: false },
      t3code: { type: "string", default: process.env.T3CODE_REPO ?? path.join(repoRoot, "..", "t3code") },
      version: { type: "string" },
      dist: { type: "string" },
      "out-dir": { type: "string" },
      browser: { type: "string" },
      "state-dir": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help || (!values.all && positionals.length === 0)) {
    console.log(HELP);
    return;
  }

  const seedOnly = positionals[0] === "seed";
  const t3codeRoot = path.resolve(values.t3code);
  if (!fs.existsSync(path.join(t3codeRoot, "apps", "server", "src", "bin.ts"))) {
    throw new Error(`No T3 Code checkout found at ${t3codeRoot}. Pass --t3code <path> or set T3CODE_REPO.`);
  }

  const frontends = seedOnly
    ? positionals.slice(1)
    : values.all
      ? fs
          .readdirSync(path.join(repoRoot, "frontends"), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()
      : positionals;

  if (!seedOnly && frontends.length > 1 && values["out-dir"]) {
    throw new Error("--out-dir can only be used when capturing a single frontend.");
  }

  const browserPath = seedOnly ? null : findBrowser(values.browser);
  const ownedTempDir = !values["state-dir"];
  const stateDir = values["state-dir"]
    ? path.resolve(values["state-dir"])
    : fs.mkdtempSync(path.join(os.tmpdir(), "t3f-preview-"));
  const extractRoot = path.join(stateDir, "dist");
  fs.mkdirSync(extractRoot, { recursive: true });

  const serverPort = await getFreePort();
  const proxy = createFrontendProxyServer(serverPort);
  const uiPort = await proxy.listen();
  const uiOrigin = `http://127.0.0.1:${uiPort}`;

  let seeded = null;
  try {
    console.log(`Seeding isolated dummy state in ${stateDir}…`);
    seeded = await seedDummyState({ t3codeRoot, stateDir, uiOrigin, serverPort });

    if (seedOnly) {
      const targetName = frontends[0];
      if (values.dist || targetName) {
        const distDir = resolveFrontendDist(targetName ?? "custom", values, extractRoot);
        proxy.setDistDir(distDir);
      } else {
        const defaultDist = path.join(t3codeRoot, "apps", "web", "dist");
        if (fs.existsSync(path.join(defaultDist, "index.html"))) proxy.setDistDir(defaultDist);
      }
      const token = seeded.issuePairingToken();
      console.log(`\nDummy T3 Code state is ready (zero personal data).`);
      console.log(`  Open:   ${uiOrigin}/pair#token=${encodeURIComponent(token)}`);
      console.log(`  Home:   ${seeded.homeDir}`);
      console.log(`\nPress Ctrl-C to stop and clean up.`);
      await new Promise((resolve) => {
        process.on("SIGINT", resolve);
        process.on("SIGTERM", resolve);
      });
      return;
    }

    const heroThread = DEMO_THREADS.find((t) => t.hero) ?? DEMO_THREADS.at(-1);
    for (const name of frontends) {
      const distDir = resolveFrontendDist(name, values, extractRoot);
      proxy.setDistDir(distDir);
      const token = seeded.issuePairingToken();
      const outputDir = values["out-dir"]
        ? path.resolve(values["out-dir"])
        : path.join(repoRoot, "site", "previews", name);

      console.log(`Capturing ${name} (${PREVIEW_SHOTS.length} views, ${VIEWPORT.width}x${VIEWPORT.height} @${VIEWPORT.deviceScaleFactor}x)…`);
      const files = await captureFrontendShots({
        browserPath,
        uiOrigin,
        pairingToken: token,
        heroThreadTitle: heroThread.title,
        outputDir,
        profileDir: path.join(stateDir, `profile-${name}`),
      });
      for (const file of files) {
        const kb = Math.round(fs.statSync(file).size / 1024);
        console.log(`  ✓ ${path.relative(repoRoot, file)} (${kb} KB)`);
      }
    }
  } finally {
    if (seeded?.server) seeded.server.kill("SIGTERM");
    await proxy.close();
    if (ownedTempDir) {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
