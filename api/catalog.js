// GET /catalog.json — the marketplace listing: every frontend in frontends/, with download
// counts and compatible versions read live from this repo's GitHub releases.
import * as fs from "node:fs";
import * as path from "node:path";

const REPO = process.env.T3F_REPO ?? "HiteshRohira/t3-frontends";
const STABLE_TAG = /^v\d+\.\d+\.\d+$/;

async function github(pathname) {
  const response = await fetch(`https://api.github.com${pathname}`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "t3f-catalog",
      // Unauthenticated calls share a 60/hour limit per Vercel IP; a token raises it.
      ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub ${pathname}: ${response.status}`);
  return response.json();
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

export async function buildCatalog({ fetchGitHub = github } = {}) {
  const manifests = readManifests();
  let releases = [];
  let latestVersion = null;
  try {
    const [ours, upstream] = await Promise.all([
      fetchGitHub(`/repos/${REPO}/releases?per_page=100`),
      fetchGitHub("/repos/pingdotgg/t3code/releases/latest"),
    ]);
    releases = ours.filter((release) => !release.draft && STABLE_TAG.test(release.tag_name));
    latestVersion = upstream.tag_name?.replace(/^v/, "") ?? null;
  } catch (error) {
    console.error(error);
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
    return {
      name: manifest.name,
      title: manifest.title ?? manifest.name,
      description: manifest.description ?? "",
      author: manifest.author ?? null,
      preview: manifest.preview ?? null,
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
