export const PROTECTED_CI_GATE = "green gate";
export const PROTECTED_CI_COMMAND = "npm run check";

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

export function parseProtectedCiReceipt(source: string): ProtectedCiReceipt {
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
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/[1-9][0-9]*$/u.test(receipt.url)) {
    fail("url must be a GitHub Actions run URL");
  }
  if (receipt.result !== "success") fail("result must be success");
  return receipt as ProtectedCiReceipt;
}

export function assertProtectedCiReceipt(source: string, commit: string): ProtectedCiReceipt {
  if (!/^[0-9a-f]{40}$/u.test(commit)) fail("release commit must be a lowercase 40-character SHA");
  const receipt = parseProtectedCiReceipt(source);
  if (receipt.commit !== commit)
    fail(`commit ${receipt.commit} does not match release commit ${commit}`);
  return receipt;
}

function main(): void {
  const commit = process.argv[2];
  const receipt = process.env["SYPI_PROTECTED_CI_RECEIPT"];
  if (commit === undefined || process.argv.length !== 3 || receipt === undefined) {
    fail("usage: SYPI_PROTECTED_CI_RECEIPT=<receipt.json> protected-ci-receipt.ts <release-sha>");
  }
  assertProtectedCiReceipt(receipt, commit);
}

if (process.argv[1]?.endsWith("protected-ci-receipt.ts")) main();
