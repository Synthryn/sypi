/**
 * ci-receipt records the release's evidence that the required CI run succeeded at
 * the commit being released.
 *
 * The receipt is caller-supplied, so its own fields prove nothing: anyone who
 * can dispatch the release workflow can write JSON. Structure is checked here,
 * and the run it names is then read back from the GitHub API. The run must
 * belong to this repository, be a completed success, and carry the release
 * commit as its head. `gh` missing or unauthenticated is a failure, not a
 * skip; this is a release preflight, never part of the offline local gate.
 *
 *   GH_TOKEN=<token> tsx tooling/release/ci-receipt.ts <sha> [owner/repo]
 */
import { execFileSync } from "node:child_process";

export const CI_WORKFLOW = "CI";

/** Owner, repository, and run id of an Actions run URL. */
const RUN_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/([1-9][0-9]*)$/u;

export interface CiReceipt {
  readonly schema: 1;
  readonly commit: string;
  readonly workflow: typeof CI_WORKFLOW;
  readonly url: string;
  readonly result: "success";
}

function fail(message: string): never {
  throw new Error(`ci receipt: ${message}`);
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") fail(`${field} must be a string`);
  return value;
}

function repositoryOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const name = (value as Record<string, unknown>)["full_name"];
  return typeof name === "string" ? name : undefined;
}

export function parseCiReceipt(source: string, repository?: string): CiReceipt {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    fail(`is not valid JSON: ${detail}`);
  }
  const value = record(parsed);
  const keys = Object.keys(value).toSorted();
  const expected = ["commit", "result", "schema", "url", "workflow"];
  if (keys.join("\n") !== expected.join("\n")) fail("has unexpected fields");

  const receipt = {
    schema: value["schema"],
    commit: text(value["commit"], "commit"),
    workflow: text(value["workflow"], "workflow"),
    url: text(value["url"], "url"),
    result: text(value["result"], "result"),
  };
  if (receipt.schema !== 1) fail("schema must be 1");
  if (!/^[0-9a-f]{40}$/u.test(receipt.commit)) fail("commit must be a lowercase 40-character SHA");
  if (receipt.workflow !== CI_WORKFLOW) fail(`workflow must be ${CI_WORKFLOW}`);
  const url = RUN_URL.exec(receipt.url);
  if (url === null) fail("url must be a GitHub Actions run URL");
  if (repository !== undefined && `${url[1]}/${url[2]}` !== repository) {
    fail(`url names ${url[1]}/${url[2]}, not the releasing repository ${repository}`);
  }
  if (receipt.result !== "success") fail("result must be success");
  return receipt as CiReceipt;
}

/** The run id the receipt points at; the URL has already been validated. */
export function ciRunId(receipt: CiReceipt): string {
  const match = RUN_URL.exec(receipt.url);
  const id = match?.[3];
  if (id === undefined) fail(`url ${receipt.url} has no run id`);
  return id;
}

/**
 * The receipt's claim checked against the run it names. Every field the
 * receipt asserts about the run — that it exists in this repository, finished,
 * succeeded, and ran on the released commit — is re-read from the API rather
 * than believed, so a fabricated receipt fails here even though it parses.
 */
export function assertCiRun(response: unknown, receipt: CiReceipt, repository: string): void {
  if (typeof response !== "object" || response === null || Array.isArray(response)) {
    fail("the GitHub API returned no run object");
  }
  const run = response as Record<string, unknown>;
  const id = run["id"];
  const expectedId = ciRunId(receipt);
  if (String(typeof id === "number" || typeof id === "string" ? id : "") !== expectedId) {
    fail(`the API returned run ${String(id)}, not the receipt's ${expectedId}`);
  }
  const full = repositoryOf(run["repository"]);
  if (full !== repository) fail(`run ${expectedId} belongs to ${full ?? "no repository"}`);
  if (run["status"] !== "completed") fail(`run ${expectedId} is ${String(run["status"])}`);
  if (run["conclusion"] !== "success") {
    fail(`run ${expectedId} concluded ${String(run["conclusion"])}, not success`);
  }
  if (run["head_sha"] !== receipt.commit) {
    fail(`run ${expectedId} ran at ${String(run["head_sha"])}, not ${receipt.commit}`);
  }
  if (run["name"] !== receipt.workflow) {
    fail(`run ${expectedId} is workflow ${String(run["name"])}, not ${receipt.workflow}`);
  }
}

export function assertCiReceipt(source: string, commit: string, repository?: string): CiReceipt {
  if (!/^[0-9a-f]{40}$/u.test(commit)) fail("release commit must be a lowercase 40-character SHA");
  const receipt = parseCiReceipt(source, repository);
  if (receipt.commit !== commit)
    fail(`commit ${receipt.commit} does not match release commit ${commit}`);
  return receipt;
}

/** Reads the run back from GitHub; `gh` missing or unauthenticated throws. */
function fetchRun(repository: string, runId: string): unknown {
  const raw = execFileSync("gh", ["api", `repos/${repository}/actions/runs/${runId}`], {
    encoding: "utf8",
  });
  return JSON.parse(raw) as unknown;
}

function main(): void {
  const commit = process.argv[2];
  const receipt = process.env["SYPI_CI_RECEIPT"];
  const repository = process.argv[3] ?? process.env["GITHUB_REPOSITORY"];
  if (
    commit === undefined ||
    process.argv.length > 4 ||
    receipt === undefined ||
    repository === undefined ||
    repository === ""
  ) {
    fail(
      "usage: GH_TOKEN=<token> SYPI_CI_RECEIPT=<receipt.json> ci-receipt.ts <release-sha> [owner/repo]",
    );
  }
  const parsed = assertCiReceipt(receipt, commit, repository);
  assertCiRun(fetchRun(repository, ciRunId(parsed)), parsed, repository);
}

if (import.meta.main) main();
