# Working in t3-frontends

`t3-frontends` builds and distributes unofficial community frontends for the T3 Code desktop app. Each frontend lives under `frontends/<name>/` as a git patch on top of T3 Code's source plus a `frontend.json` manifest.

## Repo layout

- `frontends/<name>/<name>.patch` — full-index git patch applied with three-way merge against stable T3 Code tags.
- `frontends/<name>/frontend.json` — marketplace metadata (`title`, `description`, `author`, `credits`, `added`, `preview`).
- `scripts/build.mjs` — applies each patch to a clean T3 Code release checkout, builds `apps/web`, tars `apps/web/dist` into `out/<tag>/<name>.tar.gz`, writes `out/<tag>/index.json`, and optionally uploads to a GitHub release.
- `scripts/release.mjs` — creates a temporary detached worktree of a stable tag from a local T3 Code clone, runs `scripts/build.mjs`, and cleans up the worktree.
- `scripts/preview.mjs` — creates an isolated dummy T3 Code state and captures standardized 16:10 marketplace preview screenshots.
- `cli/t3f.mjs` — end-user CLI for listing, installing, updating, and restoring frontends.
- `site/` and `api/catalog.js` — static marketplace (`t3f.vercel.app`) and live GitHub release catalog.

## Preview screenshots (fixed format and dummy state)

**Never capture previews against your real `~/.t3` directory, personal chats, or real project folders.** Always use `scripts/preview.mjs` so every card in the marketplace uses the exact same clean dummy state, framing, and style.

### Standard preview specification

All marketplace previews follow one fixed format:

- **Path:** `site/previews/<name>.png`, referenced in `frontends/<name>/frontend.json` as `"preview": "previews/<name>.png"`.
- **Dimensions:** 16:10 aspect ratio, `1280x800` viewport at `2x` device scale (`2560x1600` PNG).
- **Appearance:** Dark theme (`--theme dark`, the default) with reduced motion enabled so entrance animations never blur a capture.
- **Dummy state:** An isolated temporary T3 Code home with the environment renamed to `Studio Mac` (so contributor hostnames never appear), three fictional git repos (`lumen`, `atelier`, `harbor`), and four deterministic replay threads created with T3 Code's built-in `devReplay` provider (no real model calls, no personal data).
- **Framed view:** The completed `showcase` thread in `lumen` ("Add clamp helper and unit tests") with the sidebar visible, showing the shell, sidebar rows, user prompt, code/diff/test output, markdown formatting, and composer together.

### Running the preview script

You need a local T3 Code checkout with dependencies installed (`vp install`), passed with `--t3code <path>` (or `T3CODE_REPO`, defaulting to `../t3code`), and a Chromium-based browser installed (auto-detected, or pass `--browser <path>`).

1. Build the frontend(s) against a stable tag (or use an unpacked `apps/web/dist` folder):

   ```sh
   npm run release -- 0.1.16 --dry-run
   ```

2. Capture previews in the standard format:

   ```sh
   # Capture every frontend in frontends/ against the same seeded dummy state
   npm run preview -- --all --t3code ../t3code

   # Capture one frontend
   npm run preview -- exact --t3code ../t3code

   # Capture directly from a local build folder while iterating
   npm run preview -- exact --dist ../t3code/apps/web/dist --t3code ../t3code
   ```

3. Need the dummy state interactively (for manual testing or screen recordings without exposing personal threads)? Run `seed` mode:

   ```sh
   npm run preview -- seed --dist ../t3code/apps/web/dist --t3code ../t3code
   ```

   It prints a ready pairing URL and keeps the isolated server running until `Ctrl-C`, then cleans up the temporary state folder automatically (pass `--state-dir <dir>` to keep it on disk).

4. Visually inspect every generated PNG before committing to confirm the layout renders cleanly and no personal information appears anywhere in the frame.

## Building and publishing a T3 Code release

1. Keep frontend changes inside `apps/web` whenever possible so patches survive new T3 Code releases cleanly.
2. Export patches with full blob indexes so `git apply --3way` works across versions:

   ```sh
   git add -N . && git diff --full-index --binary HEAD > ../t3-frontends/frontends/<name>/<name>.patch
   ```

3. Dry-run the release build first to confirm every patch applies and builds cleanly:

   ```sh
   npm run release -- <version> --dry-run
   ```

4. Commit and push patch, manifest, and preview updates before publishing so `out/v<version>/index.json` records the pushed commit SHA.
5. Publish the GitHub release:

   ```sh
   npm run release -- <version>
   ```
