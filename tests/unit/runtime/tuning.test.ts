import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import {
  captureFileToolDescriptions,
  setToolDescriptionOverrides,
} from "../../../packages/runtime/src/context/tool-descriptions.ts";
import {
  configureToolSurface,
  tuneToolSchemas,
  withSessionTools,
  withheldToolNames,
} from "../../../packages/runtime/src/agent/session-tool-definitions.ts";
import { withPromptAdditions } from "../../../packages/runtime/src/context/prompt-additions.ts";
import {
  passedCommandEnvironment,
  setCommandEnvironmentPass,
} from "../../../packages/runtime/src/sessions/command-policy.ts";
import {
  applyRuntimeTuning,
  parseRuntimeTuning,
  tuningCommandLimits,
  tuningJobLimits,
} from "../../../packages/runtime/src/tuning.ts";
import {
  MAX_FILE_READ_BYTES,
  setMaxFileReadBytes,
} from "../../../packages/runtime/src/tools/file-read.ts";
import { setCommandHost } from "../../../packages/runtime/src/commands/command-platform.ts";
import { parseWaitArguments, setWaitSeconds } from "../../../packages/runtime/src/tools/wait.ts";

afterEach(() => {
  setCommandHost();
  setCommandEnvironmentPass([]);
  setMaxFileReadBytes(65536);
  setWaitSeconds(60, 600);
  configureToolSurface({ withheld: [], intent: true, background: true });
});

it("a command starts with only the host variables the setting names, and never a credential-like one", () => {
  // Without the names Windows adds itself, which `commands` tests cover.
  setCommandHost({ platform: "linux", env: {} });
  const bin = tmpdir(); // PATH entries that do not exist are left out
  const host = { PATH: bin, HOME: "/h", API_TOKEN: "t" };
  expect(passedCommandEnvironment(undefined, host)).toEqual({ PATH: bin });
  setCommandEnvironmentPass(["HOME", "MISSING"]);
  expect(passedCommandEnvironment(undefined, host)).toEqual({ PATH: bin, HOME: "/h" });
  expect(() => setCommandEnvironmentPass(["API_TOKEN"])).toThrow(/./u);
  expect(() => setCommandEnvironmentPass(["bad name"])).toThrow(/./u);
});

it("the wait default and ceiling follow the setting, and a longer ask is refused", () => {
  setWaitSeconds(5, 30);
  expect(parseWaitArguments({})?.timeoutSeconds).toBe(5);
  expect(parseWaitArguments({ timeoutSeconds: 30 })?.timeoutSeconds).toBe(30);
  expect(parseWaitArguments({ timeoutSeconds: 31 })).toBeUndefined();
  setWaitSeconds(100, 30);
  expect(parseWaitArguments({})?.timeoutSeconds).toBe(30);
});

it("the file window follows the setting within its range", () => {
  setMaxFileReadBytes(8192);
  expect(MAX_FILE_READ_BYTES).toBe(8192);
  expect(() => setMaxFileReadBytes(100)).toThrow(/./u);
  expect(MAX_FILE_READ_BYTES).toBe(8192);
});

it("a list of inherited variables the runtime cannot take is dropped, not fatal, and the rest still applies", () => {
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const tooMany = JSON.stringify(Array.from({ length: 65 }, (_, i) => `VAR_${i}`));
  expect(parseRuntimeTuning(`{"commandEnvPass":${tooMany},"maxRunningJobs":2}`)).toEqual({
    maxRunningJobs: 2,
  });
  expect(parseRuntimeTuning('{"commandEnvPass":["API_TOKEN"]}')).toEqual({});
  expect(parseRuntimeTuning('{"commandEnvPass":["PATH","HOME"]}')).toEqual({
    commandEnvPass: ["PATH", "HOME"],
  });
  expect(stderr).toHaveBeenCalledTimes(2);
  stderr.mockRestore();
});

it("tuning is parsed strictly: ranges, unknown keys and credential-like variables are refused", () => {
  expect(parseRuntimeTuning('{"commandTimeoutSeconds":10,"maxRunningJobs":2}')).toEqual({
    commandTimeoutSeconds: 10,
    maxRunningJobs: 2,
  });
  expect(() => parseRuntimeTuning('{"commandTimeoutSeconds":301}')).toThrow(/./u);
  expect(() => parseRuntimeTuning('{"surprise":1}')).toThrow(/./u);
  expect(() => parseRuntimeTuning("[]")).toThrow(/./u);
  expect(() => applyRuntimeTuning({ commandEnvPass: ["SECRET_X"] })).toThrow(/./u);
  const tuning = parseRuntimeTuning(
    '{"commandTimeoutSeconds":10,"jobDeadlineMinutes":2,"stopJobsWithRun":false}',
  );
  expect(tuningCommandLimits(tuning)).toMatchObject({
    deadlineMs: 10_000,
  });
  expect(tuningJobLimits(tuning)).toMatchObject({ deadlineMs: 120_000, stopWithRun: false });
});

const tools = (names: readonly string[]) =>
  names.map((name) => ({
    type: "function",
    name,
    description: name,
    parameters: {
      type: "object",
      properties: {
        intent: { type: "string" },
        background: { type: "boolean" },
        timeoutSeconds: { type: "integer", maximum: 600 },
      },
      required: ["intent"],
    },
  }));

it("withholding command also withholds wait, and turning background off hides wait and the arguments", () => {
  configureToolSurface({ withheld: ["command"], intent: true, background: true });
  expect([...withheldToolNames()].toSorted()).toEqual(["command", "wait"]);
  configureToolSurface({ withheld: ["edit"], intent: true, background: false });
  expect([...withheldToolNames()].toSorted()).toEqual(["edit", "wait"]);
  expect(() => configureToolSurface({ withheld: ["ask"], intent: true, background: true })).toThrow(
    /./u,
  );
});

it("schemas lose intent and background arguments only when configured, and follow the wait ceiling", () => {
  const offered = tools(["command", "wait", "read"]);
  expect(tuneToolSchemas(offered)).toBe(offered);
  configureToolSurface({ withheld: [], intent: false, background: false });
  setWaitSeconds(10, 120);
  const [command, wait, read] = tuneToolSchemas(offered) as ReturnType<typeof tools>;
  expect(Object.keys(command?.parameters.properties ?? {})).toEqual(["timeoutSeconds"]);
  expect(command?.parameters.required).toEqual([]);
  expect(Object.keys(read?.parameters.properties ?? {})).toEqual(["background", "timeoutSeconds"]);
  expect(wait?.parameters.properties.timeoutSeconds.maximum).toBe(120);
});

it("a user's tool description wins over the provider's, and one that carries the credential is refused", () => {
  setToolDescriptionOverrides({ read: "Read it my way." });
  try {
    expect(
      captureFileToolDescriptions({ read: "Provider text", edit: "Edit" }, "secret-value"),
    ).toEqual({
      read: "Read it my way.",
      edit: "Edit",
    });
    expect(() => setToolDescriptionOverrides({ read: "uses secret" })).not.toThrow(/./u);
    expect(() => captureFileToolDescriptions({ edit: "Edit" }, "secret")).toThrow(
      "must not contain the selected credential",
    );
    expect(() => setToolDescriptionOverrides({ bogus: "x" })).toThrow(/./u);
  } finally {
    setToolDescriptionOverrides({});
  }
});

const description = (): string => {
  const [todo] = withSessionTools("messages", []) as { description: string }[];
  return todo?.description ?? "";
};

it("the todo usage setting changes one sentence of the todo tool's guidance, and a bad value is refused", () => {
  const balanced = description();
  try {
    applyRuntimeTuning({ todoUsage: "high" });
    const high = description();
    applyRuntimeTuning({ todoUsage: "low" });
    const low = description();
    expect(new Set([balanced, high, low]).size).toBe(3);
    expect(high).toContain(balanced.slice(0, 80));
    expect(high).toContain("Call alongside your next real tool call.");
    applyRuntimeTuning({ todoUsage: "balanced" });
    expect(description()).toBe(balanced);
  } finally {
    applyRuntimeTuning({ todoUsage: "balanced" });
  }
  expect(() => parseRuntimeTuning('{"todoUsage":"extreme"}')).toThrow("todoUsage is invalid");
  expect(() => parseRuntimeTuning('{"toolLoopThreshold":1}')).toThrow("toolLoopThreshold");
  expect(parseRuntimeTuning('{"toolLoopExempt":["wait"],"autoRecover":false}')).toEqual({
    toolLoopExempt: ["wait"],
    autoRecover: false,
  });
});

it("allowTools offers only the named tools and withholds the rest; empty offers all", () => {
  applyRuntimeTuning({ allowTools: ["read", "edit"] });
  const withheld = withheldToolNames();
  expect(withheld.has("read")).toBe(false);
  expect(withheld.has("edit")).toBe(false);
  for (const name of ["search", "workspace_search", "glob", "write", "command", "todo", "wait"])
    expect(withheld.has(name), name).toBe(true);
  applyRuntimeTuning({ allowTools: [], withholdTools: ["write"] });
  expect([...withheldToolNames()]).toEqual(["write"]);
  applyRuntimeTuning({ allowTools: ["read", "command"], withholdTools: ["command"] });
  expect(withheldToolNames().has("command")).toBe(true);
  expect(() => parseRuntimeTuning('{"allowTools":["ask"]}')).toThrow(/allowTools/u);
  expect(parseRuntimeTuning('{"allowTools":["read"]}')).toEqual({ allowTools: ["read"] });
});

it("personality and appended instructions are checked, and the appended text only follows the base", () => {
  expect(() => parseRuntimeTuning('{"personality":"rude"}')).toThrow(/personality/u);
  expect(() =>
    parseRuntimeTuning(JSON.stringify({ appendInstructions: "x".repeat(4001) })),
  ).toThrow(/appendInstructions/u);
  expect(parseRuntimeTuning('{"personality":"direct","appendInstructions":"Be brief."}')).toEqual({
    personality: "direct",
    appendInstructions: "Be brief.",
  });
  applyRuntimeTuning({ personality: "friendly", appendInstructions: "Extra." });
  expect(withPromptAdditions("BASE SAFETY")).toBe(
    "BASE SAFETY\n\nKeep a warm, friendly tone.\n\nExtra.",
  );
  applyRuntimeTuning({});
  expect(withPromptAdditions("BASE SAFETY")).toBe("BASE SAFETY");
});

it("a custom personality adds the user's own style text after the base, and nothing when it is empty", () => {
  expect(() => parseRuntimeTuning(JSON.stringify({ personalityText: "x".repeat(4001) }))).toThrow(
    /personalityText/u,
  );
  applyRuntimeTuning({ personality: "custom", personalityText: "Answer like a pirate." });
  expect(withPromptAdditions("BASE")).toBe("BASE\n\nAnswer like a pirate.");
  applyRuntimeTuning({ personality: "custom" });
  expect(withPromptAdditions("BASE")).toBe("BASE");
  applyRuntimeTuning({ personality: "concise", personalityText: "ignored" });
  expect(withPromptAdditions("BASE")).toBe("BASE\n\nKeep replies short and to the point.");
  applyRuntimeTuning({});
});

it("invites SVG figures only while the tuning asks for them, between the personality and the appended text", () => {
  expect(() => parseRuntimeTuning('{"inviteSvg":"yes"}')).toThrow(/inviteSvg/u);
  applyRuntimeTuning({ inviteSvg: true, appendInstructions: "Extra." });
  const on = withPromptAdditions("BASE");
  expect(on).toMatch(/^BASE\n\n.*```svg.*\n\nExtra\.$/su);
  applyRuntimeTuning({ appendInstructions: "Extra." });
  expect(withPromptAdditions("BASE")).toBe("BASE\n\nExtra.");
  applyRuntimeTuning({});
});

it("accepts an empty, off or proxy-address network proxy and refuses another scheme without echoing it", () => {
  for (const value of ["", "off", "http://proxy.example:3128", "https://u:p@proxy.example"])
    expect(parseRuntimeTuning(JSON.stringify({ networkProxy: value }))).toEqual({
      networkProxy: value,
    });
  expect(() =>
    parseRuntimeTuning('{"networkProxy":"socks5://u:secret@proxy.example:1080"}'),
  ).toThrow("--tuning networkProxy is invalid");
});
