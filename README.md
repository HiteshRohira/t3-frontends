# t3f

Swap the frontend of your [T3 Code](https://github.com/pingdotgg/t3code) desktop app for a community redesign, and switch back any time. Browse them at [t3f.vercel.app](https://t3f.vercel.app).

**Unofficial.** This project is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. Its frontends are unofficial modifications based on the MIT-licensed T3 Code source code.

## Install

```sh
npx --yes github:HiteshRohira/t3-frontends list
npx --yes github:HiteshRohira/t3-frontends use exact
```

That downloads the build matching your installed T3 Code version, checks its SHA-256 checksum, unpacks it to `~/.t3/frontends/<name>/<version>`, and prints the folder path. Then in T3 Code (no restart needed):

1. Open **View → Use Custom Frontend…** (or search **Use Custom Frontend** in the command palette).
2. Paste the unpacked folder path.
3. Review T3 Code's security prompt and choose **Trust and Use**.

To switch back any time, choose **View → Restore Bundled Frontend**.

| Command | What it does |
| --- | --- |
| `list` | Frontends available for the T3 Code version you have installed |
| `use <name>` | Downloads, verifies, and unpacks the matching build and prints its folder path for **View → Use Custom Frontend…** |
| `update` | After T3 Code updates, downloads and unpacks the matching build of the frontend you use |
| `status` | Shows your version and frontend, and whether the frontend needs an update |
| `restore` | Switches back to the bundled frontend when T3 Code is closed |

Pass `--activate` to `use` or `update` (when T3 Code is closed) if you want the CLI to write `desktop-settings.json` directly instead of using **View → Use Custom Frontend…**.

> **Only install frontends you trust.** A frontend runs with your desktop app's permissions: it can read your conversations, reach your connected environments and run commands. Each one is built from the readable patch in `frontends/` — read it (or have your agent audit it) before approving **Trust and Use**.

## Frontends

| Name | Patch | |
| --- | --- | --- |
| `quiet` | [quiet.patch](frontends/quiet/quiet.patch) | A calm, monochrome T3 Code after [Emil Kowalski's design engineering skills](https://github.com/emilkowalski/skills): one canvas, softer surfaces, eased motion. |
| `exact` | [exact.patch](frontends/exact/exact.patch) | A warm, precise T3 Code after [Jakub Krehel's interface skills](https://github.com/jakubkrehel/skills): an inset canvas on a tinted chrome, shadows instead of borders, an amber accent and tuned type. |

## Requirements

- A stable release of the T3 Code **desktop** app, 0.1.16 or later. Nightly builds aren't supported. The web and mobile apps can't load custom frontends.
- Node.js 20.11 or later, for `npx`.

## How it works

A T3 Code frontend is the whole web app, built against one release. Each frontend here is a patch on top of T3 Code's source.

1. For each stable T3 Code release, `scripts/build.mjs` applies every frontend's patch to that tag, builds `apps/web`, and publishes the builds to a release in this repo named after the tag, with an `index.json` of checksums.
2. A frontend whose patch no longer applies is marked unavailable for that version, and its users keep the bundled frontend until the patch is updated.
3. `use` reads the version you last started from `~/.t3/userdata/desktop-last-started-version`, downloads the matching build to `~/.t3/frontends/<name>/<version>`, checks its checksum, and hands you the verified folder path for **View → Use Custom Frontend…**.
4. [t3f.vercel.app](https://t3f.vercel.app) is the static page in `site/` plus `api/catalog.js`, which reads download counts from this repo's releases. `t3f.vercel.app/r/<tag>/<file>` redirects to the release files, so the CLI doesn't hard-code GitHub URLs.

Set `T3CODE_HOME` if you moved T3 Code's home folder.

## Publish builds for a new T3 Code release

When a stable T3 Code release ships, run:

```sh
npm run release -- 0.1.16
```

It checks out that release next to your T3 Code clone (`../t3code`, or pass `--t3code <path>`), applies and builds every frontend, uploads the builds to a GitHub release in this repo, and removes the checkout. It needs the GitHub CLI (`gh`) signed in with write access here. Add `--dry-run` to build without publishing; the builds land in `out/`.

## Add or update a frontend

1. In a T3 Code checkout at the newest stable tag, make your changes. Keep them inside `apps/web` where you can; small patches survive new releases far better.
2. Export the patch with full blob ids, so the build can do a three-way merge against newer releases:

   ```sh
   git add -N . && git diff --full-index --binary HEAD > ../t3-frontends/frontends/<name>/<name>.patch
   ```

3. Add `frontends/<name>/frontend.json` with a `title`, `description`, `author` and `added` date. Capture the standardized 4-view light & dark previews against the isolated dummy state with `npm run preview -- <name>` (saved under `site/previews/<name>/`) and list them in `frontend.json`. See [AGENTS.md](AGENTS.md) for the fixed preview format and dummy-state workflow.
4. Build it and try it before publishing:

   ```sh
   npm run release -- <version> --dry-run
   T3F_SOURCE=out node cli/t3f.mjs use <name>
   ```

When a T3 Code release breaks a patch, rebase your changes onto the new tag, resolve the conflicts, and export the patch again.
