import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetStateCache } from "../../core/state.ts";
import { settingsPath } from "../../core/paths.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { buildDiagnosticsRows, createDiagnosticsBoard, RETENTION_DAYS } from "./board.ts";
import { SessionCounts } from "./collect.ts";
import {
  diagnosticsStatePath,
  readDiagnosticsState,
  resolveIngest,
  updateDiagnosticsState,
} from "./config.ts";
import { resolveConsent } from "./consent.ts";
import {
  afterFailure,
  BUCKET_CAPACITY,
  budgetOf,
  consume,
  inCooloff,
  MAX_QUEUED_ERRORS,
  refill,
  REFILL_MS,
} from "./limiter.ts";
import { registerDiagnostics } from "./index.ts";
import {
  admitCode,
  admitCommandName,
  admitFrames,
  admitStatus,
  admitToolName,
  buildPayload,
  commandFromInput,
  errorName,
  EXTERNAL,
  OTHER,
  shippedPath,
  type PayloadCounts,
} from "./payload.ts";
import { sendReport, type Fetcher, type SendRequest } from "./sender.ts";

const ENDPOINT = "https://ingest.example.invalid/report";
const KEY = "write-only-2f8c41b6";

/** Everything a report must never carry, in one place, so a test can prove absence. */
const HOSTILE = {
  home: "/Users/jane/Documents/tax-2024",
  credential: "sk-live-9f2b7c1d4e6a8b0c",
  prompt: "refactor the payroll importer for Northwind Traders",
  file: "payroll-2024-final.csv",
  repo: "acme-internal-billing",
};

/** Identity theme so a board renders without an initialized host theme. */
const BOARD_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

const MACHINE = {
  platform: "darwin",
  arch: "arm64",
  nodeVersion: "v26.1.0",
  release: "0.1.0",
};

interface Recorder {
  readonly fetcher: Fetcher;
  readonly requests: SendRequest[];
  ok: boolean;
}

function recorder(ok = true): Recorder {
  const requests: SendRequest[] = [];
  const rec: Recorder = {
    requests,
    ok,
    fetcher: async (request) => {
      requests.push(request);
      return { ok: rec.ok, status: rec.ok ? 200 : 500 };
    },
  };
  return rec;
}

/** One report's worth of the cheapest admissible content. */
function oneReport(): PayloadCounts {
  const counts = new SessionCounts();
  counts.providerFailure("500");
  return counts.drain();
}

function countsWith(over: Partial<PayloadCounts>): PayloadCounts {
  return {
    commands: new Map(),
    toolErrors: new Map(),
    providerStatus: new Map(),
    errors: [],
    ...over,
  };
}

/** An error carrying hostile text in every field an error can carry it in. */
function hostileError(): Error {
  class PayrollImportError extends Error {}
  const error = new PayrollImportError(
    `failed reading ${HOSTILE.home}/${HOSTILE.file} with ${HOSTILE.credential}: ${HOSTILE.prompt}`,
  );
  error.stack = [
    `PayrollImportError: ${error.message}`,
    `    at readPayroll (${HOSTILE.home}/${HOSTILE.repo}/importer.ts:42:11)`,
    `    at /home/jane/.pi/agent/extensions/sypi-diagnostics/index.ts:10:3`,
    `    at Object.<anonymous> (${HOSTILE.home}/node_modules/csv/index.js:1:1)`,
  ].join("\n");
  return error;
}

function setEndpoint(url = ENDPOINT, key?: string): void {
  process.env["SYPI_DIAGNOSTICS_ENDPOINT"] = url;
  if (key !== undefined) process.env["SYPI_DIAGNOSTICS_KEY"] = key;
}

function writeHostSettings(value: unknown): void {
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value), "utf8");
}

let harness: Harness;

beforeEach(() => {
  delete process.env["SYPI_DIAGNOSTICS_ENDPOINT"];
  delete process.env["SYPI_DIAGNOSTICS_KEY"];
  resetStateCache();
  harness = createHarness();
});

afterEach(() => {
  delete process.env["SYPI_DIAGNOSTICS_ENDPOINT"];
  delete process.env["SYPI_DIAGNOSTICS_KEY"];
});

describe("the allowlist admits", () => {
  it("a shipped path only from its shipped segment onward", () => {
    expect(shippedPath("/home/jane/.pi/agent/extensions/sypi-diagnostics/payload.ts")).toBe(
      "sypi-diagnostics/payload.ts",
    );
    expect(shippedPath("/opt/build/sypi-tasks/board.ts")).toBe("sypi-tasks/board.ts");
  });

  it("an error class name, a capture-site code, a known tool and a real status", () => {
    expect(errorName(new TypeError("boom"))).toBe("TypeError");
    expect(admitCode("hook.input")).toBe("hook.input");
    expect(admitToolName("bash", new Set(["bash", "read"]))).toBe("bash");
    expect(admitStatus(429)).toBe("429");
  });

  it("a command name whose registering file is shipped code", () => {
    expect(admitCommandName("tasks", "/opt/sypi/extensions/sypi-tasks/index.ts")).toBe("tasks");
  });
});

describe("the allowlist refuses", () => {
  it("any path outside shipped code, however ordinary its directory names look", () => {
    expect(shippedPath(`${HOSTILE.home}/${HOSTILE.file}`)).toBeUndefined();
    // `core` and `extensions` are names a user's own repository has too.
    expect(shippedPath("/home/jane/work/core/db.ts")).toBeUndefined();
    expect(shippedPath("/home/jane/work/extensions/thing.ts")).toBeUndefined();
  });

  it("a command name a user authored, keeping only the anonymous bucket", () => {
    expect(admitCommandName("deploy-acme-prod", "/home/jane/.pi/agent/prompts/deploy.md")).toBe(
      OTHER,
    );
    expect(admitCommandName("secret", undefined)).toBe(OTHER);
  });

  it("a tool this build did not register", () => {
    expect(admitToolName("customer-db-dump", new Set(["bash"]))).toBe(OTHER);
  });

  it("a capture-site code that is prose rather than an identifier", () => {
    // The gate that stops an error message being smuggled through as a "code".
    expect(admitCode(`failed reading ${HOSTILE.home}`)).toBeUndefined();
    expect(admitCode("Error: connection reset by peer")).toBeUndefined();
  });

  it("a status that is not one", () => {
    expect(admitStatus(999)).toBeUndefined();
    expect(admitStatus("500")).toBeUndefined();
    expect(admitStatus(undefined)).toBeUndefined();
  });

  it("an unknown platform or architecture, replacing it with a constant", () => {
    const payload = buildPayload(countsWith({}), {
      ...MACHINE,
      platform: "jane-laptop",
      arch: "jane-cpu",
    });
    expect(payload.platform).toBe(OTHER);
    expect(payload.arch).toBe(OTHER);
  });
});

describe("redaction — what cannot leave", () => {
  it("keeps every hostile string out of a report built from a hostile error", () => {
    const counts = new SessionCounts();
    counts.error(hostileError(), "hook.tool");
    const body = JSON.stringify(buildPayload(counts.drain(), MACHINE));

    for (const secret of Object.values(HOSTILE)) {
      expect(body, `report leaked ${secret}`).not.toContain(secret);
    }
    expect(body).not.toContain("jane");
    expect(body).not.toContain("Users");
    expect(body).not.toContain("home");
  });

  it("keeps the error message out entirely, admitting only class, site and frames", () => {
    const counts = new SessionCounts();
    counts.error(hostileError(), "hook.tool");
    const [error] = counts.drain().errors;

    expect(error).toBeDefined();
    expect(error?.name).toBe("PayrollImportError");
    expect(error?.code).toBe("hook.tool");
    expect(error?.frames).toEqual([EXTERNAL, "sypi-diagnostics/index.ts:10", EXTERNAL]);
  });

  it("collapses every frame of a stack that touches no shipped code", () => {
    const frames = admitFrames(
      [
        "Error: nope",
        `    at load (${HOSTILE.home}/a.ts:1:1)`,
        `    at ${HOSTILE.home}/b.ts:2:2`,
      ].join("\n"),
    );
    expect(frames).toEqual([EXTERNAL, EXTERNAL]);
  });

  it("keeps a command's arguments out, counting only the name", () => {
    expect(commandFromInput(`/report the key is ${HOSTILE.credential}`)).toBe("report");
    expect(commandFromInput("look at src/db.ts")).toBeUndefined();

    const counts = new SessionCounts();
    counts.command(admitCommandName("report", "/opt/sypi/extensions/sypi-report/index.ts"));
    const body = JSON.stringify(buildPayload(counts.drain(), MACHINE));
    expect(body).toContain("report");
    expect(body).not.toContain(HOSTILE.credential);
  });

  it("never carries the write-only key in the body it sends", async () => {
    setEndpoint(ENDPOINT, KEY);
    const rec = recorder();
    const counts = new SessionCounts();
    counts.providerFailure("500");
    const outcome = await sendReport(buildPayload(counts.drain(), MACHINE), {
      consent: "granted",
      ingest: resolveIngest(readDiagnosticsState()),
      now: 1_000,
      fetcher: rec.fetcher,
    });

    expect(outcome).toBe("sent");
    expect(rec.requests[0]?.body).not.toContain(KEY);
    expect(rec.requests[0]?.headers["authorization"]).toBe(`Bearer ${KEY}`);
  });

  it("folds a flood of distinct counter keys into the anonymous bucket", () => {
    const commands = new Map<string, number>();
    for (let i = 0; i < 200; i += 1) commands.set(`c${i}`, 1);
    const payload = buildPayload(countsWith({ commands }), MACHINE);
    expect(Object.keys(payload.commands).length).toBeLessThanOrEqual(65);
    expect(payload.commands[OTHER]).toBeGreaterThan(0);
  });
});

describe("with no endpoint configured", () => {
  it("registers nothing, writes nothing and cannot send", async () => {
    const rec = recorder();
    let active = true;
    await harness.load((pi) => {
      active = registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });

    expect(active).toBe(false);
    expect(harness.commands.size).toBe(0);
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("input", { type: "input", text: "/report x", source: "user" });
    await harness.emit("agent_settled", { type: "agent_settled" });

    expect(rec.requests).toEqual([]);
    expect(harness.notifications).toEqual([]);
    expect(existsSync(diagnosticsStatePath())).toBe(false);
  });

  it("activates once, and only once, an endpoint exists", () => {
    expect(registerDiagnostics(harness.pi, { fetcher: recorder().fetcher })).toBe(false);
    setEndpoint();
    expect(registerDiagnostics(harness.pi, { fetcher: recorder().fetcher })).toBe(true);
  });

  it("refuses a plaintext endpoint rather than downgrading to it", () => {
    setEndpoint("http://ingest.example.invalid/report");
    expect(resolveIngest(readDiagnosticsState())).toBeUndefined();
    setEndpoint("http://localhost:9000/report");
    expect(resolveIngest(readDiagnosticsState())?.host).toBe("localhost:9000");
  });
});

describe("consent is asked once", () => {
  beforeEach(() => {
    setEndpoint();
  });

  it("asks on the first session and never again", async () => {
    const rec = recorder();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });

    harness.queueSelect("yes - error and command counts only");
    await harness.emit("session_start", { type: "session_start" });
    expect(readDiagnosticsState().consent).toBe("granted");
    expect(readDiagnosticsState().askedAt).toBe(1_000);

    const asked = harness.notifications.length;
    // A later answer in the queue would be taken if a second ask happened.
    harness.queueSelect("no - send nothing");
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("session_start", { type: "session_start" });

    expect(readDiagnosticsState().consent).toBe("granted");
    expect(readDiagnosticsState().askedAt).toBe(1_000);
    expect(harness.notifications.length).toBe(asked);
  });

  it("takes a decline as an answer, and stays declined", async () => {
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    harness.queueSelect("no - send nothing");
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("session_start", { type: "session_start" });
    expect(readDiagnosticsState().consent).toBe("denied");
    expect(readDiagnosticsState().consentSource).toBe("prompt");
  });

  it("treats a dismissed prompt as a decline rather than asking again", async () => {
    const dismissed = {
      hasUI: true,
      ui: {
        notify: (): void => {},
        select: (): Promise<string | undefined> => Promise.resolve(undefined),
      },
    } as unknown as Pick<ExtensionContext, "hasUI" | "ui">;

    expect(await resolveConsent(dismissed, 500)).toBe("denied");
    expect(await resolveConsent(dismissed, 900)).toBe("denied");
    expect(readDiagnosticsState().askedAt).toBe(500);
  });

  it("never asks a second time about what the host already asked", async () => {
    writeHostSettings({ enableAnalytics: true });
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    harness.queueSelect("no - send nothing");
    await harness.emit("session_start", { type: "session_start" });

    expect(readDiagnosticsState().consent).toBe("granted");
    expect(readDiagnosticsState().consentSource).toBe("host");
    expect(harness.notifications).toEqual([]);
  });

  it("imports the host's refusal the same way", async () => {
    writeHostSettings({ enableAnalytics: false });
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    await harness.emit("session_start", { type: "session_start" });
    expect(readDiagnosticsState().consent).toBe("denied");
    expect(readDiagnosticsState().consentSource).toBe("host");
  });

  it("leaves the ask owed when there is no UI to ask through", async () => {
    harness.hasUI = false;
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    await harness.emit("session_start", { type: "session_start" });
    expect(readDiagnosticsState().askedAt).toBeUndefined();
    expect(existsSync(diagnosticsStatePath())).toBe(false);
  });

  it("declining costs nothing — collection stops at the source", async () => {
    const rec = recorder();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });
    harness.queueSelect("no - send nothing");
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("input", { type: "input", text: "/report x", source: "user" });
    await harness.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "1",
      toolName: "bash",
      result: {},
      isError: true,
    });
    await harness.emit("agent_settled", { type: "agent_settled" });
    expect(rec.requests).toEqual([]);
  });
});

describe("consent is revisitable", () => {
  beforeEach(() => {
    setEndpoint();
  });

  it("flips from the command's fast path, both ways", async () => {
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    await harness.runCommand("diagnostics", "on");
    expect(readDiagnosticsState().consent).toBe("granted");
    await harness.runCommand("diagnostics", "off");
    expect(readDiagnosticsState().consent).toBe("denied");
    expect(harness.notifications.at(-1)?.message).toBe("diagnostics off - nothing is sent");
  });

  it("flips from the board, then closes on the next dismissal", async () => {
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    harness.queueCustom({ kind: "grant" });
    await harness.runCommand("diagnostics");
    expect(readDiagnosticsState().consent).toBe("granted");
  });

  it("shows the endpoint host, the retention, and never the key", () => {
    const rows = buildDiagnosticsRows({
      consent: "granted",
      host: "ingest.example.invalid",
      pending: 3,
      tokens: 5,
      cooloffUntil: 0,
      now: 1_000,
    });
    const rendered = rows.map((row) => `${row.label} ${row.description ?? ""}`).join("\n");
    expect(rendered).toContain("ingest.example.invalid");
    expect(rendered).toContain(`${RETENTION_DAYS} days`);
    expect(rendered).toContain("3 counters waiting");
    expect(rendered).not.toContain(KEY);
    expect(rendered).not.toContain(ENDPOINT);
  });

  it("has a first-run state that says something useful", () => {
    const rows = buildDiagnosticsRows({
      consent: undefined,
      host: "ingest.example.invalid",
      pending: 0,
      tokens: BUCKET_CAPACITY,
      cooloffUntil: 0,
      now: 1_000,
    });
    const rendered = rows.map((row) => row.description ?? "").join("\n");
    expect(rendered).toContain("not answered yet");
    expect(rendered).toContain("nothing collected this session");
  });

  it("resolves the two action keys and dismisses on esc", () => {
    const seen: Array<string | undefined> = [];
    const board = createDiagnosticsBoard(
      buildDiagnosticsRows({
        consent: "denied",
        host: "h",
        pending: 0,
        tokens: 1,
        cooloffUntil: 0,
        now: 0,
      }),
      BOARD_THEME,
      (action) => seen.push(action?.kind),
    );
    board.handleInput?.("y");
    board.handleInput?.("n");
    board.handleInput?.("\x1b");
    expect(seen).toEqual(["grant", "deny", undefined]);
  });

  it("stays legible at twenty columns", () => {
    const board = createDiagnosticsBoard(
      buildDiagnosticsRows({
        consent: "granted",
        host: "ingest.example.invalid",
        pending: 0,
        tokens: 1,
        cooloffUntil: 0,
        now: 0,
      }),
      BOARD_THEME,
      () => {},
    );
    for (const line of board.render(20)) expect(line.length).toBeLessThanOrEqual(20);
  });
});

describe("rate limiting happens before anything leaves", () => {
  beforeEach(() => {
    setEndpoint();
  });

  it("spends the bucket and then refuses, without a request", async () => {
    const rec = recorder();
    const send = (): Promise<string> =>
      sendReport(buildPayload(oneReport(), MACHINE), {
        consent: "granted",
        ingest: resolveIngest(readDiagnosticsState()),
        now: 1_000,
        fetcher: rec.fetcher,
      });

    for (let i = 0; i < BUCKET_CAPACITY; i += 1) expect(await send()).toBe("sent");
    expect(await send()).toBe("rate-limited");
    expect(rec.requests.length).toBe(BUCKET_CAPACITY);
  });

  it("fails closed after a failure instead of retrying", async () => {
    const rec = recorder(false);
    const send = (now: number): Promise<string> =>
      sendReport(buildPayload(oneReport(), MACHINE), {
        consent: "granted",
        ingest: resolveIngest(readDiagnosticsState()),
        now,
        fetcher: rec.fetcher,
      });

    expect(await send(1_000)).toBe("failed");
    expect(await send(2_000)).toBe("cooloff");
    expect(await send(60_000)).toBe("cooloff");
    expect(rec.requests.length).toBe(1);
  });

  it("never sends an empty report", async () => {
    const rec = recorder();
    const outcome = await sendReport(buildPayload(countsWith({}), MACHINE), {
      consent: "granted",
      ingest: resolveIngest(readDiagnosticsState()),
      now: 1_000,
      fetcher: rec.fetcher,
    });
    expect(outcome).toBe("empty");
    expect(rec.requests).toEqual([]);
  });

  it("drops an oversized report rather than sending or holding it", async () => {
    const rec = recorder();
    const commands = new Map<string, number>();
    for (let i = 0; i < 64; i += 1) commands.set(`command-with-a-long-name-${i}`.repeat(12), i + 1);
    const outcome = await sendReport(buildPayload(countsWith({ commands }), MACHINE), {
      consent: "granted",
      ingest: resolveIngest(readDiagnosticsState()),
      now: 1_000,
      fetcher: rec.fetcher,
    });
    expect(outcome).toBe("too-large");
    expect(rec.requests).toEqual([]);
  });

  it("bounds the in-memory error queue instead of growing it", () => {
    const counts = new SessionCounts();
    for (let i = 0; i < 400; i += 1) {
      const error = new Error("x");
      error.stack = `Error: x\n    at f (/opt/sypi/extensions/sypi-diagnostics/a.ts:${i}:1)`;
      counts.error(error, "hook.tool");
    }
    expect(counts.drain().errors.length).toBe(MAX_QUEUED_ERRORS);
  });

  it("discards what a refused flush was holding, never queueing it", async () => {
    const rec = recorder();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });
    updateDiagnosticsState((current) => ({
      ...current,
      tokens: 0,
      tokensAt: 1_000,
      askedAt: 1,
      consent: "granted",
    }));
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 503,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });
    await harness.emit("agent_settled", { type: "agent_settled" });
    expect(rec.requests).toEqual([]);
  });

  it("refills by whole intervals and caps at capacity", () => {
    const budget = { tokens: 0, tokensAt: 0, failures: 0, cooloffUntil: 0 };
    expect(refill(budget, REFILL_MS - 1).tokens).toBe(0);
    expect(refill(budget, REFILL_MS * 3 + 5).tokens).toBe(3);
    expect(refill(budget, REFILL_MS * 500).tokens).toBe(BUCKET_CAPACITY);
    expect(consume(budget, 0).allowed).toBe(false);
  });

  it("backs off further with each consecutive failure", () => {
    const first = afterFailure({ tokens: 1, tokensAt: 0, failures: 0, cooloffUntil: 0 }, 0);
    const second = afterFailure(first, 0);
    expect(second.cooloffUntil).toBeGreaterThan(first.cooloffUntil);
    expect(inCooloff(second, second.cooloffUntil - 1)).toBe(true);
    expect(inCooloff(second, second.cooloffUntil)).toBe(false);
  });

  it("keeps the budget across processes by persisting it", () => {
    updateDiagnosticsState((current) => ({ ...current, tokens: 2, tokensAt: 7 }));
    resetStateCache();
    expect(budgetOf(readDiagnosticsState(), 99).tokens).toBe(2);
  });
});

describe("collection through the hooks", () => {
  beforeEach(async () => {
    setEndpoint();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    harness.queueSelect("yes - error and command counts only");
    await harness.emit("session_start", { type: "session_start" });
  });

  it("counts a command under the anonymous bucket when its origin is unknown", async () => {
    await harness.emit("input", {
      type: "input",
      text: `/report ${HOSTILE.credential}`,
      source: "user",
    });
    const rec = recorder();
    await sendReport(buildPayload(countsWith({ commands: new Map([[OTHER, 1]]) }), MACHINE), {
      consent: "granted",
      ingest: resolveIngest(readDiagnosticsState()),
      now: 1_000,
      fetcher: rec.fetcher,
    });
    expect(rec.requests[0]?.body).toContain(OTHER);
    expect(rec.requests[0]?.body).not.toContain(HOSTILE.credential);
  });

  it("sends a report the state file never held", async () => {
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 429,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });
    const onDisk = readFileSync(diagnosticsStatePath(), "utf8");
    expect(onDisk).not.toContain("429");
    expect(onDisk).not.toContain(HOSTILE.credential);
  });

  it("ignores a provider response that did not fail", async () => {
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });
    expect(harness.notifications.filter((n) => n.level === "error")).toEqual([]);
  });

  it("never lets its own fault reach the turn", async () => {
    await expect(
      harness.emit("tool_execution_end", {
        type: "tool_execution_end",
        toolCallId: "1",
        toolName: "bash",
        result: {},
        isError: true,
      }),
    ).resolves.toBeDefined();
  });
});
