#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FAST_GATE_CONDITIONAL_EVIDENCE,
  FAST_GATE_STAGE_TIMEOUTS_MS,
  FAST_GATE_STAGES,
  runFastGate,
  runStage,
} from "./fast-gate.mjs";

const silentLogger = Object.freeze({
  info() {},
  error() {},
});

void test("default gate keeps the full aggregate bounded", () => {
  assert.ok(FAST_GATE_STAGES.includes("sytui:example:runtime:check"));
  assert.ok(FAST_GATE_STAGES.includes("sytui:script:test:fast"));
  assert.ok(FAST_GATE_STAGES.includes("sytui:package:metadata"));
  assert.equal(FAST_GATE_STAGES.includes("sytui:script:test:rest"), false);
  assert.equal(FAST_GATE_STAGES.includes("sytui:example:check"), false);
  for (const stage of [
    "sytui:example:agent-console:build",
    "sytui:example:agent-console:test",
    "sytui:example:agent-console:pack-install",
    "sytui:example:agent-console:pty",
    "sytui:example:pty-smoke",
  ]) {
    assert.ok(FAST_GATE_STAGES.includes(stage), `${stage} is required by the fast gate`);
    assert.ok(FAST_GATE_STAGE_TIMEOUTS_MS[stage] < 30_000, `${stage} must stay under 30 seconds`);
  }
  assert.match(FAST_GATE_CONDITIONAL_EVIDENCE["sytui:example:pty-smoke"], /explicit skip/u);
  for (const timeoutMs of Object.values(FAST_GATE_STAGE_TIMEOUTS_MS)) {
    assert.ok(timeoutMs > 0 && timeoutMs <= 600_000);
  }
});

const waitCode = "setTimeout(() => {}, 60000)";

void test("terminates a timed-out stage process group", async () => {
  const childScript = [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, ['-e', ${JSON.stringify(waitCode)}], { stdio: 'ignore' });`,
    waitCode,
  ].join(" ");
  const result = await runStage("sytui:timeout", {
    command: process.execPath,
    args: ["-e", childScript],
    timeoutMs: 20,
    killGraceMs: 20,
    logger: silentLogger,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "stage-timeout");
  assert.equal(result.failedStage, "sytui:timeout");
  assert.match(result.message, /sytui:timeout/u);
  if (process.platform !== "win32" && result.pid !== undefined) {
    assert.throws(() => process.kill(-result.pid, 0));
  }
});

void test("terminates the active stage when the total deadline expires", async () => {
  const result = await runFastGate({
    stages: ["sytui:first", "sytui:second"],
    stageTimeoutsMs: { "sytui:first": 1000, "sytui:second": 1000 },
    totalTimeoutMs: 20,
    command: process.execPath,
    argsForStage: () => ["-e", waitCode],
    killGraceMs: 20,
    logger: silentLogger,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "total-timeout");
  assert.equal(result.failedStage, "sytui:first");
  assert.match(result.message, /sytui:first/u);
});

void test("reports a non-zero stage exit with its stage name", async () => {
  const result = await runStage("sytui:failing", {
    command: process.execPath,
    args: ["-e", "process.exit(7)"],
    timeoutMs: 1000,
    logger: silentLogger,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "stage-failed");
  assert.equal(result.failedStage, "sytui:failing");
  assert.match(result.message, /sytui:failing/u);
});

void test("labels conditional PTY evidence before its required stage", async () => {
  const messages = [];
  const result = await runFastGate({
    stages: ["sytui:example:pty-smoke"],
    stageTimeoutMs: 1000,
    totalTimeoutMs: 2000,
    command: process.execPath,
    argsForStage: () => ["-e", ""],
    logger: {
      info: (message) => messages.push(message),
      error() {},
    },
  });

  assert.equal(result.ok, true);
  assert.ok(messages.some((message) => /physical PTY evidence is conditional/u.test(message)));
});
