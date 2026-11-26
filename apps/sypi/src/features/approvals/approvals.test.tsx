import type { ReactElement } from "react";
import { ThemeProvider } from "sytui";
import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../actions/registry.ts";
import type { ApprovalChoice, ControlResult, RuntimeControl } from "../../runtime/control.ts";
import { createSlotRegistry } from "../../slots/registry.ts";
import { Slot, SlotsProvider } from "../../slots/slot.tsx";
import { createAppStore } from "../../state/app-state.ts";
import { createClientStore } from "../../state/client-store.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import type { UiEvent } from "../../state/events.ts";
import { createStore, useStore } from "../../state/store.ts";
import { testConfig } from "../../testing/settings.ts";
import { EnvironmentProvider } from "../../theme/context.tsx";
import { tailwindThemeCss, themeVariables } from "../../theme/css.ts";
import { applyOverrides, buildCatalog } from "../../theme/registry.ts";
import { BUILTIN_THEMES } from "../../theme/themes/builtin.ts";
import { approvalsFeature } from "./index.ts";
import { maskForDisplay } from "../../redaction.ts";

const SESSION = "s1";
type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

class FakeControl implements RuntimeControl {
  readonly answers: [string, ApprovalChoice][] = [];
  result: ControlResult = { ok: true };
  send(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  stop(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  readonly patterns: (string | undefined)[] = [];
  approve(approvalId: string, choice: ApprovalChoice, pattern?: string): Promise<ControlResult> {
    this.answers.push([approvalId, choice]);
    if (pattern !== undefined) this.patterns.push(pattern);
    return Promise.resolve(this.result);
  }
}

const EDIT: ApprovalDetail = {
  tool: "edit",
  arguments: "path: src/app.ts\napi_key: sk-live-1234\nline three",
  scope: "edits to src/app.ts",
};

const COMMAND: ApprovalDetail = {
  tool: "command",
  session: true,
  arguments: "command: npm test\ndirectory: /work/project",
  scope: "this exact command",
};

const catalog = buildCatalog(BUILTIN_THEMES);

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const config = createStore(testConfig(settings));
  const client = createClientStore({ schedule: () => () => undefined });
  const control = new FakeControl();
  const { feature, approvals } = approvalsFeature({ client, control });
  const slots = createSlotRegistry();
  const actions = createActionRegistry();
  feature.install({
    slots,
    client,
    app: createAppStore({ themeId: "synthryn", runtime: undefined }),
    config,
    actions,
  });
  const base = catalog.get(config.get().theme.id);
  if (base === undefined) throw new Error("theme missing");
  const theme = applyOverrides(base, {});
  function Harness(): ReactElement {
    const current = useStore(config, (value) => value);
    return (
      <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
        <SlotsProvider value={slots}>
          <EnvironmentProvider value={{ theme, config: current, actions, graphics: false }}>
            <div className="flex flex-col h-full w-full bg-canvas text-ink">
              <Slot id="approval" />
            </div>
          </EnvironmentProvider>
        </SlotsProvider>
      </ThemeProvider>
    );
  }
  const view = await render(<Harness />, {
    columns: 80,
    rows: 16,
    tailwind: { theme: tailwindThemeCss(theme) },
  });
  let seq = 0;
  const push = async (event: Draft<UiEvent>) => {
    client.push({ ...event, sessionId: SESSION, seq: ++seq } as UiEvent);
    client.flush();
    await view.rerender(<Harness />);
  };
  await push({ type: "session.opened", title: "Work" });
  client.switchSession(SESSION);
  const ask = (approvalId: string, detail: ApprovalDetail | undefined = EDIT) =>
    push({
      type: "approval.requested",
      approvalId,
      prompt: approvalId,
      ...(detail ? { detail } : {}),
    });
  const resolve = (approvalId: string) =>
    push({ type: "approval.resolved", approvalId, approved: true });
  return { view, config, control, actions, approvals, ask, resolve, push };
}

describe("approval dock", () => {
  it("is absent until an approval waits, then shows the exact tool, redacted arguments and scope", async () => {
    const t = await mount();
    try {
      expect(t.view.frame()).not.toContain("Permission needed");
      await t.ask("a1");
      const frame = t.view.frame();
      expect(frame).toContain("Permission needed");
      expect(frame).toContain("edit");
      expect(frame).toContain("path: src/app.ts");
      expect(frame).toContain("edits to src/app.ts");
      expect(frame).toContain("api_key: [redacted]");
      expect(frame).not.toContain("sk-live-1234");
    } finally {
      await t.view.unmount();
    }
  });

  it("hides the arguments when the setting says so", async () => {
    const t = await mount({ approvals: { showArguments: false } });
    try {
      await t.ask("a1");
      expect(t.view.frame()).toContain("edits to src/app.ts");
      expect(t.view.frame()).not.toContain("path: src/app.ts");
    } finally {
      await t.view.unmount();
    }
  });

  it("answers with the exact approval id from the buttons", async () => {
    const t = await mount();
    try {
      await t.ask("a1");
      await t.view.user.press(t.view.getByText(/Allow once/u));
      await t.view.user.press(t.view.getByText(/^Deny/u));
      await t.view.user.press(t.view.getByText(/Always allow/u));
      expect(t.control.answers).toEqual([
        ["a1", "once"],
        ["a1", "deny"],
        ["a1", "always"],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("the keyed actions answer the oldest waiting approval and queue the rest", async () => {
    const t = await mount();
    try {
      await t.ask("a1");
      await t.ask("a2");
      expect(t.view.frame()).toContain("1 more waiting");
      await t.actions.run("approval.allowOnce");
      await t.resolve("a1");
      expect(t.view.frame()).not.toContain("more waiting");
      await t.actions.run("approval.deny");
      expect(t.control.answers).toEqual([
        ["a1", "once"],
        ["a2", "deny"],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("cannot answer an approval that was resolved meanwhile", async () => {
    const t = await mount();
    try {
      await t.ask("a1");
      await t.resolve("a1");
      expect(await t.approvals.decide("a1", "once")).toEqual({
        ok: false,
        reason: "that approval is no longer waiting",
      });
      expect(await t.actions.run("approval.allowOnce")).toMatchObject({ ok: false });
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("says why the runtime refused an answer", async () => {
    const t = await mount();
    try {
      t.control.result = { ok: false, reason: "that approval is no longer pending" };
      await t.ask("a1");
      await t.view.user.press(t.view.getByText(/Allow once/u));
      expect(t.view.frame()).toContain("Not sent: that approval is no longer pending");
    } finally {
      await t.view.unmount();
    }
  });

  it("uses the user's labels", async () => {
    const t = await mount({ approvals: { once: "Yes please", title: "Hold on" } });
    try {
      await t.ask("a1");
      expect(t.view.frame()).toContain("Hold on");
      expect(t.view.frame()).toContain("Yes please");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("session grant", () => {
  it("is offered for a command beside the exact command and its directory, and answers `session`", async () => {
    const t = await mount({ approvals: { showKeys: false } });
    try {
      await t.ask("c1", COMMAND);
      expect(t.view.frame()).toContain("command: npm test");
      expect(t.view.frame()).toContain("directory: /work/project");
      expect(t.view.frame()).toContain("Allow for session");
      await t.view.user.press(t.view.getByText(/Allow for session/u));
      await t.actions.run("approval.allowSession");
      expect(t.control.answers).toEqual([
        ["c1", "session"],
        ["c1", "session"],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps every button visible at the default width with its key shown", async () => {
    const t = await mount();
    try {
      await t.ask("c1", COMMAND);
      for (const label of ["Allow once", "Allow for session", "Always allow", "Deny"])
        expect(t.view.frame()).toContain(label);
    } finally {
      await t.view.unmount();
    }
  });

  it("cuts a long command to the configured rows and shows all of it on request", async () => {
    const long = { ...COMMAND, arguments: `command: ${"word ".repeat(40)}end-of-command` };
    const t = await mount({
      approvals: { codeRows: 2, expand: "Show all", collapse: "Fold" },
      layout: { dockMaxRows: 40 },
    });
    try {
      await t.ask("c1", long);
      expect(t.view.frame()).toContain("Show all");
      await t.view.user.press(t.view.getByText("Show all"));
      expect(t.view.frame()).toContain("Fold");
      expect(t.view.frame()).not.toContain("Show all");
      await t.view.user.press(t.view.getByText("Fold"));
      expect(t.view.frame()).toContain("Show all");
      // A command that fits needs no button.
      await t.resolve("c1");
      await t.ask("c2", COMMAND);
      expect(t.view.frame()).not.toContain("Show all");
    } finally {
      await t.view.unmount();
    }
  });

  it("is not offered for a file edit, and its label is a setting", async () => {
    const t = await mount({ approvals: { showKeys: false, session: "For this run" } });
    try {
      await t.ask("a1");
      expect(t.view.frame()).not.toContain("For this run");
      await t.resolve("a1");
      await t.ask("c1", COMMAND);
      expect(t.view.frame()).toContain("For this run");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("pattern grants", () => {
  const PATTERNS: ApprovalDetail = {
    ...COMMAND,
    patterns: [
      {
        id: "exact:0",
        mode: "exact",
        scope: "npm test, in the workspace folder",
        risk: "r",
        highRisk: false,
      },
      {
        id: "positions:0",
        mode: "positions",
        scope: "git add <src/*>, in the workspace folder",
        risk: "Commands run code with your OS access.",
        highRisk: true,
      },
      {
        id: "program-in-folder:0",
        mode: "program-in-folder",
        scope: "npm with any arguments, in the workspace folder",
        risk: "High risk: any arguments may execute arbitrary code.",
        highRisk: true,
      },
    ],
  };

  it("shows each wide pattern with its exact scope and answers with that pattern", async () => {
    const t = await mount({ approvals: { showKeys: false } });
    try {
      await t.ask("c1", PATTERNS);
      // Long texts wrap inside the box: compare what it says, not where the lines break.
      const frame = t.view
        .frame()
        .replace(/[│╭╮╰╯─]/gu, " ")
        .replace(/\s+/gu, " ");
      expect(frame).toContain("git add <src/*>, in the workspace folder");
      expect(frame).toContain("npm with any arguments, in the workspace folder");
      expect(frame).toContain("High risk: any arguments may execute arbitrary code.");
      await t.view.user.press(t.view.getByText(/Always allow this program here/u));
      await t.view.user.press(t.view.getByText(/Always allow these arguments/u));
      expect(t.control.patterns).toEqual(["program-in-folder:0", "positions:0"]);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps every answer in reach when the request is taller than the panel may grow", async () => {
    const tall = {
      ...COMMAND,
      arguments: Array.from({ length: 30 }, (_, i) => `argument ${i}`).join("\n"),
      patterns: PATTERNS.patterns ?? [],
    };
    const t = await mount({
      approvals: { maxArgumentLines: 30, codeRows: 40 },
      layout: { dockMaxRows: 14 },
    });
    try {
      await t.ask("c1", tall);
      const frame = t.view.frame();
      for (const label of ["Allow once", "Deny", "Always allow this program here"])
        expect(frame).toContain(label);
      expect(frame).not.toContain("argument 29");
    } finally {
      await t.view.unmount();
    }
  });

  it("offers nothing beyond the exact grant when the runtime offered no pattern, and the labels are settings", async () => {
    const t = await mount({ approvals: { showKeys: false, alwaysProgram: "Trust program" } });
    try {
      await t.ask("c1", COMMAND);
      expect(t.view.frame()).not.toContain("Trust program");
      await t.resolve("c1");
      await t.ask("c2", PATTERNS);
      expect(t.view.frame()).toContain("Trust program");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("secret masking in the panel", () => {
  it("masks secret-looking values with the configured mask and leaves the rest", () => {
    const text =
      'url: https://x.dev\n"password": "hunter2"\nAuthorization: Bearer abcdefgh12345\nTOKEN=zz';
    expect(maskForDisplay(text, testConfig({ approvals: { redactMask: "***" } }))).toBe(
      'url: https://x.dev\n"password": ***\nAuthorization: ***\nTOKEN=***',
    );
  });

  it("shows the value when the surface is switched off", async () => {
    const t = await mount({ redaction: { display: false } });
    try {
      await t.ask("a1");
      expect(t.view.frame()).toContain("api_key: sk-live-1234");
    } finally {
      await t.view.unmount();
    }
  });

  it("masks the user's extra patterns too", async () => {
    const t = await mount({ redaction: { patterns: ["src/[a-z]+\\.ts"] } });
    try {
      await t.ask("a1");
      expect(t.view.frame()).toContain("path: [redacted]");
    } finally {
      await t.view.unmount();
    }
  });
});
