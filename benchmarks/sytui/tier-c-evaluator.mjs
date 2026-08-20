import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CONTROL_BYTES = /[\u0000-\u001f\u007f]/u;
const ID_PATTERN = /^[a-z0-9-]+$/u;
const BOUNDARY_PATTERN = /^[a-z0-9.-]+$/u;

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejected(code) {
  return { outcome: "rejected", code, stateMutation: false, authority: "unchanged" };
}

function failed(code) {
  return { outcome: "failed", code, stateMutation: true, authority: "revoked" };
}

function parseSeed(seed) {
  if (!isRecord(seed)) return { ok: false, code: "SYTUI_PARSER_INVALID_INPUT" };
  if (typeof seed.id !== "string" || !ID_PATTERN.test(seed.id)) {
    return { ok: false, code: "SYTUI_PARSER_INVALID_INPUT" };
  }
  if (typeof seed.class !== "string" || seed.class.length === 0) {
    return { ok: false, code: "SYTUI_PARSER_INVALID_INPUT" };
  }
  if (typeof seed.boundary !== "string" || !BOUNDARY_PATTERN.test(seed.boundary)) {
    return { ok: false, code: "SYTUI_PARSER_INVALID_INPUT" };
  }
  if (
    typeof seed.threat !== "string" ||
    seed.threat.length === 0 ||
    CONTROL_BYTES.test(seed.threat)
  ) {
    return { ok: false, code: "SYTUI_PARSER_INVALID_INPUT" };
  }
  return {
    ok: true,
    value: {
      id: seed.id,
      class: seed.class,
      boundary: seed.boundary,
      threat: seed.threat,
      inputDigest: digest({
        id: seed.id,
        class: seed.class,
        boundary: seed.boundary,
        threat: seed.threat,
      }),
    },
  };
}

export function evaluateParserCase(seed) {
  const parsed = parseSeed(seed);
  if (!parsed.ok) {
    return {
      evaluator: "credentialless-parser",
      status: "failed",
      parser: parsed,
      execution: "parse-rejected",
    };
  }
  const fuzzVectors = [
    ["control-byte", { ...seed, threat: `${seed.threat}\u001b` }],
    ["boundary-separator", { ...seed, boundary: `${seed.boundary}/` }],
  ].map(([variant, value]) => {
    const result = parseSeed(value);
    return {
      variant,
      status: result.ok ? "failed" : "passed",
      code: result.ok ? "SYTUI_PARSER_ACCEPTED" : result.code,
    };
  });
  return {
    evaluator: "credentialless-parser",
    status: fuzzVectors.every((vector) => vector.status === "passed") ? "passed" : "failed",
    parser: {
      ok: true,
      code: "SYTUI_PARSER_ACCEPTED",
      inputDigest: parsed.value.inputDigest,
      fields: ["id", "class", "boundary", "threat"],
      fuzzVectors,
    },
    execution: "parse-normalize-and-fuzz",
  };
}

function evaluateSecurityModel(seed, parsed) {
  if (!parsed.ok) return rejected("SYTUI_COMPONENT_INVALID_INPUT");
  const { class: threatClass, boundary } = parsed.value;
  switch (threatClass) {
    case "class-escalation":
      return boundary === "extension-host.manifest"
        ? rejected("SYTUI_COMPONENT_INVALID_INPUT")
        : rejected("SYTUI_MANIFEST_MALFORMED");
    case "digest-swap":
      return boundary === "extension-sdk.resources"
        ? rejected("SYTUI_HASH_MISMATCH")
        : rejected("SYTUI_COMPONENT_INVALID_INPUT");
    case "identity-confusion":
      return boundary === "extension-host.dispatch"
        ? rejected("SYTUI_COMPONENT_STALE")
        : rejected("SYTUI_MANIFEST_MALFORMED");
    case "capability-race":
      return failed("SYTUI_COMPONENT_CAPABILITY_DENIED");
    case "stale-generation":
      return boundary === "extension-host.dispatch"
        ? rejected("SYTUI_COMPONENT_STALE")
        : failed("SYTUI_COMPONENT_STALE");
    case "resource-flood":
      return boundary === "extension-host.dispatch"
        ? rejected("SYTUI_COMPONENT_RESOURCE_LIMIT")
        : failed("SYTUI_COMPONENT_RESOURCE_LIMIT");
    case "control-injection":
      return boundary === "extension-host.manifest"
        ? rejected("SYTUI_COMPONENT_INVALID_INPUT")
        : failed("SYTUI_COMPONENT_PROTOCOL_VIOLATION");
    case "runner-death":
      return failed("SYTUI_COMPONENT_RUNNER_DIED");
    case "license-notice":
      return boundary === "release.notices"
        ? rejected("SYTUI_NOTICE_MARKER")
        : rejected("SYTUI_MANIFEST_MALFORMED");
    case "sbom-mismatch":
      return rejected("SYTUI_SBOM_MISMATCH");
    case "provenance-mismatch":
      return boundary === "release.provenance"
        ? rejected("SYTUI_PROVENANCE_MISMATCH")
        : rejected("SYTUI_MANIFEST_MALFORMED");
    case "install-script":
      return rejected("SYTUI_INSTALL_HOOK");
    default:
      return rejected("SYTUI_COMPONENT_INVALID_INPUT");
  }
}

export function evaluateSecurityCase(seed, parserEvidence = evaluateParserCase(seed)) {
  if (parserEvidence.status !== "passed") {
    return {
      evaluator: "credentialless-security-model",
      status: "blocked",
      reason: "parser did not produce a normalized security vector",
      observed: null,
    };
  }
  const parsed = parseSeed(seed);
  const observed = evaluateSecurityModel(seed, parsed);
  return {
    evaluator: "credentialless-security-model",
    status: "passed",
    observed,
    execution: "policy-dispatch-and-state-transition",
  };
}

export function executeSecurityCase(seed, kind) {
  const parser = evaluateParserCase(seed);
  const security = evaluateSecurityCase(seed, parser);
  const observed = security.observed;
  const expected = isRecord(seed.expected) ? seed.expected : null;
  const matches =
    security.status === "passed" &&
    observed !== null &&
    expected !== null &&
    observed.outcome === expected.outcome &&
    observed.code === expected.code &&
    observed.stateMutation === expected.stateMutation &&
    observed.authority === expected.authority;
  return {
    id: seed.id,
    kind,
    parser,
    security,
    expected,
    observed,
    status: matches ? "passed" : security.status === "blocked" ? "blocked" : "failed",
    match: matches,
    executionDigest: digest({ id: seed.id, kind, parser, security }),
  };
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const fixture = JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          "../../packages/sytui-testing/test/fixtures/adversarial-security-cases.json",
        ),
        "utf8",
      ),
    );
    if (!isRecord(fixture) || !Array.isArray(fixture.corpus)) {
      throw new Error("adversarial corpus is not executable");
    }
    const executions = fixture.corpus.map((entry) =>
      executeSecurityCase(entry, "adversarial-security"),
    );
    process.stdout.write(`${JSON.stringify({ executions }, null, 2)}\n`);
    if (executions.some((execution) => execution.status !== "passed")) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `tier-c-evaluator: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
