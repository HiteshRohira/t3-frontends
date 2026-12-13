// GET /catalog.json - the marketplace listing: every frontend in frontends/, with download
// counts and compatible versions read live from this repo's GitHub releases.
import * as fs from "node:fs";
import * as path from "node:path";

const REPO = process.env.T3F_REPO ?? "HiteshRohira/t3-frontends";
const UPSTREAM_REPO = "pingdotgg/t3code";
const STABLE_TAG = /^v\d+\.\d+\.\d+$/;

async function github(pathname) {
  const response = await fetch(`https://api.github.com${pathname}`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "t3f-catalog",
      // Unauthenticated calls share a 60/hour limit per Vercel IP; a token raises it to 5,000/hour.
      ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub ${pathname}: ${response.status}`);
  return response.json();
}

// Fallback when GitHub REST API rate-limits anonymous IPs: web release redirects and asset downloads
// do not count against the 60/hour REST API quota, so compatible builds stay visible.
async function fallbackLatestAndIndex() {
  let latestVersion = null;
  const latestResponse = await fetch(`https://github.com/${UPSTREAM_REPO}/releases/latest`, {
    redirect: "manual",
    headers: { "user-agent": "t3f-catalog" },
  });
  const location = latestResponse.headers.get("location") ?? "";
  const match = /\/tag\/(v\d+\.\d+\.\d+)$/.exec(location);
  if (match) latestVersion = match[1].replace(/^v/, "");

  let index = null;
  if (latestVersion) {
    const indexResponse = await fetch(
      `https://github.com/${REPO}/releases/download/v${latestVersion}/index.json`,
      { headers: { "user-agent": "t3f-catalog" } },
    );
    if (indexResponse.ok) index = await indexResponse.json();
  }
  return { latestVersion, index };
}

function readManifests() {
  const directory = path.join(process.cwd(), "frontends");
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      ...JSON.parse(fs.readFileSync(path.join(directory, entry.name, "frontend.json"), "utf8")),
    }));
}

function normalizePreviews(manifest) {
  if (Array.isArray(manifest.previews) && manifest.previews.length > 0) {
    return manifest.previews
      .filter((item) => item && typeof item.src === "string")
      .map((item) => ({
        src: item.src,
        label: item.label ?? "",
        theme: item.theme ?? null,
      }));
  }
  if (typeof manifest.preview === "string" && manifest.preview.length > 0) {
    return [{ src: manifest.preview, label: "Preview", theme: null }];
  }
  return [];
}

export async function buildCatalog({ fetchGitHub = github } = {}) {
  const manifests = readManifests();
  let releases = [];
  let latestVersion = null;
  let fallbackIndex = null;

  try {
    const [ours, upstream] = await Promise.all([
      fetchGitHub(`/repos/${REPO}/releases?per_page=100`),
      fetchGitHub(`/repos/${UPSTREAM_REPO}/releases/latest`),
    ]);
    releases = ours.filter((release) => !release.draft && STABLE_TAG.test(release.tag_name));
    latestVersion = upstream.tag_name?.replace(/^v/, "") ?? null;
  } catch (error) {
    console.error(error);
    try {
      const fallback = await fallbackLatestAndIndex();
      latestVersion = fallback.latestVersion;
      fallbackIndex = fallback.index;
    } catch (fallbackError) {
      console.error(fallbackError);
    }
  }

  const frontends = manifests.map((manifest) => {
    let downloads = 0;
    let updated = manifest.added;
    const builds = [];
    for (const release of releases) {
      const asset = release.assets?.find((candidate) => candidate.name === `${manifest.name}.tar.gz`);
      if (!asset) continue;
      downloads += asset.download_count ?? 0;
      builds.push(release.tag_name.replace(/^v/, ""));
      if (Date.parse(asset.updated_at) > Date.parse(updated)) updated = asset.updated_at;
    }
    if (
      builds.length === 0 &&
      fallbackIndex?.t3code &&
      fallbackIndex.frontends?.[manifest.name]?.status === "ok"
    ) {
      builds.push(fallbackIndex.t3code);
      if (fallbackIndex.builtAt && Date.parse(fallbackIndex.builtAt) > Date.parse(updated)) {
        updated = fallbackIndex.builtAt;
      }
    }

    const previews = normalizePreviews(manifest);
    return {
      name: manifest.name,
      title: manifest.title ?? manifest.name,
      description: manifest.description ?? "",
      author: manifest.author ?? null,
      preview: previews[0]?.src ?? manifest.preview ?? null,
      previews,
      patchUrl: `https://github.com/${REPO}/blob/main/frontends/${manifest.name}/${manifest.name}.patch`,
      added: manifest.added,
      updated,
      downloads,
      builds,
    };
  });

  return { schema: 1, latestVersion, frontends };
}

export async function GET() {
  return Response.json(await buildCatalog(), {
    headers: { "cache-control": "public, s-maxage=600, stale-while-revalidate=86400" },
  });
}
