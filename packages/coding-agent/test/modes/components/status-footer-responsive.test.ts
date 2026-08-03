import { visibleWidth } from "@synthryn/sypi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentSession } from "../../../src/core/agent-session.ts";
import type { ReadonlyFooterDataProvider } from "../../../src/core/footer-data-provider.ts";
import { ActivityService } from "../../../src/core/tui/activity.ts";
import {
  fitFooterSegments,
  FooterComponent,
  type FooterSegment,
} from "../../../src/modes/interactive/components/footer.ts";
import { theme, initTheme } from "../../../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../../../src/utils/ansi.ts";

type Usage = {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: { readonly total: number };
};

type SessionOptions = {
  readonly running?: boolean;
  readonly error?: boolean;
  readonly modelId?: string;
  readonly reasoning?: boolean;
  readonly thinkingLevel?: string;
  readonly usage?: Usage;
  readonly contextPercent?: number | null;
  readonly cwd?: string;
  readonly activeProfile?: string;
};

function session(options: SessionOptions = {}): AgentSession {
  const entries: readonly Record<string, unknown>[] = options.usage
    ? [
        {
          type: "message",
          message: {
            role: "assistant",
            stopReason: options.error ? "error" : "stop",
            usage: options.usage,
          },
        },
      ]
    : options.error
      ? [{ type: "message", message: { role: "assistant", stopReason: "error", usage: undefined } }]
      : [];
  const model =
    options.modelId === undefined
      ? undefined
      : {
          id: options.modelId,
          provider: "test",
          contextWindow: 200_000,
          reasoning: options.reasoning ?? false,
        };
  return {
    state: { model, thinkingLevel: options.thinkingLevel ?? "off" },
    isStreaming: options.running ?? false,
    isBashRunning: false,
    isCompacting: false,
    sessionManager: {
      getEntries: () => entries,
      getCwd: () => options.cwd ?? "/tmp/workspace",
      getSessionName: () => "",
    },
    getContextUsage: () =>
      options.contextPercent === null
        ? null
        : { contextWindow: 200_000, percent: options.contextPercent ?? 12 },
    getActiveProfileName: () => options.activeProfile ?? "default",
    modelRuntime: { isUsingOAuth: () => false },
  } as unknown as AgentSession;
}

function footerData(statusCount = 0): ReadonlyFooterDataProvider {
  const core = new Map<string, string>();
  for (let index = 0; index < statusCount; index += 1) core.set(`status-${index}`, "settled");
  return {
    getGitBranch: () => "main",
    getCoreStatuses: () => core,
    getExtensionStatuses: () => new Map<string, string>(),
    getAvailableProviderCount: () => 1,
    onBranchChange: () => () => {},
  };
}

function render(
  options: SessionOptions,
  width: number,
  statusCount = 0,
  activity?: ActivityService,
): string[] {
  return new FooterComponent(session(options), footerData(statusCount), activity).render(width);
}

describe("responsive status footer", () => {
  beforeAll(() => {
    initTheme(undefined, false);
  });

  it("keeps active state and its safe cancel key at 20 columns before optional facts", () => {
    const lines = render(
      {
        running: true,
        modelId: "model-with-a-long-name",
        thinkingLevel: "high",
        usage: { input: 20_000, output: 9000, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
        cwd: "/tmp/a-very-long-workspace-name",
      },
      20,
      2,
    );

    expect(lines).toHaveLength(1);
    expect(stripAnsi(lines[0] ?? "")).toBe("working · esc cancel");
    expect(stripAnsi(lines[0] ?? "")).not.toContain("model-with-a-long-name");
    expect(visibleWidth(lines[0] ?? "")).toBeLessThanOrEqual(20);
  });

  it("shows live core tool activity when room permits without displacing cancel", () => {
    const activity = new ActivityService(() => 0);
    activity.declare("read", { verb: "reading", subject: () => "settings.json" });
    activity.begin("call-1", "read", {});

    const wide = stripAnsi(render({ running: true }, 80, 0, activity)[0] ?? "");
    const narrow = stripAnsi(render({ running: true }, 20, 0, activity)[0] ?? "");

    expect(wide).toContain("reading settings.json");
    expect(wide).toContain("esc cancel");
    expect(narrow).toBe("reading · esc cancel");
    for (const width of [20, 40, 80]) {
      for (const line of render({ running: true }, width, 0, activity)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it("restores model and profile before optional footer detail", () => {
    const options = {
      modelId: "nova",
      thinkingLevel: "off",
      usage: { input: 1300, output: 50, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
      contextPercent: 72,
      cwd: "/tmp/work",
    };
    const narrow = stripAnsi(render(options, 40, 2)[0] ?? "");
    const wide = stripAnsi(render(options, 80, 2)[0] ?? "");

    expect(narrow).toContain("nova");
    expect(narrow).toContain("p:default");
    expect(narrow).not.toContain("t:off");
    expect(narrow).not.toContain("work@main");
    expect(narrow).not.toContain("ctx 72%");
    expect(narrow).not.toContain("notices");
    expect(wide).toContain("nova");
    expect(wide).toContain("p:default");
    expect(wide).toContain("t:off");
    expect(wide).toContain("work@main");
    expect(wide).toContain("ctx 72%");
    expect(wide).not.toContain("2 notices");
    expect(wide.indexOf("nova")).toBeLessThan(wide.indexOf("t:off"));
    expect(wide.indexOf("t:off")).toBeLessThan(wide.indexOf("work@main"));
    expect(wide.indexOf("work@main")).toBeLessThan(wide.indexOf("ctx 72%"));
    for (const width of [20, 40, 80]) {
      for (const line of render(options, width, 2))
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("truncates wide elastic text before removing model or tier", () => {
    const segments: readonly FooterSegment[] = [
      { id: "activity", text: "working", role: "accent", priority: 100, sticky: true },
      { id: "control", text: "esc cancel", role: "muted", priority: 100, sticky: true },
      { id: "model", text: "nova", role: "text", priority: 80 },
      { id: "profile", text: "t:high", role: "muted", priority: 70 },
      {
        id: "path",
        text: "界".repeat(18),
        role: "dim",
        priority: 50,
        elastic: true,
        minimumWidth: 4,
      },
    ];
    const fitted = fitFooterSegments(43, segments);

    expect(fitted.map((segment) => segment.id)).toEqual([
      "activity",
      "control",
      "model",
      "profile",
      "path",
    ]);
    const path = fitted.find((segment) => segment.id === "path");
    expect(visibleWidth(path?.text ?? "")).toBeLessThanOrEqual(5);
    expect(path?.text).toContain("…");
  });

  it("uses theme roles for success, warning, and error states", () => {
    const idle =
      render(
        {
          modelId: "nova",
          usage: { input: 2000, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          contextPercent: 75,
        },
        80,
      )[0] ?? "";
    const failed = render({ error: true, modelId: "nova" }, 20)[0] ?? "";

    expect(idle).toContain(theme.fg("success", "ready"));
    expect(idle).toContain(theme.fg("warning", "↑2.0k ctx 75%"));
    expect(failed).toContain(theme.fg("error", "error"));
  });

  it("uses one useful row instead of a blank decorative row when optional facts are absent", () => {
    const lines = render({ modelId: undefined, contextPercent: null }, 40);

    expect(lines).toHaveLength(1);
    expect(stripAnsi(lines[0] ?? "")).toContain("ready · ctrl+d exit");
    expect(stripAnsi(lines[0] ?? "").trim()).not.toBe("");
    expect(visibleWidth(lines[0] ?? "")).toBeLessThanOrEqual(40);
  });
});
