/**
 * Loading upstream's real CHANGELOG.md — the one network-touching seam in
 * this domain, isolated so every other module stays hermetically testable.
 * Reads upstream's live changelog. The local vendor copy only reflects the
 * last vendor baseline, so a failed fetch must stop review rather than hide
 * missed releases behind stale data.
 */
/** Path upstream itself uses for this file inside its own monorepo. */
const UPSTREAM_CHANGELOG_PATH = "coding-agent/CHANGELOG.md";

export async function fetchLiveChangelog(repoSlug: string, ref = "main"): Promise<string> {
  const url = `https://raw.githubusercontent.com/${repoSlug}/${ref}/${UPSTREAM_CHANGELOG_PATH}`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`upstream-watch fetch: ${url} returned HTTP ${response.status}`);
    }
    return await response.text();
  } catch (error: unknown) {
    if (error instanceof Error && error.message.startsWith("upstream-watch fetch:")) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`upstream-watch fetch: ${url} failed: ${detail}`, { cause: error });
  }
}

export interface LoadedChangelog {
  readonly text: string;
  readonly source: "live";
}

export async function loadChangelog(repoSlug: string): Promise<LoadedChangelog> {
  return { text: await fetchLiveChangelog(repoSlug), source: "live" };
}
