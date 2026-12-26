import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { maskForDisplay } from "../../../../../apps/sypi/src/redaction.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { COMMAND, mount, SECRET_EDIT } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mount>>;
/** Opens the menu that holds the answers beyond Allow once and Deny. */
const openMore = (t: Mounted) =>
  t.view.user.press(t.view.getByRole("button", { name: "More answers" }));
const pickMore = async (t: Mounted, name: RegExp) => {
  await openMore(t);
  await t.view.user.press(t.view.getByRole("menuitem", { name }));
};

describe("approval dock", () => {
  it("is absent until an approval waits, then shows the exact tool, redacted arguments and scope", async () => {
    const t = await mount({}, 40);
    try {
      expect(t.view.frame()).not.toContain("Permission needed");
      await t.ask("a1", SECRET_EDIT);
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
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      await t.view.user.press(t.view.getByRole("button", { name: /Deny/u }));
      await t.view.user.press(t.view.getByRole("button", { name: /Always allow/u }));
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
  it("is offered directly on wide viewports beside the exact command and its directory, and answers `session`", async () => {
    const t = await mount({ approvals: { showKeys: false } });
    try {
      await t.ask("c1", COMMAND);
      expect(t.view.frame()).toContain("$ npm test");
      expect(t.view.frame()).toContain("in /work/project");
      expect(t.view.frame()).toContain("Allow for session");
      await t.view.user.press(t.view.getByRole("button", { name: /Allow for session/u }));
      await t.actions.run("approval.allowSession");
      expect(t.control.answers).toEqual([
        ["c1", "session"],
        ["c1", "session"],
      ]);
    } finally {
      await t.view.unmount();
    }
  });

  it("an every-call tool shows only Allow once and Deny, never session or always", async () => {
    const t = await mount({ approvals: { showKeys: false } });
    try {
      await t.ask("e1", { tool: "eval.run", arguments: "code: 1", scope: "x", everyCall: true });
      const frame = t.view.frame();
      for (const label of ["Allow once", "Deny"]) expect(frame).toContain(label);
      for (const label of ["Allow for session", "Always allow"]) expect(frame).not.toContain(label);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps all 4 direct buttons visible at wide width (once the card is wide enough) with their keys shown", async () => {
    const t = await mount({}, 16, 160);
    try {
      await t.ask("c1", COMMAND);
      for (const label of ["Allow once", "Allow for session", "Always allow", "Deny"]) {
        expect(t.view.frame()).toContain(label);
      }
      expect(t.view.frame()).toContain("Alt+O");
      expect(t.view.frame()).toContain("Alt+Y");
      expect(t.view.frame()).toContain("Ctrl+G");
      expect(t.view.frame()).toContain("Ctrl+X");
    } finally {
      await t.view.unmount();
    }
  });

  it("cuts a long command to the configured rows and shows all of it on request", async () => {
    const long = { ...COMMAND, arguments: `command: ${"word ".repeat(40)}end-of-command` };
    const t = await mount(
      {
        approvals: { codeRows: 2, expand: "Show all", collapse: "Fold" },
        layout: { dockMaxRows: 40 },
      },
      48,
    );
    try {
      await t.ask("c1", long);
      expect(t.view.frame()).toContain("Show all");
      await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
      expect(t.view.frame()).toContain("Fold");
      expect(t.view.frame()).not.toContain("Show all");
      await t.view.user.press(t.view.getByRole("button", { name: "Fold" }));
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
    const t = await mount({ approvals: { showKeys: false, widePatterns: true } });
    try {
      await t.ask("c1", PATTERNS);
      await openMore(t);
      // Long texts wrap inside the box: compare what it says, not where the lines break.
      const frame = t.view
        .frame()
        .replace(/[│╭╮╰╯─\u2580-\u259F]/gu, " ")
        .replace(/\s+/gu, " ");
      expect(frame).toContain("git add <src/*>, in the workspace folder");
      expect(frame).toContain("npm with any arguments, in the workspace folder");
      expect(frame).toContain("High risk: any arguments may execute arbitrary code.");
      await t.view.user.press(
        t.view.getByRole("menuitem", { name: /Always allow this program here/u }),
      );
      await pickMore(t, /Always allow these arguments/u);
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
      approvals: { maxArgumentLines: 30, widePatterns: true, codeRows: 40 },
      layout: { dockMaxRows: 14 },
    });
    try {
      await t.ask("c1", tall);
      const frame = t.view.frame();
      for (const label of ["Allow once", "Deny"]) expect(frame).toContain(label);
      await openMore(t);
      expect(t.view.frame()).toContain("Always allow this program here");
      expect(frame).not.toContain("argument 29");
    } finally {
      await t.view.unmount();
    }
  });

  it("offers nothing beyond the exact grant when the runtime offered no pattern, and the labels are settings", async () => {
    const t = await mount({
      approvals: { showKeys: false, widePatterns: true, alwaysProgram: "Trust program" },
    });
    try {
      await t.ask("c1", COMMAND);
      await openMore(t);
      expect(
        t.view.getByRole("menuitem", { name: /Deny and say what to do instead/u }),
      ).not.toBeNull();
      expect(t.view.frame()).not.toContain("Trust program");
      expect(t.view.frame()).not.toContain("Always allow these arguments");
      await t.view.user.keyboard("{Escape}");
      await t.resolve("c1");
      await t.ask("c2", PATTERNS);
      await openMore(t);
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
      await t.ask("a1", SECRET_EDIT);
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

describe("critical command", () => {
  it("says why it always asks, in words that are a setting, and an ordinary command says nothing", async () => {
    const t = await mount();
    try {
      // As the client describes a critical command: every call, no session grant.
      await t.ask("a1", {
        tool: "command",
        arguments: "command: rm -rf /\ndirectory: /work",
        scope: "this exact command",
        everyCall: true,
        critical: "recursively deletes a system or home directory",
      });
      const frame = t.view.frame().replace(/[│\s]+/gu, " ");
      expect(frame).toContain(
        "Always asks, even with Approve all: it recursively deletes a system or home directory.",
      );
      // Keys and the palette offer no wider grant than the dock does.
      expect(await t.actions.run("approval.allowSession")).toMatchObject({ ok: false });
      expect(await t.actions.run("approval.allowAlways")).toMatchObject({ ok: false });
      expect(t.control.answers).toEqual([]);
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([["a1", "once"]]);
      await t.resolve("a1");
      await t.ask("a2", COMMAND);
      expect(t.view.frame()).not.toContain("Always asks");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("isolated agent command", () => {
  it("shows the reason calmly and allows only once or deny", async () => {
    const t = await mount();
    try {
      await t.ask("a1", {
        tool: "command",
        arguments: "command: npm test\ndirectory: /work/copy",
        scope: "this exact command",
        everyCall: true,
        unavailable: "An isolated agent's commands always ask.",
      });
      expect(t.view.frame().replace(/\s+/gu, " ")).toContain(
        "An isolated agent's commands always ask.",
      );
      expect(await t.actions.run("approval.allowSession")).toMatchObject({ ok: false });
      expect(await t.actions.run("approval.allowAlways")).toMatchObject({ ok: false });
      expect(t.control.answers).toEqual([]);
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
