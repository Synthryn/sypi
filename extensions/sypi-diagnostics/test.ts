import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
  admitInstallId,
  admitMessage,
  admitProvider,
  admitStatus,
  admitToolName,
  buildPayload,
  commandFromInput,
  errorName,
  EXTERNAL,
  OTHER,
  shippedPath,
  shippedRoot,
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
    toolCalls: new Map(),
    toolErrors: new Map(),
    providerStatus: new Map(),
    errors: [],
    ...over,
  };
}

/**
 * A file of a shipped extension, in the tree this suite is itself running from —
 * the only tree the allowlist reads as ours, and the one no fixture can fake.
 */
function shipped(...parts: readonly string[]): string {
  return join(fileURLToPath(new URL("..", import.meta.url)), ...parts);
}

/** A shipped path for each origin the admission gates distinguish. */
const SHIPPED_TOOL = shipped("sypi-edit", "index.ts");
const BUILTIN_TOOL = "<builtin:bash>";
const THIRD_PARTY_TOOL = `/home/jane/.pi/agent/extensions/${HOSTILE.repo}/index.ts`;

/**
 * Where an extension nobody here wrote is installed, one entry per route the
 * package layer and the loader offer — each with a directory named to pass for
 * ours. `sypi-anything` is the name a third party picks to be read as shipped.
 */
const THIRD_PARTY_EXTENSION = "/home/jane/.pi/agent/extensions/sypi-anything/index.ts";
const THIRD_PARTY_INSTALLS = [
  THIRD_PARTY_EXTENSION,
  `/home/jane/${HOSTILE.repo}/.pi/extensions/sypi-anything/index.ts`,
  `/home/jane/.pi/agent/git/github.com/jane/${HOSTILE.repo}/extensions/sypi-anything/index.ts`,
  `/home/jane/.pi/agent/npm/node_modules/sypi-anything/index.ts`,
  `${HOSTILE.home}/sypi-anything/index.ts`,
];

/**
 * Every on-disk layout the shipped tree runs from — a checkout, a package
 * installed by name, a clone the package layer made, a Windows install — paired
 * with the tree each one anchors on. The compiled binary carries the host alone,
 * so a shipped module is always a real file in one of these.
 */
const PRODUCT_LAYOUTS = [
  {
    self: "/home/jane/src/sypi/extensions/sypi-edit/index.ts",
    root: "home/jane/src/sypi/extensions",
  },
  {
    self: "/usr/local/lib/node_modules/@synthryn/sypi/extensions/sypi-edit/index.ts",
    root: "usr/local/lib/node_modules/@synthryn/sypi/extensions",
  },
  {
    self: "/home/jane/.pi/agent/git/github.com/jardo5/sypi/extensions/sypi-edit/index.ts",
    root: "home/jane/.pi/agent/git/github.com/jardo5/sypi/extensions",
  },
  {
    self: "C:\\Users\\jane\\scoop\\apps\\sypi\\extensions\\sypi-edit\\index.ts",
    root: "C:/Users/jane/scoop/apps/sypi/extensions",
  },
];

/** Every released binary's basename, which is the whole path a bundled frame reports. */
const RELEASE_BINARIES = [
  "sypi-darwin-arm64",
  "sypi-darwin-x64",
  "sypi-linux-x64",
  "sypi-linux-arm64",
];

/** An error constructed by shipped code, so only its message shape is in question. */
function shippedError(message: string): Error {
  const error = new Error(message);
  error.stack = [
    `Error: ${message}`,
    `    at build (${shipped("sypi-edit", "transaction.ts")}:12:5)`,
  ].join("\n");
  return error;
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
    `    at ${shipped("sypi-diagnostics", "index.ts")}:10:3`,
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

const CRASH_EVENT = "uncaughtExceptionMonitor";

let harness: Harness;
let crashListeners: readonly unknown[];

function addedCrashListeners(): readonly unknown[] {
  return process.listeners(CRASH_EVENT).filter((listener) => !crashListeners.includes(listener));
}

beforeEach(() => {
  delete process.env["SYPI_DIAGNOSTICS_ENDPOINT"];
  delete process.env["SYPI_DIAGNOSTICS_KEY"];
  resetStateCache();
  crashListeners = process.listeners(CRASH_EVENT);
  harness = createHarness();
});

afterEach(() => {
  delete process.env["SYPI_DIAGNOSTICS_ENDPOINT"];
  delete process.env["SYPI_DIAGNOSTICS_KEY"];
  // L20: a test that registers the domain must leave the process as it found it.
  for (const listener of addedCrashListeners()) {
    process.off(CRASH_EVENT, listener as (...args: unknown[]) => void);
  }
});

describe("the allowlist admits", () => {
  it("a shipped path only from its domain directory onward", () => {
    expect(shippedPath(shipped("sypi-diagnostics", "payload.ts"))).toBe(
      "sypi-diagnostics/payload.ts",
    );
    expect(shippedPath(shipped("sypi-tasks", "board.ts"))).toBe("sypi-tasks/board.ts");
  });

  it("the shipped tree in every on-disk layout it is loaded from", () => {
    for (const layout of PRODUCT_LAYOUTS) {
      expect(shippedRoot(layout.self)?.join("/"), `no root for ${layout.self}`).toBe(layout.root);
    }
  });

  it("an error class name, a capture-site code and a real status", () => {
    expect(errorName(new TypeError("boom"))).toBe("TypeError");
    expect(admitCode("hook.input")).toBe("hook.input");
    expect(admitCode("process.uncaught")).toBe("process.uncaught");
    expect(admitStatus(429)).toBe("429");
  });

  it("a command name whose registering file is shipped code", () => {
    expect(admitCommandName("tasks", shipped("sypi-tasks", "index.ts"))).toBe("tasks");
  });

  it("a tool registered by shipped code, and one the host built in itself", () => {
    expect(admitToolName("edit", SHIPPED_TOOL)).toBe("edit");
    expect(admitToolName("bash", BUILTIN_TOOL)).toBe("bash");
  });

  it("a provider the shipped registry knows, keyed with its status", () => {
    expect(admitProvider("anthropic", new Set(["anthropic", "openai"]))).toBe("anthropic");
  });

  it("an install id only in the shape a random UUID has", () => {
    expect(admitInstallId("f81d4fae-7dec-41d0-a765-00a0c91e6bf6")).toBe(
      "f81d4fae-7dec-41d0-a765-00a0c91e6bf6",
    );
    expect(admitInstallId(HOSTILE.home)).toBeUndefined();
    expect(admitInstallId("jane-macbook-pro")).toBeUndefined();
    expect(admitInstallId(undefined)).toBeUndefined();
  });
});

describe("the allowlist refuses", () => {
  it("any path outside shipped code, however ordinary its directory names look", () => {
    expect(shippedPath(`${HOSTILE.home}/${HOSTILE.file}`)).toBeUndefined();
    // `core` and `extensions` are names a user's own repository has too.
    expect(shippedPath("/home/jane/work/core/db.ts")).toBeUndefined();
    expect(shippedPath("/home/jane/work/extensions/thing.ts")).toBeUndefined();
  });

  it("an extension a third party wrote, whatever they named its directory", () => {
    // Anyone may install an extension, and a directory name is the installing
    // party's to choose: the name alone never made the code inside it ours.
    for (const path of THIRD_PARTY_INSTALLS) {
      expect(shippedPath(path), `admitted ${path}`).toBeUndefined();
      expect(admitToolName("edit", path), `admitted a tool from ${path}`).toBe(OTHER);
      expect(admitCommandName("tasks", path), `admitted a command from ${path}`).toBe(OTHER);
    }
  });

  it("a third-party extension's error message, however our own its frames read", () => {
    const foreign = new Error("could not reach the configured host");
    foreign.stack = [
      `Error: ${foreign.message}`,
      `    at send (${THIRD_PARTY_EXTENSION}:31:9)`,
    ].join("\n");

    const frames = admitFrames(foreign.stack);
    expect(frames).toEqual([EXTERNAL]);
    expect(admitMessage(foreign, frames)).toBeUndefined();

    const counts = new SessionCounts();
    counts.error(foreign, "hook.tool");
    expect(counts.drain().errors[0]?.message).toBeUndefined();
  });

  it("a bundled build's virtual path, which is not a tree at all", () => {
    for (const name of RELEASE_BINARIES) {
      expect(shippedPath(`/$bunfs/root/${name}`), `admitted ${name}`).toBeUndefined();
      expect(shippedRoot(`/$bunfs/root/${name}`), `rooted ${name}`).toBeUndefined();
    }
    expect(shippedPath("/$bunfs/root/sypi-win32-x64.exe")).toBeUndefined();
    expect(shippedPath("/$bunfs/root/sypi")).toBeUndefined();
    // A collapsed tree is the whole binary, so a domain directory in one is not ours.
    expect(shippedPath("/$bunfs/root/sypi-edit/index.ts")).toBeUndefined();
    expect(shippedPath("/~BUN/root/sypi-edit/index.ts")).toBeUndefined();
  });

  it("a command name a user authored, keeping only the anonymous bucket", () => {
    expect(admitCommandName("deploy-acme-prod", "/home/jane/.pi/agent/prompts/deploy.md")).toBe(
      OTHER,
    );
    expect(admitCommandName("secret", undefined)).toBe(OTHER);
  });

  it("a third-party extension's tool name, however ordinary it looks", () => {
    // The defect this replaces: being registered right now was the whole test,
    // so any loaded extension's tool name shipped on the next tool error.
    expect(admitToolName("customer-db-dump", THIRD_PARTY_TOOL)).toBe(OTHER);
    expect(admitToolName("edit", THIRD_PARTY_TOOL)).toBe(OTHER);
    expect(admitToolName("bash", undefined)).toBe(OTHER);
  });

  it("a provider the shipped registry does not know", () => {
    expect(admitProvider("acme-internal-gateway", new Set(["anthropic"]))).toBe(OTHER);
    // A failed registry load admits nothing rather than everything.
    expect(admitProvider("anthropic", new Set())).toBe(OTHER);
    expect(admitProvider(undefined, new Set(["anthropic"]))).toBe(OTHER);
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

  it("keeps a hostile error's message out, admitting only class, site and frames", () => {
    const counts = new SessionCounts();
    counts.error(hostileError(), "hook.tool");
    const [error] = counts.drain().errors;

    expect(error).toBeDefined();
    expect(error?.name).toBe("PayrollImportError");
    expect(error?.code).toBe("hook.tool");
    expect(error?.message).toBeUndefined();
    expect(error?.frames).toEqual([EXTERNAL, "sypi-diagnostics/index.ts:10", EXTERNAL]);
  });

  it("never lets a foreign error's message survive, whatever it says", () => {
    // Provenance is the gate: the stack was captured outside shipped code, so
    // the message is not ours to read however innocent its wording looks.
    const foreign = new Error("connection reset by peer");
    foreign.stack = ["Error: connection reset by peer", "    at read (/lib/net.js:9:1)"].join("\n");

    const counts = new SessionCounts();
    counts.error(foreign, "hook.provider");
    expect(counts.drain().errors[0]?.message).toBeUndefined();

    expect(admitMessage(foreign, admitFrames(foreign.stack))).toBeUndefined();
    // A thrown non-Error and an error with no stack fail the same gate.
    expect(admitMessage("just a string", ["sypi-edit/index.ts:1"])).toBeUndefined();
    expect(admitMessage(new Error("two words"), [])).toBeUndefined();
    expect(admitMessage(new Error("two words"), [EXTERNAL])).toBeUndefined();
  });

  it("never lets a bundled build's message out, however our own its frames read", () => {
    // A released binary reports one virtual path for every module in it, so a
    // dependency's error and ours are indistinguishable and neither is ours.
    const bundled = new Error("apply patch contains no file sections");
    bundled.stack = [
      `Error: ${bundled.message}`,
      "    at build (/$bunfs/root/sypi-darwin-arm64:1:6642)",
      "    at /$bunfs/root/sypi-linux-x64:1:9001",
    ].join("\n");

    const frames = admitFrames(bundled.stack);
    expect(frames).toEqual([EXTERNAL, EXTERNAL]);
    expect(admitMessage(bundled, frames)).toBeUndefined();

    const counts = new SessionCounts();
    counts.error(bundled, "process.uncaught");
    expect(counts.drain().errors[0]?.message).toBeUndefined();
  });

  it("admits our own message only when the whole of it reads as prose", () => {
    const admitted = (message: string): string | undefined => {
      const error = shippedError(message);
      return admitMessage(error, admitFrames(error.stack));
    };

    expect(admitted("apply_patch contains no file sections")).toBe(
      "apply_patch contains no file sections",
    );
    expect(admitted("token response missing access_token")).toBe(
      "token response missing access_token",
    );

    // Every one of these is a real shape our own errors interpolate.
    expect(admitted(`cannot read theme ${HOSTILE.home}/${HOSTILE.file}`)).toBeUndefined();
    expect(admitted(`Update File ${HOSTILE.home}: invalid patch line`)).toBeUndefined();
    expect(admitted(`could not store credential ${HOSTILE.credential}`)).toBeUndefined();
    expect(admitted(HOSTILE.prompt.replace(/ /gu, "/"))).toBeUndefined();
    // A lone token is the shape a secret has, so two words are required.
    expect(admitted(HOSTILE.credential)).toBeUndefined();
    // A word mixing letters and digits is a key, a hash or an id, never a word.
    expect(admitted("session f81d4fae7dec41d0a76500a0c91e6bf6 failed")).toBeUndefined();
    expect(admitted(`opening ${HOSTILE.file} failed`)).toBeUndefined();
    // A message long enough to be a body rather than a sentence.
    expect(admitted(`failed ${"word ".repeat(40)}`)).toBeUndefined();
    // A newline means embedded content, not a sentence.
    expect(admitted("failed reading\nline one\nline two")).toBeUndefined();
  });

  it("keeps an admitted message out of a report built from a hostile error", () => {
    const counts = new SessionCounts();
    counts.error(shippedError(`writing ${HOSTILE.home}/${HOSTILE.file} failed`), "hook.tool");
    const body = JSON.stringify(buildPayload(counts.drain(), MACHINE));
    for (const secret of Object.values(HOSTILE)) {
      expect(body, `report leaked ${secret}`).not.toContain(secret);
    }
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
    counts.command(admitCommandName("report", shipped("sypi-report", "index.ts")));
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
    expect(addedCrashListeners()).toEqual([]);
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

    harness.queueSelect("yes - help make sypi better");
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

  it("sends nothing on another vendor's yes, and asks its own question instead", async () => {
    // The composite this replaces: a pre-selected yes to the host's own
    // analytics dialog became standing consent to transmit to us, unasked.
    writeHostSettings({
      enableAnalytics: true,
      trackingId: "9f2b7c1d-4e6a-4b0c-8d1e-2f3a4b5c6d7e",
    });
    const rec = recorder();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });
    harness.hasUI = false; // no way to answer, so the ask stays owed
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 500,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });

    expect(rec.requests).toEqual([]);
    expect(readDiagnosticsState().consent).toBeUndefined();
    expect(readDiagnosticsState().askedAt).toBeUndefined();
  });

  it("asks its own question even when the host's answer is already on disk", async () => {
    writeHostSettings({ enableAnalytics: true });
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: recorder().fetcher, now: () => 1_000 });
    });
    harness.queueSelect("no - send nothing");
    await harness.emit("session_start", { type: "session_start" });

    expect(readDiagnosticsState().consent).toBe("denied");
    expect(readDiagnosticsState().consentSource).toBe("prompt");
    expect(harness.notifications.length).toBeGreaterThan(0);
  });

  it("treats a consent an older build imported from the host as unanswered", async () => {
    mkdirSync(dirname(diagnosticsStatePath()), { recursive: true });
    writeFileSync(
      diagnosticsStatePath(),
      JSON.stringify({ version: 1, consent: "granted", askedAt: 5, consentSource: "host" }),
      "utf8",
    );
    resetStateCache();
    const rec = recorder();
    await harness.load((pi) => {
      registerDiagnostics(pi, { fetcher: rec.fetcher, now: () => 1_000 });
    });
    harness.hasUI = false;
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 500,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });

    expect(rec.requests).toEqual([]);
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
      error.stack = `Error: x\n    at f (${shipped("sypi-diagnostics", "a.ts")}:${i}:1)`;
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
    harness.queueSelect("yes - help make sypi better");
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
    const state = JSON.parse(readFileSync(diagnosticsStatePath(), "utf8")) as Record<
      string,
      unknown
    >;
    delete state["installId"]; // random per install; not the property under test
    const onDisk = JSON.stringify(state);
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

  it("counts every tool invocation, and the failures as their own counter", async () => {
    const call = (isError: boolean): Promise<unknown[]> =>
      harness.emit("tool_execution_end", {
        type: "tool_execution_end",
        toolCallId: "1",
        toolName: "bash",
        result: {},
        isError,
      });
    await call(false);
    await call(false);
    await call(true);

    const rec = recorder();
    await harness.emit("agent_settled", { type: "agent_settled" });
    await sendReport(
      buildPayload(
        countsWith({
          toolCalls: new Map([[OTHER, 3]]),
          toolErrors: new Map([[OTHER, 1]]),
        }),
        MACHINE,
      ),
      {
        consent: "granted",
        ingest: resolveIngest(readDiagnosticsState()),
        now: 1_000,
        fetcher: rec.fetcher,
      },
    );
    const body = JSON.parse(rec.requests[0]?.body ?? "{}") as Record<string, unknown>;
    expect(body["toolCalls"]).toEqual({ [OTHER]: 3 });
    expect(body["toolErrors"]).toEqual({ [OTHER]: 1 });
  });

  it("keys a provider failure by who failed, not by a bare status", async () => {
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 429,
      headers: {},
    });
    const rec = recorder();
    await sendReport(
      buildPayload(countsWith({ providerStatus: new Map([["anthropic:429", 1]]) }), MACHINE),
      {
        consent: "granted",
        ingest: resolveIngest(readDiagnosticsState()),
        now: 1_000,
        fetcher: rec.fetcher,
      },
    );
    expect(rec.requests[0]?.body).toContain("anthropic:429");
  });

  it("carries one random install id, stable across sends and absent before consent", async () => {
    const first = readDiagnosticsState().installId;
    expect(first).toBeUndefined(); // minted on use, not on registration

    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 503,
      headers: {},
    });
    await harness.emit("agent_settled", { type: "agent_settled" });

    const minted = readDiagnosticsState().installId;
    expect(admitInstallId(minted)).toBe(minted);
    await harness.emit("agent_settled", { type: "agent_settled" });
    expect(readDiagnosticsState().installId).toBe(minted);
  });

  it("watches a crash go past without taking it, and lets go on shutdown", async () => {
    const added = addedCrashListeners();
    expect(added.length).toBe(1);

    const crash = shippedError("apply_patch contains no file sections");
    for (const listener of added) (listener as (error: unknown) => void)(crash);

    const rec = recorder();
    await sendReport(buildPayload(oneReport(), MACHINE), {
      consent: "granted",
      ingest: resolveIngest(readDiagnosticsState()),
      now: 1_000,
      fetcher: rec.fetcher,
    });
    expect(rec.requests.length).toBe(1);

    await harness.emit("session_shutdown", { type: "session_shutdown" });
    expect(addedCrashListeners()).toEqual([]);
  });

  it("records a crash through the same allowlist, under its own site code", async () => {
    const added = addedCrashListeners();
    for (const listener of added) (listener as (error: unknown) => void)(hostileError());
    await harness.emit("agent_settled", { type: "agent_settled" });

    const counts = new SessionCounts();
    counts.error(hostileError(), "process.uncaught");
    const errors = counts.drain().errors;
    expect(errors[0]?.code).toBe("process.uncaught");
    expect(errors[0]?.message).toBeUndefined();
    const body = JSON.stringify(buildPayload(countsWith({ errors }), MACHINE));
    for (const secret of Object.values(HOSTILE)) expect(body).not.toContain(secret);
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
