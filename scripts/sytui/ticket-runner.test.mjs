import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { TicketRunnerError, runAction } from "./ticket-runner.mjs";

const roots = [];
const hash = (text) => createHash("sha256").update(text).digest("hex");
const baseCommit = "a".repeat(40);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function fixture({
  malformed = false,
  stale = false,
  worktree = "/repo",
  branch = "agent/test",
  ticket = "P0-01",
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-ticket-runner-"));
  roots.push(root);
  const controlRoot = join(root, "control");
  const docs = join(root, "docs");
  mkdirSync(controlRoot, { recursive: true });
  mkdirSync(docs, { recursive: true });
  const tech = "tech\n";
  const agents = "agents\n";
  const plan = `#### P0-00 - Bootstrap\n\n- \`source\`: \`scripts/sytui/**\`\n- \`artifacts\`: \`bootstrap.json\`\n\n#### P0-01 - Runner\n\n- \`source\`: root workspace manifests/scripts; \`scripts/sytui/**\`\n- \`artifacts\`: \`runner-contract.json\`\n`;
  writeFileSync(join(docs, "TECH.md"), tech);
  writeFileSync(join(docs, "AGENTS.md"), agents);
  writeFileSync(join(docs, "PLAN.md"), plan);
  const document = (file, content, changed = false) => ({
    path: join(docs, file),
    sha256: changed ? hash(`${content}stale`) : hash(content),
  });
  const authority = {
    documents: {
      plan: document("PLAN.md", plan),
      sytuiAgents: document("AGENTS.md", agents),
      tech: document("TECH.md", tech, stale),
    },
  };
  writeJson(join(controlRoot, "authority.json"), authority);
  writeJson(join(controlRoot, "baseline.json"), { schemaVersion: 1 });
  writeJson(join(controlRoot, "register-schema.json"), { schemaVersion: 1 });
  const common = {
    allowedScopes: ["B"],
    authority: {
      agentsSha256: authority.documents.sytuiAgents.sha256,
      planSha256: authority.documents.plan.sha256,
      techSha256: authority.documents.tech.sha256,
    },
    backup: null,
    baseCommit,
    gate: "accepted",
    handoff: null,
    leaseUntil: "2030-01-01T00:00:00Z",
    owner: "worker",
    phase: "P0",
    primary: null,
    prerequisiteArtifacts: [],
    reviewer: null,
    state: "accepted",
    title: "Bootstrap",
    worktree,
  };
  const p000 = { ...common, ticket: "P0-00" };
  const p001 = {
    ...common,
    authority: { ...common.authority, branch },
    gate: "in_progress",
    handoff: "P0-02",
    prerequisiteArtifacts: ["P0-00"],
    state: "in_progress",
    ticket,
    title: "Runner",
  };
  const register = {
    authority: "authority.json",
    baseline: "baseline.json",
    registerSchema: "register-schema.json",
    schemaVersion: 1,
    tickets: malformed ? {} : [p000, p001],
  };
  writeJson(join(controlRoot, "tickets.json"), register);
  return { branch, controlRoot, root, worktree };
}

function command({ branch, changed = [], worktree }) {
  return (executable, args, cwd) => {
    assert.equal(executable, "git");
    assert.equal(cwd, worktree);
    if (args.join(" ") === "branch --show-current") return branch;
    if (args.join(" ") === `merge-base HEAD ${baseCommit}`) return baseCommit;
    if (args.join(" ") === `diff --name-only ${baseCommit}`) return changed.join("\n");
    if (args.join(" ") === `diff --binary ${baseCommit}`) return "";
    throw new Error(`unexpected git command: ${args.join(" ")}`);
  };
}

function writePassedArtifacts(controlRoot, ticket, artifacts) {
  const directory = join(controlRoot, "artifacts", ticket);
  mkdirSync(directory, { recursive: true });
  const files = {
    "commands.txt": "command\n",
    "diff.txt": "no diff\n",
    "entry.json": "{}\n",
    "handoff.md": "handoff\n",
    ...artifacts,
  };
  for (const [name, value] of Object.entries(files)) writeFileSync(join(directory, name), value);
  const artifactDigests = Object.fromEntries(
    Object.entries(files).map(([name, value]) => [name, hash(value)]),
  );
  writeJson(join(directory, "result.json"), { artifactDigests, status: "passed", ticket });
}

function options(fixtureValue, changed = []) {
  return {
    command: command({ ...fixtureValue, changed }),
    controlRoot: fixtureValue.controlRoot,
    now: "2029-01-01T00:00:00Z",
    repoRoot: fixtureValue.worktree,
  };
}

test("accepts a valid entry with accepted prerequisite evidence", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.match(
    runAction("entry", ["--ticket", "P0-01"], options(value, ["scripts/sytui/ticket-runner.mjs"])),
    /accepted/,
  );
});

test("rejects stale authority", () => {
  const value = fixture({ stale: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

test("rejects a wrong branch or worktree", () => {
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

test("rejects missing tickets and malformed control data", () => {
  const missing = fixture({ ticket: "P0-02" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(missing)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  const malformed = fixture({ malformed: true });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(malformed)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

test("rejects missing named artifacts", () => {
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

test("validates phase and ticket arguments", () => {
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
