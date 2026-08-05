/**
 * protected-ci-receipt — the release's evidence that the required gate ran on
 * a protected branch at the commit being released.
 *
 * The receipt is caller-supplied, so its own fields prove nothing: anyone who
 * can dispatch the release workflow can write JSON. Structure is checked here,
 * and the run it names is then read back from the GitHub API — the run must
 * belong to this repository, be a completed success, and carry the release
 * commit as its head. `gh` is unavailable or unauthenticated is a failure, not
 * a skip; this is a release preflight, never part of the offline local gate.
 *
 *   GH_TOKEN=<token> tsx tooling/release/protected-ci-receipt.ts <sha> [owner/repo]
 */
import { execFileSync } from "node:child_process";

export const PROTECTED_CI_GATE = "green gate";
export const PROTECTED_CI_COMMAND = "npm run check";

/** Owner, repository, and run id of an Actions run URL. */
const RUN_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/([1-9][0-9]*)$/u;

export interface ProtectedCiReceipt {
  readonly schema: 1;
  readonly commit: string;
  readonly ref: "dev" | "master";
  readonly workflow: "CI";
  readonly gate: typeof PROTECTED_CI_GATE;
  readonly command: typeof PROTECTED_CI_COMMAND;
  readonly url: string;
  readonly result: "success";
}

function fail(message: string): never {
  throw new Error(`protected ci receipt: ${message}`);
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

export function parseProtectedCiReceipt(source: string, repository?: string): ProtectedCiReceipt {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    fail(`is not valid JSON: ${detail}`);
  }
  const value = record(parsed);
  const keys = Object.keys(value).toSorted();
  const expected = ["command", "commit", "gate", "ref", "result", "schema", "url", "workflow"];
  if (keys.join("\n") !== expected.join("\n")) fail("has unexpected fields");

  const receipt = {
    schema: value["schema"],
    commit: text(value["commit"], "commit"),
    ref: text(value["ref"], "ref"),
    workflow: text(value["workflow"], "workflow"),
    gate: text(value["gate"], "gate"),
    command: text(value["command"], "command"),
    url: text(value["url"], "url"),
    result: text(value["result"], "result"),
  };
  if (receipt.schema !== 1) fail("schema must be 1");
  if (!/^[0-9a-f]{40}$/u.test(receipt.commit)) fail("commit must be a lowercase 40-character SHA");
  if (receipt.ref !== "dev" && receipt.ref !== "master") fail("ref must be dev or master");
  if (receipt.workflow !== "CI") fail("workflow must be CI");
  if (receipt.gate !== PROTECTED_CI_GATE) fail(`gate must be ${PROTECTED_CI_GATE}`);
  if (receipt.command !== PROTECTED_CI_COMMAND) fail(`command must be ${PROTECTED_CI_COMMAND}`);
  const url = RUN_URL.exec(receipt.url);
  if (url === null) fail("url must be a GitHub Actions run URL");
  if (repository !== undefined && `${url[1]}/${url[2]}` !== repository) {
    fail(`url names ${url[1]}/${url[2]}, not the releasing repository ${repository}`);
  }
  if (receipt.result !== "success") fail("result must be success");
  return receipt as ProtectedCiReceipt;
}

/** The run id the receipt points at; the URL has already been validated. */
export function protectedCiRunId(receipt: ProtectedCiReceipt): string {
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
export function assertProtectedCiRun(
  response: unknown,
  receipt: ProtectedCiReceipt,
  repository: string,
): void {
  if (typeof response !== "object" || response === null || Array.isArray(response)) {
    fail("the GitHub API returned no run object");
  }
  const run = response as Record<string, unknown>;
  const id = run["id"];
  const expectedId = protectedCiRunId(receipt);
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

export function assertProtectedCiReceipt(
  source: string,
  commit: string,
  repository?: string,
): ProtectedCiReceipt {
  if (!/^[0-9a-f]{40}$/u.test(commit)) fail("release commit must be a lowercase 40-character SHA");
  const receipt = parseProtectedCiReceipt(source, repository);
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
  const receipt = process.env["SYPI_PROTECTED_CI_RECEIPT"];
  const repository = process.argv[3] ?? process.env["GITHUB_REPOSITORY"];
  if (
    commit === undefined ||
    process.argv.length > 4 ||
    receipt === undefined ||
    repository === undefined ||
    repository === ""
  ) {
    fail(
      "usage: GH_TOKEN=<token> SYPI_PROTECTED_CI_RECEIPT=<receipt.json> protected-ci-receipt.ts <release-sha> [owner/repo]",
    );
  }
  const parsed = assertProtectedCiReceipt(receipt, commit, repository);
  assertProtectedCiRun(fetchRun(repository, protectedCiRunId(parsed)), parsed, repository);
}

if (process.argv[1]?.endsWith("protected-ci-receipt.ts")) main();
