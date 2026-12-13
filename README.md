# t3f

Swap the frontend of your [T3 Code](https://github.com/pingdotgg/t3code) desktop app for a community redesign, and switch back any time. Browse them at [t3f.vercel.app](https://t3f.vercel.app).

**Unofficial.** This project is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. Its frontends are unofficial modifications based on the MIT-licensed T3 Code source code.

```sh
npx github:HiteshRohira/t3-frontends list
npx github:HiteshRohira/t3-frontends use quiet
```

Quit T3 Code first, then open it again once the command finishes.

| Command | What it does |
| --- | --- |
| `list` | Frontends available for the T3 Code version you have installed |
| `use <name>` | Downloads that frontend's build for your version, checks it, and switches to it |
| `update` | After T3 Code updates, installs the matching build of the frontend you use |
| `status` | Shows your version and frontend, and whether the frontend needs an update |
| `restore` | Switches back to the default frontend |

**View → Restore Default Frontend** in the desktop app also switches back, even if a frontend is broken.

> **Only install frontends you trust.** A frontend runs with your desktop app's permissions: it can read your conversations, reach your connected environments and run commands. Each one is built from the patch you can read in `frontends/`.

## Frontends

| Name | |
| --- | --- |
| `quiet` | A calm, monochrome T3 Code after [Emil Kowalski's design engineering skills](https://github.com/emilkowalski/skills): one canvas, softer surfaces, eased motion. |
| `exact` | A warm, precise T3 Code after [Jakub Krehel's interface skills](https://github.com/jakubkrehel/skills): an inset canvas on a tinted chrome, shadows instead of borders, an amber accent and tuned type. |

## Requirements

- A stable release of the T3 Code **desktop** app, 0.1.16 or later. Nightly builds aren't supported. The web and mobile apps can't load custom frontends.
- Node.js 20.11 or later, for `npx`.

## How it works

A T3 Code frontend is the whole web app, built against one release. Each frontend here is a patch on top of T3 Code's source.

1. For each stable T3 Code release, `scripts/build.mjs` applies every frontend's patch to that tag, builds `apps/web`, and publishes the builds to a release in this repo named after the tag, with an `index.json` of checksums.
2. A frontend whose patch no longer applies is marked unavailable for that version, and its users keep the default frontend until the patch is updated.
3. `use` reads the version you last started from `~/.t3/userdata/desktop-last-started-version`, downloads the matching build to `~/.t3/frontends/<name>/<version>`, checks its checksum, and sets `customFrontend` in `~/.t3/userdata/desktop-settings.json`. That's the same setting **View → Use Custom Frontend…** saves.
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

3. Add `frontends/<name>/frontend.json` with a `title`, `description`, `author` and `added` date. For a marketplace image, capture a standardized 16:10 screenshot against the isolated dummy state with `npm run preview -- <name>` (which saves `site/previews/<name>.png`) and set `"preview": "previews/<name>.png"`. See `AGENTS.md` for the fixed preview format and dummy-state workflow.
4. Build it and try it before publishing:

   ```sh
   npm run release -- <version> --dry-run
   T3F_SOURCE=out node cli/t3f.mjs use <name>
   ```

When a T3 Code release breaks a patch, rebase your changes onto the new tag, resolve the conflicts, and export the patch again.
