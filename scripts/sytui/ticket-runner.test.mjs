import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildArtifacts,
  loadRouteLab,
  validateRouteLab,
} from "../../benchmarks/sytui/route-lab.mjs";
import {
  createBootstrapReceipt,
  defaultCommand,
  focusedCommand,
  TicketRunnerError,
  runAction,
  validateBootstrapReceipt,
} from "./ticket-runner.mjs";

const roots = [];
const hash = (text) => createHash("sha256").update(text).digest("hex");
const baseCommit = "a".repeat(40);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

void test("registers the P3-02 Solid focused gate", () => {
  assert.deepEqual(focusedCommand("P3-02"), [
    process.execPath,
    "packages/sytui-solid/test/focused.mjs",
  ]);
});

void test("registers the P4-03 security and provenance focused gate", () => {
  assert.deepEqual(focusedCommand("P4-03"), [process.execPath, "scripts/sytui/p4-03-focused.mjs"]);
});

void test("registers the P4-01 route profile focused gate", () => {
  assert.deepEqual(focusedCommand("P4-01"), [process.execPath, "scripts/sytui/p4-01-focused.mjs"]);
});

void test("registers the P4-02 Tier B-D release lab focused gate", () => {
  assert.deepEqual(focusedCommand("P4-02"), [process.execPath, "scripts/sytui/p4-02-focused.mjs"]);
});

void test("registers the P4-05 equivalence and value focused gate", () => {
  assert.deepEqual(focusedCommand("P4-05"), [process.execPath, "scripts/sytui/p4-05-focused.mjs"]);
});

void test("registers the P3-09 author and adapter kit focused gate", () => {
  assert.deepEqual(focusedCommand("P3-09"), [
    "npm",
    "--prefix",
    "packages/sytui-testing",
    "run",
    "ticket:p3-09",
  ]);
});

void test("registers the P4-04 dedicated benchmark focused gate", () => {
  assert.deepEqual(focusedCommand("P4-04"), [
    process.execPath,
    "node_modules/vitest/vitest.mjs",
    "run",
    "--root",
    "packages/sytui-testing",
    "--config",
    "vitest.config.ts",
    "test/dedicated-benchmark.test.ts",
  ]);
});

void test("builds a complete deterministic P4-01 route artifact set", () => {
  const lab = loadRouteLab();
  const validated = validateRouteLab(lab);
  const first = buildArtifacts(lab);
  const second = buildArtifacts(lab);
  assert.deepEqual(second, first);

  const matrix = JSON.parse(first["route-profile-matrix.json"]);
  assert.equal(matrix.summary.totalCells, 24);
  assert.equal(matrix.summary.unsupportedCells, 23);
  assert.equal(matrix.summary.supportedCells, 1);
  assert.equal(matrix.summary.physicalRouteClaims, 0);
  assert.equal(matrix.cells.length, validated.cells.length);
  for (const cell of matrix.cells) {
    assert.equal(typeof cell.evidence.source, "string");
    assert.equal(typeof cell.nextCommand, "string");
    if (cell.status === "unsupported") {
      assert.equal(cell.evidence.routeObserved, false);
      assert.equal(typeof cell.reason, "string");
    }
  }

  assert.match(first["terminal-version-inventory.md"], /## Other hosts/);
  assert.match(first["terminal-version-inventory.md"], /## Runtime/);
  assert.match(first["unsupported-cells.md"], /evidence source/);
});

void test("rejects inventory PTY claims without route evidence", () => {
  const lab = loadRouteLab();
  lab.inventory.host.ptyObserved = true;
  assert.throws(() => validateRouteLab(lab), /PTY evidence requires route evidence/);
});

void test("requires provenance when an unsupported cell supplies evidence", () => {
  const lab = loadRouteLab();
  const cell = lab.cases.cells.find((candidate) => candidate.id === "direct-kitty");
  assert.ok(cell);
  cell.evidence = { routeObserved: false };
  assert.throws(() => validateRouteLab(lab), /evidence kind/);
});

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function fixture({
  malformed = false,
  stale = false,
  worktree,
  branch = "agent/test",
  includeP002 = false,
  includeP003 = false,
  includeP004 = false,
  includeP005 = false,
  includeP006 = false,
  includeP007 = false,
  includeP008 = false,
  includeP101 = false,
  includeP102 = false,
  includeP103 = false,
  includeP104 = false,
  includeP105 = false,
  includeP106 = false,
  includeP402 = false,
  p002Artifact = "spec/sytui/manifest.json",
  p003ArtifactRoot,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-ticket-runner-"));
  roots.push(root);
  const repository = worktree ?? join(root, "repo");
  const controlRoot = join(root, "control");
  const docs = join(root, "docs");
  mkdirSync(repository, { recursive: true });
  mkdirSync(controlRoot, { recursive: true });
  mkdirSync(docs, { recursive: true });
  const tech = "tech\n";
  const agents = "agents\n";
  const plan = `#### P0-00 - Bootstrap\n\n- \`source\`: \`scripts/sytui/**\`\n- \`artifacts\`: \`bootstrap.json\`\n\n#### P0-01 - Runner\n\n- \`source\`: root workspace manifests/scripts; \`scripts/sytui/**\`\n- \`artifacts\`: \`runner-contract.json\`\n\n#### P0-02 - Spec\n\n- \`source\`: \`spec/sytui/**\`; \`packages/sytui-spec/**\`\n- \`artifacts\`: \`${p002Artifact}\`\n\n#### P0-03 - Schemas\n\n- \`source\`: \`packages/sytui-spec/**\`; schema and vector fixtures\n- \`artifacts\`: \`closed-schema-report.json\`\n\n#### P0-04 - Admission\n\n- \`source\`: \`packages/sytui-spec/**\`; \`packages/sytui-core/**\`\n- \`artifacts\`: \`validator-matrix.json\`\n\n#### P0-05 - Scenario runner\n\n- \`source\`: \`packages/sytui-testing/**\`\n- \`artifacts\`: \`scenario-format.json\`; \`runner-report.md\`; \`golden-diffs/\`\n\n#### P0-06 - Memory host\n\n- \`source\`: \`packages/sytui-core/**\`; memory-host and fault-writer tests\n- \`artifacts\`: \`memory-host-traces.json\`; \`fault-injection-matrix.md\`; \`recovery-vectors.json\`\n\n#### P0-07 - Localization\n\n- \`source\`: \`packages/sytui-testing/**\`; \`scripts/sytui/**\`; \`benchmarks/sytui/**\`\n- \`artifacts\`: \`localization-matrix.json\`; \`defect-register.md\`; \`thirty-defect-report.md\`\n\n#### P0-08 - Quality\n\n- \`source\`: package manifests, nested lint configs, notices, SBOM/check scripts, policy/error runners, and package tests\n- \`artifacts\`: \`attribution-report.json\`; \`package-check-report.md\`; \`offline-install-report.md\`; \`strict-gate-report.json\`; \`suppression-audit.md\`\n\n#### P1-01 - Scene admission\n\n- \`source\`: \`packages/sytui-spec/**\`; \`packages/sytui-core/**\`; admission tests\n- \`artifacts\`: \`admission-vectors.json\`; \`generation-rejection-report.md\`; \`value-boundary-report.md\`\n`;
  const planWithP102 = `${plan}\n\n#### P1-02 - Lifecycle\n\n- \`source\`: \`packages/sytui-core/**\`; lifecycle and scheduler tests\n- \`artifacts\`: \`lifecycle-traces.json\`; \`queue-policy-report.md\`; \`cancellation-vectors.json\`\n`;
  const planWithP103 = `${planWithP102}\n\n#### P1-03 - Layout\n\n- \`source\`: \`packages/sytui-core/**\`; layout vectors and solver tests\n- \`artifacts\`: \`layout-vectors.json\`; \`quantization-proof.md\`; \`narrow-width-report.md\`\n`;
  const planWithP104 = `${planWithP103}\n\n#### P1-04 - Unicode\n\n- \`source\`: \`packages/sytui-core/**\`; pinned Unicode data and Unicode fixtures\n- \`artifacts\`: \`unicode-profile.json\`; \`width-vectors.json\`; \`span-ownership-report.md\`\n`;
  const planWithP105 = `${planWithP104}\n\n#### P1-05 - CellFrame\n\n- \`source\`: \`packages/sytui-core/**\`; frame and composition tests\n- \`artifacts\`: \`cellframe-schema.json\`; \`composition-vectors.json\`; \`frame-hash-report.md\`\n`;
  const planWithP106 = `${planWithP105}\n\n#### P1-06 - StyleIR\n\n- \`source\`: \`packages/sytui-core/**\`; \`packages/sytui-jsx/**\`; style and theme tests\n- \`artifacts\`: \`style-ir-schema.json\`; \`utility-grammar.md\`; \`theme-vectors.json\`\n`;
  const planWithP402 = `${planWithP106}\n\n#### P4-02 - Tier B-D release lab\n\n- \`source\`: \`scripts/sytui/**\`; \`benchmarks/sytui/**\`\n- \`artifacts\`: \`tier-bcd-report.json\`; \`witness-lock.json\`; \`release-lab-matrix.md\`; \`scheduled-failure-log.json\`\n`;
  writeFileSync(join(docs, "TECH.md"), tech);
  writeFileSync(join(docs, "AGENTS.md"), agents);
  const planDocument = includeP402 ? planWithP402 : planWithP106;
  writeFileSync(join(docs, "PLAN.md"), planDocument);
  const document = (file, content, changed = false) => ({
    path: join(docs, file),
    sha256: changed ? hash(`${content}stale`) : hash(content),
  });
  const authority = {
    documents: {
      plan: document("PLAN.md", planDocument),
      sytuiAgents: document("AGENTS.md", agents),
      tech: document("TECH.md", tech, stale),
    },
  };
  writeJson(join(controlRoot, "authority.json"), authority);
  writeJson(join(controlRoot, "baseline.json"), { schemaVersion: 1 });
  const participantSchema = {
    additionalProperties: false,
    properties: {
      effort: { type: "string" },
      model: { type: "string" },
      owner: { type: "string" },
    },
    type: "object",
  };
  const ticketAuthoritySchema = {
    additionalProperties: false,
    properties: {
      agentsSha256: { type: "string" },
      branch: { type: "string" },
      planSha256: { type: "string" },
      reason: { type: "string" },
      repairCommit: { type: "string" },
      repairOf: { type: "string" },
      task: { type: "string" },
      techSha256: { type: "string" },
    },
    type: "object",
  };
  const ticketSchema = {
    additionalProperties: false,
    properties: {
      allowedScopes: { items: { type: "string" }, minItems: 1, type: "array" },
      authority: ticketAuthoritySchema,
      backup: { ...participantSchema, type: ["object", "null"] },
      baseCommit: { type: ["string", "null"] },
      branch: { type: "string" },
      coordinatorPrerequisiteCommits: { items: { type: "string" }, type: "array" },
      gate: {
        enum: [
          "accepted",
          "blocked",
          "failed",
          "in-progress",
          "in_progress",
          "not-run",
          "passed",
          "pending",
          "reserved",
          "review",
          "reverted",
          "running",
        ],
        type: "string",
      },
      handoff: { type: ["string", "null"] },
      implementationCommit: { type: "string" },
      leaseUntil: { type: ["string", "null"] },
      nextAction: { type: "string" },
      owner: { type: ["string", "null"] },
      phase: { pattern: "^P[0-5]$", type: "string" },
      prerequisiteArtifacts: { items: { type: "string" }, type: "array" },
      priorAcceptance: {
        additionalProperties: false,
        properties: { gate: { type: "string" }, reason: { type: "string" } },
        type: "object",
      },
      priorBlocker: {
        additionalProperties: false,
        properties: {
          gate: { type: "string" },
          implementationCommit: { type: "string" },
          nextCommand: { type: "string" },
          reason: { type: "string" },
          state: { type: "string" },
        },
        type: "object",
      },
      priorImplementationCommit: { type: "string" },
      primary: { ...participantSchema, type: ["object", "null"] },
      publication: { type: "string" },
      reason: { type: "string" },
      repositoryArtifactRoot: { minLength: 1, type: "string" },
      reviewer: { ...participantSchema, type: ["object", "null"] },
      runnerRepairPaths: { items: { type: "string" }, type: "array" },
      state: {
        enum: ["accepted", "blocked", "in_progress", "planned", "reserved", "reverted", "review"],
        type: "string",
      },
      ticket: { pattern: "^P[0-5]-[0-9]{2}$", type: "string" },
      title: { minLength: 1, type: "string" },
      worktree: { type: ["string", "null"] },
    },
    required: [
      "ticket",
      "state",
      "phase",
      "title",
      "owner",
      "primary",
      "backup",
      "reviewer",
      "baseCommit",
      "worktree",
      "leaseUntil",
      "authority",
      "prerequisiteArtifacts",
      "allowedScopes",
      "gate",
      "handoff",
    ],
    type: "object",
  };
  writeJson(join(controlRoot, "register-schema.json"), {
    $id: "https://sytui.local/test/register.schema.json",
    $schema: "https://json-schema.org/draft/2020-12/schema",
    additionalProperties: false,
    properties: {
      authority: { minLength: 1, type: "string" },
      baseline: { minLength: 1, type: "string" },
      controlId: { minLength: 1, type: "string" },
      registerSchema: { minLength: 1, type: "string" },
      schemaVersion: { const: 1 },
      tickets: { items: ticketSchema, minItems: 1, type: "array" },
    },
    required: ["schemaVersion", "controlId", "authority", "baseline", "registerSchema", "tickets"],
    type: "object",
  });
  const common = {
    allowedScopes: ["B"],
    authority: {
      agentsSha256: authority.documents.sytuiAgents.sha256,
      branch,
      planSha256: authority.documents.plan.sha256,
      techSha256: authority.documents.tech.sha256,
    },
    backup: null,
    baseCommit,
    gate: "accepted",
    handoff: null,
    implementationCommit: baseCommit,
    leaseUntil: "2030-01-01T00:00:00Z",
    owner: "worker",
    phase: "P0",
    primary: null,
    prerequisiteArtifacts: [],
    reviewer: null,
    state: "accepted",
    title: "Bootstrap",
    worktree: repository,
  };
  const p000 = { ...common, ticket: "P0-00" };
  const hasP103 = includeP103 || includeP104 || includeP105 || includeP106;
  const hasP104 = includeP104 || includeP105 || includeP106;
  const hasP106 = includeP106;
  const hasP105 = includeP105 || includeP106;
  const hasP102 = includeP102 || hasP103;
  const hasP101 = includeP101 || hasP102;
  const hasP004 = includeP004 || includeP005 || hasP101;
  const hasP003 = includeP003 || hasP004;
  const hasP002 = includeP002 || hasP003;
  const hasP007 = includeP007 || includeP008 || hasP101;
  const hasP006 = includeP006 || hasP007;
  const p001 = {
    ...common,
    authority: { ...common.authority, branch },
    gate: hasP002 ? "accepted" : "in_progress",
    handoff: hasP002 ? "P0-02" : null,
    prerequisiteArtifacts: ["P0-00"],
    state: hasP002 ? "accepted" : "in_progress",
    ticket: "P0-01",
    title: "Runner",
  };
  const p002 = {
    ...common,
    authority: { ...common.authority, branch },
    gate: hasP003 ? "accepted" : "in_progress",
    handoff: hasP003 ? "P0-03" : null,
    prerequisiteArtifacts: ["P0-01"],
    state: hasP003 ? "accepted" : "in_progress",
    ticket: "P0-02",
    title: "Spec",
  };
  const p003 = {
    ...common,
    allowedScopes: ["C", "K"],
    authority: { ...common.authority, branch },
    gate: hasP004 ? "accepted" : "in_progress",
    handoff: hasP004 ? "P0-04" : null,
    prerequisiteArtifacts: ["P0-02"],
    state: hasP004 ? "accepted" : "in_progress",
    ticket: "P0-03",
    title: "Schemas",
    ...(p003ArtifactRoot === undefined ? {} : { repositoryArtifactRoot: p003ArtifactRoot }),
  };
  const p004 = {
    ...common,
    allowedScopes: ["C", "D"],
    authority: { ...common.authority, branch },
    gate: includeP005 || hasP101 ? "accepted" : "in_progress",
    handoff: includeP005 || hasP101 ? "P0-05" : null,
    prerequisiteArtifacts: ["P0-03"],
    state: includeP005 || hasP101 ? "accepted" : "in_progress",
    ticket: "P0-04",
    title: "Admission",
  };
  const p005 = {
    ...common,
    allowedScopes: ["C", "G"],
    authority: { ...common.authority, branch },
    gate: hasP006 ? "accepted" : "in_progress",
    handoff: hasP006 ? "P0-06" : null,
    prerequisiteArtifacts: ["P0-04"],
    state: hasP006 ? "accepted" : "in_progress",
    ticket: "P0-05",
    title: "Scenario runner",
  };
  const p006 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP007 ? "accepted" : "in_progress",
    handoff: hasP007 ? "P0-07" : null,
    prerequisiteArtifacts: ["P0-05"],
    state: hasP007 ? "accepted" : "in_progress",
    ticket: "P0-06",
    title: "Memory host",
  };
  const p007 = {
    ...common,
    allowedScopes: ["G", "K"],
    authority: { ...common.authority, branch },
    gate: includeP008 || hasP101 ? "accepted" : "in_progress",
    handoff: includeP008 || hasP101 ? "P0-08" : null,
    prerequisiteArtifacts: ["P0-06"],
    state: includeP008 || hasP101 ? "accepted" : "in_progress",
    ticket: "P0-07",
    title: "Localization",
  };
  const p008 = {
    ...common,
    allowedScopes: ["B", "K", "L"],
    authority: { ...common.authority, branch },
    gate: hasP101 ? "accepted" : "in_progress",
    handoff: hasP101 ? "P1-01" : null,
    prerequisiteArtifacts: ["P0-07"],
    state: hasP101 ? "accepted" : "in_progress",
    ticket: "P0-08",
    title: "Quality",
  };
  const p101 = {
    ...common,
    allowedScopes: ["C", "D"],
    authority: { ...common.authority, branch },
    gate: hasP102 ? "accepted" : "in_progress",
    handoff: hasP102 ? "P1-02" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P0-08"],
    state: hasP102 ? "accepted" : "in_progress",
    ticket: "P1-01",
    title: "Scene admission",
  };
  const p102 = {
    ...common,
    allowedScopes: ["D"],
    authority: { ...common.authority, branch },
    gate: hasP103 ? "accepted" : "in_progress",
    handoff: hasP103 ? "P1-03" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01"],
    state: hasP103 ? "accepted" : "in_progress",
    ticket: "P1-02",
    title: "Lifecycle",
  };
  const p103 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP104 ? "accepted" : "in_progress",
    handoff: hasP104 ? "P1-04" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01", "P1-02"],
    state: hasP104 ? "accepted" : "in_progress",
    ticket: "P1-03",
    title: "Layout",
  };
  const p104 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP105 ? "accepted" : "in_progress",
    handoff: hasP105 ? "P1-05" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-03"],
    state: hasP105 ? "accepted" : "in_progress",
    ticket: "P1-04",
    title: "Unicode",
  };
  const p105 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP106 ? "accepted" : "in_progress",
    handoff: hasP106 ? "P1-06" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-02", "P1-03", "P1-04"],
    state: hasP106 ? "accepted" : "in_progress",
    ticket: "P1-05",
    title: "CellFrame",
  };
  const p106 = {
    ...common,
    allowedScopes: ["D", "E"],
    authority: { ...common.authority, branch },
    gate: "in_progress",
    handoff: null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01", "P1-03", "P1-05"],
    state: "in_progress",
    ticket: "P1-06",
    title: "StyleIR",
  };
  const p402 = {
    ...common,
    allowedScopes: ["F", "G", "K", "L"],
    authority: { ...common.authority, branch },
    gate: "passed",
    handoff: null,
    phase: "P4",
    state: "accepted",
    ticket: "P4-02",
    title: "Tier B-D release lab",
  };
  const register = {
    authority: "authority.json",
    baseline: "baseline.json",
    controlId: "fixture",
    registerSchema: "register-schema.json",
    schemaVersion: 1,
    tickets: malformed
      ? {}
      : [
          p000,
          p001,
          ...(hasP002 ? [p002] : []),
          ...(hasP003 ? [p003] : []),
          ...(hasP004 ? [p004] : []),
          ...(includeP005 || hasP101 ? [p005] : []),
          ...(hasP006 ? [p006] : []),
          ...(hasP007 ? [p007] : []),
          ...(includeP008 || hasP101 ? [p008] : []),
          ...(hasP101 ? [p101] : []),
          ...(hasP102 ? [p102] : []),
          ...(hasP103 ? [p103] : []),
          ...(includeP104 || includeP105 || includeP106 ? [p104] : []),
          ...(includeP105 || includeP106 ? [p105] : []),
          ...(includeP106 ? [p106] : []),
          ...(includeP402 ? [p402] : []),
        ],
  };
  if (Array.isArray(register.tickets)) {
    const registeredIds = new Set(register.tickets.map((ticket) => ticket.ticket));
    const filteredPlan = planDocument
      .split(/(?=^#### P[0-5]-[0-9]{2} - )/m)
      .filter((packet) => {
        const ticketId = /^#### (P[0-5]-[0-9]{2}) - /m.exec(packet)?.[1];
        return ticketId === undefined || registeredIds.has(ticketId);
      })
      .join("");
    writeFileSync(authority.documents.plan.path, filteredPlan);
    authority.documents.plan.sha256 = hash(filteredPlan);
    for (const ticket of register.tickets) {
      ticket.authority.planSha256 = authority.documents.plan.sha256;
    }
    writeJson(join(controlRoot, "authority.json"), authority);
  }
  writeJson(join(controlRoot, "tickets.json"), register);
  return { branch, controlRoot, root, worktree: repository };
}

function command({ binaryDiff = "", branch, changed = [], worktree }) {
  return (executable, args, cwd) => {
    assert.equal(executable, "git");
    assert.equal(cwd, worktree);
    if (args.join(" ") === "rev-parse --show-toplevel") return worktree;
    if (args.join(" ") === "rev-parse HEAD") return baseCommit;
    if (args.join(" ") === "branch --show-current") return branch;
    if (args.join(" ") === `merge-base HEAD ${baseCommit}`) return baseCommit;
    if (args.join(" ") === `diff --name-only ${baseCommit}`) return changed.join("\n");
    if (args.join(" ") === `diff --binary ${baseCommit}`) return binaryDiff;
    throw new Error(`unexpected git command: ${args.join(" ")}`);
  };
}

function writePassedArtifacts(controlRoot, ticket, artifacts, artifactSources = {}) {
  const directory = join(controlRoot, "artifacts", ticket);
  mkdirSync(directory, { recursive: true });
  const files = {
    "commands.txt": "command\n",
    "diff.txt": "no diff\n",
    "handoff.md": "handoff\n",
    ...artifacts,
  };
  const register = JSON.parse(readFileSync(join(controlRoot, "tickets.json"), "utf8"));
  const registeredTicket = register.tickets.find((candidate) => candidate.ticket === ticket);
  assert.ok(registeredTicket);
  const authority = JSON.parse(readFileSync(join(controlRoot, "authority.json"), "utf8"));
  const plan = readFileSync(authority.documents.plan.path, "utf8");
  const heading = new RegExp(`^#### ${ticket.replace("-", "\\-")} - .+$`, "m").exec(plan);
  assert.ok(heading);
  const packet = plan.slice(heading.index + heading[0].length);
  const artifactLine = /^- `artifacts`: (.+)$/m.exec(packet);
  assert.ok(artifactLine);
  const packetArtifacts = [...artifactLine[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  const entry = {
    authority: Object.fromEntries(
      Object.entries(authority.documents).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
    baseCommit: registeredTicket.baseCommit,
    branch: registeredTicket.authority.branch,
    implementationCommit: registeredTicket.implementationCommit,
    packetArtifacts,
    ticket,
    worktree: registeredTicket.worktree,
  };
  if (ticket === "P0-00") {
    files["bootstrap.json"] = JSON.stringify({
      authority: entry.authority,
      branch: entry.branch,
      head: baseCommit,
      repoRoot: realpathSync(registeredTicket.worktree),
      schemaVersion: 2,
      status: "passed",
      ticket,
    });
  }
  for (const [name, value] of Object.entries(files)) writeFileSync(join(directory, name), value);
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(join(directory, "entry.json"), entryBytes);
  const artifactDigests = Object.fromEntries(
    Object.entries({ ...files, "entry.json": entryBytes }).map(([name, value]) => [
      name,
      hash(value),
    ]),
  );
  const result = {
    artifactDigests,
    artifactSources,
    status: "passed",
    ticket,
  };
  if (ticket === "P0-00") {
    result.focused = {
      command: focusedCommand(ticket),
      output: files["bootstrap.json"],
    };
  }
  writeJson(join(directory, "result.json"), result);
}

function writeImmutableSources(controlRoot, ticket, artifacts) {
  const directory = join(controlRoot, "artifacts", ticket);
  const receipt = readFileSync(join(directory, "result.json"));
  const ticketsPath = join(controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const registeredTicket = register.tickets.find((candidate) => candidate.ticket === ticket);
  assert.ok(registeredTicket);
  registeredTicket.coordinatorPrerequisiteCommits = [
    ...new Set([
      ...(registeredTicket.coordinatorPrerequisiteCommits ?? []),
      ...Object.values(artifacts).map((source) => source.commit),
    ]),
  ];
  writeJson(ticketsPath, register);
  writeJson(join(directory, "immutable-sources.json"), {
    artifacts,
    receiptSha256: hash(receipt),
    ticket,
  });
}

function options(fixtureValue, changed = []) {
  return {
    command: command({ ...fixtureValue, changed }),
    controlRoot: fixtureValue.controlRoot,
    now: "2029-01-01T00:00:00Z",
    repoRoot: fixtureValue.worktree,
  };
}

function bootstrapOptions(fixtureValue, changed = []) {
  const authority = JSON.parse(
    readFileSync(join(fixtureValue.controlRoot, "authority.json"), "utf8"),
  );
  const fallback = command({ ...fixtureValue, changed });
  return {
    authorityDocuments: authority.documents,
    command: (executable, args, cwd) => {
      if (args.join(" ") === "rev-parse --show-toplevel") return fixtureValue.worktree;
      if (args.join(" ") === "rev-parse HEAD") return baseCommit;
      return fallback(executable, args, cwd);
    },
    repoRoot: fixtureValue.worktree,
  };
}

function reserveBootstrap(fixtureValue) {
  const ticketsPath = join(fixtureValue.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const bootstrap = register.tickets.find((ticket) => ticket.ticket === "P0-00");
  assert.ok(bootstrap);
  bootstrap.gate = "reserved";
  bootstrap.state = "reserved";
  const runner = register.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(runner);
  runner.baseCommit = null;
  runner.gate = "not-run";
  runner.owner = null;
  runner.state = "planned";
  runner.worktree = null;
  runner.leaseUntil = null;
  writeJson(ticketsPath, register);
}

function prepareP002Prerequisite(value) {
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestText = "manifest\n";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, manifestText);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(manifestText);
  writeJson(resultPath, result);
}

void test("creates and validates a deterministic schema-v2 bootstrap receipt", () => {
  const value = fixture();
  const receipt = createBootstrapReceipt(bootstrapOptions(value));
  assert.equal(receipt.schemaVersion, 2);
  assert.equal(receipt.ticket, "P0-00");
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.repoRoot, realpathSync(value.worktree));
  assert.equal(receipt.branch, value.branch);
  assert.equal(receipt.head, baseCommit);
  assert.deepEqual(
    receipt.authority,
    Object.fromEntries(
      Object.entries(
        JSON.parse(readFileSync(join(value.controlRoot, "authority.json"), "utf8")).documents,
      ).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
  );
  assert.deepEqual(validateBootstrapReceipt(receipt, bootstrapOptions(value)), receipt);
  assert.deepEqual(
    createBootstrapReceipt(bootstrapOptions(value)),
    createBootstrapReceipt(bootstrapOptions(value)),
  );
});

void test("rejects stale bootstrap proof fields and authority hashes", () => {
  const value = fixture();
  const proofOptions = bootstrapOptions(value);
  const receipt = createBootstrapReceipt(proofOptions);
  for (const [field, replacement] of [
    ["repoRoot", "/wrong"],
    ["branch", "wrong"],
    ["head", "b".repeat(40)],
  ]) {
    assert.throws(
      () => validateBootstrapReceipt({ ...receipt, [field]: replacement }, proofOptions),
      (error) => error instanceof TicketRunnerError && error.code === "GATE",
      field,
    );
  }
  assert.throws(
    () =>
      validateBootstrapReceipt(
        { ...receipt, authority: { ...receipt.authority, planSha256: "f".repeat(64) } },
        proofOptions,
      ),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.throws(
    () => validateBootstrapReceipt({ ...receipt, schemaVersion: 1 }, proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("keeps blocked bootstrap tickets out of the receipt path", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const bootstrap = register.tickets.find((ticket) => ticket.ticket === "P0-00");
  assert.ok(bootstrap);
  bootstrap.gate = "blocked";
  bootstrap.state = "blocked";
  writeJson(ticketsPath, register);
  assert.throws(
    () => runAction("bootstrap", ["--ticket", "P0-00"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("emits a schema-v2 P0-00 entry from the bootstrap focused proof", () => {
  const value = fixture();
  reserveBootstrap(value);
  runAction("test", ["--ticket", "P0-00"], {
    ...options(value),
    ...bootstrapOptions(value),
  });
  const directory = join(value.controlRoot, "artifacts", "P0-00");
  const entry = JSON.parse(readFileSync(join(directory, "entry.json"), "utf8"));
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  const bootstrap = readFileSync(join(directory, "bootstrap.json"), "utf8");
  assert.equal(entry.schemaVersion, 2);
  assert.equal(entry.ticket, "P0-00");
  assert.equal(result.status, "passed");
  assert.equal(bootstrap, result.focused.output);
  assert.equal(result.artifactDigests["bootstrap.json"], hash(bootstrap));
  assert.deepEqual(
    JSON.parse(result.focused.output),
    createBootstrapReceipt(bootstrapOptions(value)),
  );
});

void test("rejects arbitrary or stale P0-00 bootstrap evidence at artifact admission", () => {
  const value = fixture();
  reserveBootstrap(value);
  const proofOptions = { ...options(value), ...bootstrapOptions(value) };
  runAction("test", ["--ticket", "P0-00"], proofOptions);
  const directory = join(value.controlRoot, "artifacts", "P0-00");
  const bootstrapPath = join(directory, "bootstrap.json");
  writeFileSync(bootstrapPath, "arbitrary bootstrap\n");
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-00"], proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );

  const receipt = createBootstrapReceipt(bootstrapOptions(value));
  receipt.head = "b".repeat(40);
  writeFileSync(bootstrapPath, JSON.stringify(receipt));
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-00"], proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("writes the standalone bootstrap proof to bootstrap.json", () => {
  const value = fixture();
  reserveBootstrap(value);
  const proofOptions = { ...options(value), ...bootstrapOptions(value) };
  const output = runAction("bootstrap", ["--ticket", "P0-00"], proofOptions);
  assert.equal(
    readFileSync(join(value.controlRoot, "artifacts", "P0-00", "bootstrap.json"), "utf8"),
    output,
  );
});

void test("accepts a valid entry with accepted prerequisite evidence", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.match(
    runAction("entry", ["--ticket", "P0-01"], options(value, ["scripts/sytui/ticket-runner.mjs"])),
    /accepted/,
  );
});

void test("reuses validated authority bytes and hashes within one command", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const readMetrics = { fileReads: 0, hashMemoHits: 0, hashes: 0, memoHits: 0 };
  assert.match(
    runAction("entry", ["--ticket", "P0-01"], {
      ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
      readMetrics,
    }),
    /accepted/,
  );
  const entry = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json"), "utf8"),
  );
  const authority = JSON.parse(readFileSync(join(value.controlRoot, "authority.json"), "utf8"));
  assert.deepEqual(
    entry.authority,
    Object.fromEntries(
      Object.entries(authority.documents).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
  );
  assert.ok(readMetrics.hashes > 0);
  assert.ok(readMetrics.hashMemoHits > 0);
  assert.ok(readMetrics.memoHits > 0);
});

void test("rejects a replaced path before reusing its memoized bytes", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  let replaced = false;
  const readMetrics = {
    beforeMemoHit(path) {
      if (replaced) return;
      replaced = true;
      const replacement = `${path}.replacement`;
      writeFileSync(replacement, readFileSync(path));
      renameSync(replacement, path);
    },
    fileReads: 0,
    hashMemoHits: 0,
    hashes: 0,
    memoHits: 0,
  };
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
        readMetrics,
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.equal(replaced, true);
});

void test("rejects a same-inode mutation before reusing memoized authority bytes", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  let mutated = false;
  const readMetrics = {
    beforeMemoHit(path) {
      if (mutated) return;
      mutated = true;
      const before = lstatSync(path);
      const bytes = readFileSync(path);
      bytes[0] ^= 1;
      writeFileSync(path, bytes);
      const after = lstatSync(path);
      assert.equal(after.ino, before.ino);
      assert.equal(after.size, before.size);
    },
    fileReads: 0,
    hashMemoHits: 0,
    hashes: 0,
    memoHits: 0,
  };
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
        readMetrics,
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.equal(mutated, true);
});

void test("writes a newline-terminated binary patch artifact", () => {
  const value = fixture();
  const diff =
    "diff --git a/example b/example\nindex 0000000..1111111 100644\n--- a/example\n+++ b/example";
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });

  runAction("entry", ["--ticket", "P0-01"], {
    ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
    command: command({
      ...value,
      binaryDiff: diff,
      changed: ["scripts/sytui/ticket-runner.mjs"],
    }),
  });

  assert.equal(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "diff.patch"), "utf8"),
    `${diff}\n`,
  );
});

void test("preserves Git stdout bytes before normalizing a patch terminator", () => {
  const value = fixture();
  const patch = "diff --git a/example b/example\n+x  \n";
  assert.equal(
    defaultCommand(
      process.execPath,
      ["-e", `process.stdout.write(${JSON.stringify(patch)})`],
      value.worktree,
    ),
    patch,
  );
});

void test("accepts an explicitly registered runner repair outside a package packet", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const tickets = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = tickets.tickets.find((candidate) => candidate.ticket === "P0-02");
  ticket.runnerRepairPaths = ["scripts/sytui/ticket-runner.mjs"];
  writeJson(ticketsPath, tickets);

  assert.match(
    runAction("entry", ["--ticket", "P0-02"], {
      ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
      command: command({ ...value, changed: ["scripts/sytui/ticket-runner.mjs"] }),
    }),
    /accepted/,
  );
});

void test("rejects stale authority", () => {
  const value = fixture({ stale: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("rejects a wrong branch or worktree", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], { ...options(value), repoRoot: "/wrong" }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        command: command({ ...value, branch: "wrong" }),
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("rejects an artifact entry with stale authority metadata", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const entryPath = join(value.controlRoot, "artifacts", "P0-01", "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority.planSha256 = "f".repeat(64);
  writeJson(entryPath, entry);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("stale plan authority hash"),
  );
});

void test("accepts a migrated receipt with legacy authority aliases and v2 binding", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority = {
    tech: entry.authority.techSha256,
    plan: entry.authority.planSha256,
    sytuiAgents: entry.authority.agentsSha256,
  };
  entry.schemaVersion = 2;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
});

void test("rejects an unbound version-one receipt before accepted evidence is consumed", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority = {
    tech: entry.authority.techSha256,
    plan: entry.authority.planSha256,
    sytuiAgents: entry.authority.agentsSha256,
  };
  delete entry.implementationCommit;
  delete entry.schemaVersion;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("no implementation commit binding"),
  );
});

void test("requires the implementation binding on version-two receipts", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.schemaVersion = 2;
  delete entry.implementationCommit;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("stale implementation commit"),
  );
});

void test("rejects an artifact entry with stale base, branch, or implementation", () => {
  for (const [field, valueForField, expectedMessage] of [
    ["baseCommit", "b".repeat(40), "stale base commit"],
    ["branch", "wrong", "bound to branch"],
    ["implementationCommit", "c".repeat(40), "stale implementation commit"],
  ]) {
    const value = fixture();
    writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
    writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
    const entryPath = join(value.controlRoot, "artifacts", "P0-01", "entry.json");
    const entry = JSON.parse(readFileSync(entryPath, "utf8"));
    entry[field] = valueForField;
    writeJson(entryPath, entry);

    assert.throws(
      () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
      (error) =>
        error instanceof TicketRunnerError &&
        error.code === "GATE" &&
        error.message.includes(expectedMessage),
      field,
    );
  }
});

void test("rejects a conditional P4-02 report and blocked schedule receipt", () => {
  const value = fixture({ includeP402: true });
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "tier-bcd-report.json": '{"status":"conditional"}\n',
    "witness-lock.json": "witness\n",
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": '{"status":"blocked"}\n',
  });

  assert.throws(
    () => runAction("phase", ["--phase", "P4"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("conditional/blocked"),
  );
});

void test("accepts P4-02 only when every producer target and schedule is available", () => {
  const value = fixture({ includeP402: true });
  const targetIds = [
    "darwin-arm64-pty",
    "linux-x64-pty",
    "windows-x64-conpty",
    "darwin-arm64-tmux",
    "linux-x64-zellij",
    "linux-x64-screen",
  ];
  const scheduleIds = [
    "nightly-parser-fuzz",
    "nightly-adversarial",
    "weekly-parser-fuzz",
    "weekly-adversarial",
    "weekly-release-lab",
  ];
  const targets = targetIds.map((id) => ({
    attestationStatus: "verified",
    id,
    parser: "available",
    routeEvidence: "available",
    status: "available",
  }));
  const report = {
    claims: {
      conditionalJobs: 0,
      physicalRouteClaims: targets.length,
      supportedCells: targets.length,
    },
    release: {
      availableTargets: targets.length,
      conditionalTargets: 0,
      targets,
      totalTargets: targets.length,
    },
    status: "available",
  };
  const schedule = {
    failClosed: true,
    runs: scheduleIds.map((id) => ({
      blockers: [],
      capabilityDisables: [],
      failures: [],
      id,
      nextCommand: "none",
      status: "passed",
    })),
    status: "passed",
  };
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": `${JSON.stringify(schedule)}\n`,
    "tier-bcd-report.json": `${JSON.stringify(report)}\n`,
    "witness-lock.json": "witness\n",
  });

  assert.match(runAction("phase", ["--phase", "P4"], options(value)), /P4 accepted/);
});

void test("rejects an available P4-02 report with incomplete target claims", () => {
  const value = fixture({ includeP402: true });
  const report = {
    claims: { conditionalJobs: 0, physicalRouteClaims: 1, supportedCells: 1 },
    release: {
      availableTargets: 1,
      conditionalTargets: 0,
      targets: [
        {
          attestationStatus: "verified",
          id: "darwin-arm64-pty",
          parser: "available",
          routeEvidence: "available",
          status: "available",
        },
      ],
      totalTargets: 1,
    },
    status: "available",
  };
  const schedule = {
    failClosed: true,
    runs: [],
    status: "passed",
  };
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": `${JSON.stringify(schedule)}\n`,
    "tier-bcd-report.json": `${JSON.stringify(report)}\n`,
    "witness-lock.json": "witness\n",
  });

  assert.throws(
    () => runAction("phase", ["--phase", "P4"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("exact available target coverage"),
  );
});

void test("rejects missing tickets and malformed control data", () => {
  const missing = fixture();
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-02"], options(missing)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  const malformed = fixture({ malformed: true });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(malformed)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("applies the closed register schema before dispatch", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  register.unregisteredMetadata = true;
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("contains undeclared register field unregisteredMetadata"),
  );
});

void test("rejects an inconsistent lifecycle state at control load", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-00");
  assert.ok(ticket);
  ticket.state = "reserved";
  ticket.gate = "accepted";
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("phase", ["--phase", "P0"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("state reserved is inconsistent with gate accepted"),
  );
});

void test("rejects unknown prerequisite and handoff references", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-00");
  assert.ok(ticket);
  ticket.prerequisiteArtifacts = ["P5-99"];
  ticket.handoff = "P5-98";
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("references unknown prerequisite P5-99"),
  );
});

void test("requires active tickets to carry exclusive live leases", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  assert.ok(ticket);
  ticket.leaseUntil = null;
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("leaseUntil"),
  );
});

void test("rejects owner, worktree, and active-scope collisions", () => {
  for (const collision of ["owner", "worktree", "scope"]) {
    const value = fixture({ includeP402: true });
    const ticketsPath = join(value.controlRoot, "tickets.json");
    const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
    const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
    const second = register.tickets.find((candidate) => candidate.ticket === "P4-02");
    assert.ok(first);
    assert.ok(second);
    second.state = "in_progress";
    second.gate = "in_progress";
    if (collision === "owner") second.owner = first.owner;
    if (collision === "worktree") {
      second.owner = "release-worker";
      second.worktree = first.worktree;
    }
    if (collision === "scope") {
      second.owner = "release-worker";
      second.worktree = join(value.root, "release-worktree");
      second.allowedScopes = [...first.allowedScopes];
    }
    writeJson(ticketsPath, register);

    assert.throws(
      () => runAction("entry", ["--ticket", "P0-01"], options(value)),
      (error) =>
        error instanceof TicketRunnerError &&
        error.code === "AUTH" &&
        (error.message.includes("owner") ||
          error.message.includes("worktree") ||
          error.message.includes("scope")),
      collision,
    );
  }
});

void test("requires the exact PLAN ticket roster and canonical titles", () => {
  const missing = fixture();
  const missingPath = join(missing.controlRoot, "tickets.json");
  const missingRegister = JSON.parse(readFileSync(missingPath, "utf8"));
  missingRegister.tickets = missingRegister.tickets.filter((ticket) => ticket.ticket !== "P0-01");
  writeJson(missingPath, missingRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(missing)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("missing P0-01"),
  );

  const replaced = fixture();
  const replacedPath = join(replaced.controlRoot, "tickets.json");
  const replacedRegister = JSON.parse(readFileSync(replacedPath, "utf8"));
  const replacedTicket = replacedRegister.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(replacedTicket);
  replacedTicket.ticket = "P0-09";
  writeJson(replacedPath, replacedRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(replaced)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("unplanned P0-09"),
  );

  const renamed = fixture();
  const renamedPath = join(renamed.controlRoot, "tickets.json");
  const renamedRegister = JSON.parse(readFileSync(renamedPath, "utf8"));
  const renamedTicket = renamedRegister.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(renamedTicket);
  renamedTicket.title = "Replacement";
  writeJson(renamedPath, renamedRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(renamed)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("title does not match"),
  );
});

void test("rejects malformed ticket-like PLAN headings", () => {
  const value = fixture();
  const authorityPath = join(value.controlRoot, "authority.json");
  const authority = JSON.parse(readFileSync(authorityPath, "utf8"));
  const planPath = authority.documents.plan.path;
  const plan = `${readFileSync(planPath, "utf8")}\n#### P6-01 - Outside the registered phases\n`;
  writeFileSync(planPath, plan);
  authority.documents.plan.sha256 = hash(plan);
  writeJson(authorityPath, authority);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "CONTRACT" &&
      error.message.includes("invalid ticket heading P6-01"),
  );
});

void test("rejects ticket-like PLAN headings that omit the canonical title or ID width", () => {
  for (const malformedHeading of [
    "#### P0-01\n",
    "#### P0-1 - Narrow ID\n",
    "#### P0-01 - \n",
    "### P0-01 - Wrong heading level\n",
  ]) {
    const value = fixture();
    const authorityPath = join(value.controlRoot, "authority.json");
    const authority = JSON.parse(readFileSync(authorityPath, "utf8"));
    const planPath = authority.documents.plan.path;
    const plan = `${readFileSync(planPath, "utf8")}\n${malformedHeading}`;
    writeFileSync(planPath, plan);
    authority.documents.plan.sha256 = hash(plan);
    writeJson(authorityPath, authority);

    assert.throws(
      () => runAction("entry", ["--ticket", "P0-00"], options(value)),
      (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
      malformedHeading,
    );
  }
});

void test("fails closed for malformed and unsupported schema keywords", () => {
  const unsupported = fixture();
  const unsupportedPath = join(unsupported.controlRoot, "register-schema.json");
  const unsupportedSchema = JSON.parse(readFileSync(unsupportedPath, "utf8"));
  unsupportedSchema.unevaluatedProperties = false;
  writeJson(unsupportedPath, unsupportedSchema);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(unsupported)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("unsupported keyword"),
  );

  const malformed = fixture();
  const malformedPath = join(malformed.controlRoot, "register-schema.json");
  const malformedSchema = JSON.parse(readFileSync(malformedPath, "utf8"));
  malformedSchema.properties.tickets.minItems = -1;
  writeJson(malformedPath, malformedSchema);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(malformed)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("minItems is invalid"),
  );
});

void test("rejects missing named artifacts", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", {});
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  writeFileSync(join(value.controlRoot, "artifacts", "P0-01", "runner-contract.json"), "runner\n");
  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
});

void test("hashes repository artifacts and registers the P0-02 package test", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const artifact = "spec/sytui/manifest.json";
  const artifactPath = join(value.worktree, artifact);
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, "manifest\n");
  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-02"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "spec passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--prefix", "packages/sytui-spec", "run", "test"],
      executable: "npm",
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
  assert.match(
    runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-02", "result.json"), "utf8"),
  );
  assert.equal(result.artifactDigests[artifact], hash("manifest\n"));
});

void test("registers the P0-03 package and artifact verification command", () => {
  const value = fixture({ includeP003: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestText = "manifest\n";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, manifestText);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(manifestText);
  writeJson(resultPath, result);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "schema artifacts passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--prefix", "packages/sytui-spec", "run", "ticket:p0-03"],
      executable: "npm",
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-04 core admission focused test", () => {
  const value = fixture({ includeP004: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-04"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "core admission passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-05 scenario runner focused test", () => {
  const value = fixture({ includeP005: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-05"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "scenario runner passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-testing",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-06 memory host focused test", () => {
  const value = fixture({ includeP005: true, includeP006: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  const registerPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(registerPath, "utf8"));
  const p005 = register.tickets.find((ticket) => ticket.ticket === "P0-05");
  const p006 = register.tickets.find((ticket) => ticket.ticket === "P0-06");
  assert.ok(p006);
  p006.state = "planned";
  p006.gate = "not-run";
  p005.state = "in_progress";
  p005.gate = "in_progress";
  writeJson(registerPath, register);
  runAction("artifacts", ["--ticket", "P0-05"], options(value));
  p005.state = "accepted";
  p005.gate = "accepted";
  p006.state = "in_progress";
  p006.gate = "in_progress";
  writeJson(registerPath, register);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-06"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "memory host passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-07 localization focused test", () => {
  const value = fixture({ includeP005: true, includeP007: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  const registerPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(registerPath, "utf8"));
  const p005 = register.tickets.find((ticket) => ticket.ticket === "P0-05");
  const p007 = register.tickets.find((ticket) => ticket.ticket === "P0-07");
  assert.ok(p007);
  p007.state = "planned";
  p007.gate = "not-run";
  p005.state = "in_progress";
  p005.gate = "in_progress";
  writeJson(registerPath, register);
  runAction("artifacts", ["--ticket", "P0-05"], options(value));
  p005.state = "accepted";
  p005.gate = "accepted";
  p007.state = "in_progress";
  p007.gate = "in_progress";
  writeJson(registerPath, register);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-07"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "localization passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--test", "scripts/sytui/localization.test.mjs"],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-08 quality focused test", () => {
  const value = fixture({ includeP005: true, includeP008: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-07", {
    "localization-matrix.json": "matrix\n",
    "defect-register.md": "register\n",
    "thirty-defect-report.md": "report\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-08"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "quality passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["scripts/sytui/check-quality.mjs", "--check"],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-01 scene admission focused test", () => {
  const value = fixture({ includeP101: true });
  writePassedArtifacts(value.controlRoot, "P0-08", {
    "attribution-report.json": "attribution\n",
    "package-check-report.md": "package\n",
    "offline-install-report.md": "offline\n",
    "strict-gate-report.json": "strict\n",
    "suppression-audit.md": "suppression\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-01"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "admission passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-02 lifecycle focused test", () => {
  const value = fixture({ includeP102: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-02"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "lifecycle passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/lifecycle.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-03 layout focused test", () => {
  const value = fixture({ includeP103: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-03"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "layout passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/layout.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-04 Unicode focused test", () => {
  const value = fixture({ includeP104: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-04"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "unicode passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/unicode.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-05 CellFrame focused test", () => {
  const value = fixture({ includeP105: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-04", {
    "unicode-profile.json": "profile\n",
    "width-vectors.json": "vectors\n",
    "span-ownership-report.md": "ownership\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-05"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "frame passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/frame.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-06 StyleIR focused test", () => {
  const value = fixture({ includeP106: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-04", {
    "unicode-profile.json": "profile\n",
    "width-vectors.json": "vectors\n",
    "span-ownership-report.md": "ownership\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-05", {
    "cellframe-schema.json": "schema\n",
    "composition-vectors.json": "vectors\n",
    "frame-hash-report.md": "hash\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-06"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "style passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/style.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("hashes a declared P0-05 directory artifact deterministically", () => {
  const value = fixture({ includeP005: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  const optionsValue = options(value);
  runAction("test", ["--ticket", "P0-05"], {
    ...optionsValue,
    spawn: () => ({ status: 0, stderr: "", stdout: "scenario runner passed\n" }),
  });
  const directory = join(value.controlRoot, "artifacts", "P0-05", "golden-diffs");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(value.controlRoot, "artifacts", "P0-05", "scenario-format.json"), "format\n");
  writeFileSync(join(value.controlRoot, "artifacts", "P0-05", "runner-report.md"), "report\n");
  writeFileSync(join(directory, "replay.json"), "replay\n");

  assert.match(
    runAction("artifacts", ["--ticket", "P0-05"], optionsValue),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-05", "result.json"), "utf8"),
  );
  assert.match(result.artifactDigests["golden-diffs/"], /^[0-9a-f]{64}$/u);
});

void test("hashes P0-03 artifacts from its declared repository root", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  const artifact = "closed-schema-report.json";
  const artifactPath = join(value.worktree, "spec", "sytui", artifact);
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, "report\n");

  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.match(
    runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-03", "result.json"), "utf8"),
  );
  assert.equal(result.artifactDigests[artifact], hash("report\n"));
});

void test("rejects a missing P0-03 repository artifact", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects an escaping P0-03 repository artifact root", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "../outside" });
  prepareP002Prerequisite(value);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
  );
});

void test("rejects a P0-03 repository artifact symlink escape", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  const artifact = "closed-schema-report.json";
  const artifactPath = join(value.worktree, "spec", "sytui", artifact);
  const outside = join(value.root, "outside-report.json");
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, artifactPath);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects P0-03 when an accepted P0-02 receipt is stale", () => {
  const value = fixture({ includeP003: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  const previousManifest = "manifest-v0.1\n";
  writeFileSync(manifestPath, previousManifest);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(previousManifest);
  writeJson(resultPath, result);
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.throws(
    () => runAction("test", ["--ticket", "P0-03"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes(`stale for ${manifest}`),
  );
});

void test("validates accepted prerequisite artifacts from immutable Git sources", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const historicalManifest = "manifest-v0.1\n";
  const commit = "b".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(historicalManifest);
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      isCommitAncestor: (ancestor, descendant) => ancestor === commit && descendant === baseCommit,
      readImmutableArtifact: (sourceCommit, sourcePath) => {
        assert.equal(sourceCommit, commit);
        assert.equal(sourcePath, manifest);
        return Buffer.from(historicalManifest);
      },
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
});

void test("rejects an immutable prerequisite source whose bytes changed", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const commit = "c".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: (ancestor, descendant) =>
          ancestor === commit && descendant === baseCommit,
        readImmutableArtifact: () => Buffer.from("tampered\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes(`stale for ${manifest}`),
  );
});

void test("rejects an immutable source from an unrelated commit", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const authorizedCommit = "b".repeat(40);
  const unrelatedCommit = "d".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: authorizedCommit, path: manifest },
  });
  const sourcesPath = join(value.controlRoot, "artifacts", "P0-02", "immutable-sources.json");
  const sources = JSON.parse(readFileSync(sourcesPath, "utf8"));
  sources.artifacts[manifest].commit = unrelatedCommit;
  writeJson(sourcesPath, sources);

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: (ancestor, descendant) =>
          ancestor === authorizedCommit && descendant === baseCommit,
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("unrelated commit"),
  );
});

void test("rejects an immutable source from an unreachable authorized ancestor", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const commit = "b".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: () => false,
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("not an ancestor of implementationCommit"),
  );
});

void test("bounds the authorized immutable ancestry list", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: baseCommit, path: manifest },
  });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(ticket);
  ticket.coordinatorPrerequisiteCommits = Array.from({ length: 17 }, (_, index) =>
    index.toString(16).repeat(40).slice(0, 40),
  );
  writeJson(ticketsPath, register);

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("too many authorized ancestry commits"),
  );
});

void test("verifies ancestry from the canonical repository without Git object overrides", () => {
  const repository = mkdtempSync(join(tmpdir(), "sytui-ticket-ancestry-repo-"));
  roots.push(repository);
  const value = fixture({ includeP003: true, worktree: repository });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "SyTUI fixture");
  writeFileSync(join(repository, "ancestry.txt"), "ancestor\n");
  git("add", "ancestry.txt");
  git("commit", "--quiet", "-m", "ancestor");
  const ancestor = git("rev-parse", "HEAD");
  writeFileSync(join(repository, "ancestry.txt"), "implementation\n");
  git("commit", "--quiet", "-am", "implementation");
  const implementation = git("rev-parse", "HEAD");

  const manifest = "spec/sytui/manifest.json";
  const historicalManifest = "manifest-v0.1\n";
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(historicalManifest);
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: ancestor, path: manifest },
  });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(ticket);
  ticket.implementationCommit = implementation;
  writeJson(ticketsPath, register);
  const directory = join(value.controlRoot, "artifacts", "P0-02");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.implementationCommit = implementation;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);
  const sourcesPath = join(directory, "immutable-sources.json");
  const sources = JSON.parse(readFileSync(sourcesPath, "utf8"));
  sources.receiptSha256 = hash(readFileSync(resultPath));
  writeJson(sourcesPath, sources);

  const overriddenKeys = [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_NAMESPACE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_QUARANTINE_PATH",
    "GIT_REPLACE_REF_BASE",
    "GIT_WORK_TREE",
    "GIT_NO_REPLACE_OBJECTS",
  ];
  const previous = new Map(overriddenKeys.map((key) => [key, process.env[key]]));
  const invalidPath = join(value.root, "missing-git-state");
  try {
    for (const key of overriddenKeys) process.env[key] = invalidPath;
    process.env.GIT_NO_REPLACE_OBJECTS = "0";
    assert.match(
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        readImmutableArtifact: (sourceCommit, sourcePath) => {
          assert.equal(sourceCommit, ancestor);
          assert.equal(sourcePath, manifest);
          return Buffer.from(historicalManifest);
        },
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
      /focused checks passed/,
    );
  } finally {
    for (const [key, previousValue] of previous) {
      if (previousValue === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = previousValue;
    }
  }
});

void test("excludes the receipt from artifact digests after recording", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  assert.equal(Object.hasOwn(result.artifactDigests, "result.json"), false);
  for (const [name, digest] of Object.entries(result.artifactDigests)) {
    assert.equal(digest, hash(readFileSync(join(directory, name), "utf8")));
  }
});

void test("rejects a repository artifact symlink that escapes the registered root", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const artifactPath = join(value.worktree, "spec", "sytui", "manifest.json");
  const outside = join(value.root, "outside.json");
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, artifactPath);
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects a control artifact directory symlink", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const artifacts = join(value.controlRoot, "artifacts");
  const outside = join(value.root, "outside-artifacts");
  mkdirSync(outside, { recursive: true });
  rmSync(artifacts, { force: true, recursive: true });
  symlinkSync(outside, artifacts);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError && (error.code === "GATE" || error.code === "DEP"),
  );
});

void test("rejects a control artifact final symlink on writes and reads", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const outside = join(value.root, "outside-entry.json");
  mkdirSync(directory, { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, join(directory, "entry.json"));

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects a control artifact directory at the final write path", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  mkdirSync(join(directory, "entry.json"), { recursive: true });

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("not a regular file"),
  );
});

void test("rejects a final symlink installed before an artifact rename", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const target = join(directory, "entry.json");
  const outside = join(value.root, "outside-entry.json");
  writeFileSync(outside, "outside\n");
  let parentChecks = 0;

  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        pathProbe: () => {
          parentChecks += 1;
          if (parentChecks === 3) symlinkSync(outside, target);
        },
      }),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.equal(readFileSync(outside, "utf8"), "outside\n");
});

void test("writes through a canonical control-root parent alias", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const parent = dirname(value.controlRoot);
  const parentAlias = join(value.root, "control-parent-alias");
  symlinkSync(parent, parentAlias);

  assert.match(
    runAction("entry", ["--ticket", "P0-01"], {
      ...options(value),
      controlRoot: join(parentAlias, "control"),
    }),
    /accepted/,
  );
  assert.equal(existsSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json")), true);
});

void test("rejects a control artifact parent replacement after validation", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  mkdirSync(directory, { recursive: true });
  const canonicalDirectory = realpathSync(directory);
  const moved = join(value.root, "moved-artifacts");
  const outside = join(value.root, "outside-artifacts");
  mkdirSync(outside, { recursive: true });
  let replaced = false;

  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        pathProbe: ({ path }) => {
          if (replaced || path !== canonicalDirectory) return;
          replaced = true;
          renameSync(directory, moved);
          symlinkSync(outside, directory);
        },
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("path identity changed during the operation"),
  );
  assert.equal(replaced, true);
  assert.equal(existsSync(join(outside, "entry.json")), false);
});

void test("canonicalizes worktree aliases before active exclusivity", () => {
  const value = fixture({ includeP402: true });
  const alias = join(value.root, "repo-alias");
  symlinkSync(value.worktree, alias);
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P4-02");
  assert.ok(first);
  assert.ok(second);
  first.worktree = alias;
  second.state = "in_progress";
  second.gate = "in_progress";
  second.owner = "release-worker";
  second.allowedScopes = ["release"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("active worktree"),
  );
});

void test("binds receipt worktrees to the canonical directory", () => {
  const value = fixture();
  const alias = join(value.root, "repo-alias");
  symlinkSync(value.worktree, alias);
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  assert.ok(ticket);
  ticket.worktree = alias;
  writeJson(ticketsPath, register);

  runAction("entry", ["--ticket", "P0-01"], {
    ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
    command: command({
      ...value,
      changed: ["scripts/sytui/ticket-runner.mjs"],
    }),
  });
  const entry = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json"), "utf8"),
  );
  assert.equal(entry.worktree, realpathSync(value.worktree));
});

void test("rejects related active prerequisite records even with disjoint assignments", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const otherWorktree = join(value.root, "other-worktree");
  mkdirSync(otherWorktree, { recursive: true });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(first);
  assert.ok(second);
  first.state = "in_progress";
  first.gate = "in_progress";
  second.owner = "spec-worker";
  second.worktree = otherWorktree;
  second.allowedScopes = ["spec"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("related by prerequisite or handoff"),
  );
});

void test("does not exempt resource collisions for related active tickets", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const otherWorktree = join(value.root, "other-worktree");
  mkdirSync(otherWorktree, { recursive: true });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(first);
  assert.ok(second);
  first.state = "in_progress";
  first.gate = "in_progress";
  second.owner = first.owner;
  second.worktree = otherWorktree;
  second.allowedScopes = ["spec"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("active lease owner"),
  );
});

void test("rejects a packet artifact path that escapes its root", () => {
  const value = fixture({ includeP002: true, p002Artifact: "../escape.json" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
  );
});

void test("validates phase and ticket arguments", () => {
  const value = fixture();
  assert.throws(
    () => runAction("entry", ["--ticket", "bad"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.throws(
    () => runAction("phase", ["--phase", "P9"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});
