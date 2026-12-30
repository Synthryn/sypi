import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { allowedAfter, allowEveryWay, EDIT, mount, type Mounted } from "./harness.tsx";

const quick = { approvals: { smoothScroll: false } };
const lines = (count: number, end: string): string =>
  [...Array.from({ length: count - 1 }, (_, at) => `arg${at + 1}: value`), end].join("\n");
const tool = (args: string): ApprovalDetail => ({
  tool: "ssh-hosts.ssh.exec",
  session: true,
  scope: "tool.invoke for ssh-hosts",
  arguments: args,
});
const edit = (rows: readonly number[]): ApprovalDetail => {
  const before = Array.from({ length: 30 }, (_, at) => `line ${at}\n`);
  const after = before.map((line, at) => (rows.includes(at) ? `NEW ${at}\n` : line));
  const diff = changePreview("src/app.ts", before.join(""), after.join(""));
  if (diff === undefined) throw new Error("no change");
  return { ...EDIT, diff };
};
/** The runtime describes a request again under the same id. */
const describeAgain = (t: Mounted, detail: ApprovalDetail) => t.ask("a1", detail);
const allowOnce = (t: Mounted) => t.actions.run("approval.allowOnce");

describe("a request whose details have not arrived", () => {
  for (const mode of ["full", "minimal", "zen"])
    it(`can be denied and in no way allowed (${mode})`, async () => {
      const t = await mount({ ...quick, ui: { mode } }, 40, 100);
      try {
        await t.push({ type: "approval.requested", approvalId: "a1", prompt: "a1" });
        await allowEveryWay(t);
        expect(await t.approvals.decide("a1", "always")).toMatchObject({ ok: false });
        expect(t.control.answers).toEqual([]);
        await t.actions.run("approval.deny");
        expect(t.control.answers).toEqual([["a1", "deny"]]);
      } finally {
        await t.view.unmount();
      }
    });

  it("is read from the start once they arrive", async () => {
    const t = await mount(quick, 30, 100);
    try {
      await t.push({ type: "approval.requested", approvalId: "a1", prompt: "a1" });
      await allowEveryWay(t);
      await describeAgain(t, tool(lines(20, "THE-END")));
      expect(await allowedAfter(t, ["THE-END"])).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a request whose details change while it waits", () => {
  it("is read again to its end, however much of the first was read", async () => {
    // As tall as the first one, so nothing about the size of the card tells them apart.
    const t = await mount(quick, 30, 100);
    try {
      await t.ask("a1", tool(lines(20, "FIRST-END")));
      const deny = { ok: false, reason: "kept" } as const;
      t.control.result = deny;
      expect(await allowedAfter(t, ["FIRST-END"], allowOnce)).toBe(true);
      t.control.answers.length = 0;
      await describeAgain(t, tool(lines(20, "SECOND-END")));
      expect(await allowedAfter(t, ["SECOND-END"], allowOnce)).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("starts the review of its changes again", async () => {
    const t = await mount({ ...quick, layout: { dockMaxRows: 60 } }, 60, 100);
    try {
      await t.ask("a1", edit([2, 14]));
      await t.view.user.keyboard(" ");
      expect(t.view.frame()).toContain("Apply 1 of 2");
      await describeAgain(t, edit([2, 14, 27]));
      expect(t.view.frame()).toContain("Apply 3 of 3");
      await t.view.user.keyboard("{Enter}");
      expect(t.control.reviews).toEqual([{ accepted: [0, 1, 2], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });
});

const wait = async (t: Mounted, millis: number) => {
  await vi.advanceTimersByTimeAsync(millis);
  await t.refresh();
};

describe("a press meant for what the card showed before", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => void vi.useRealTimers());

  for (const [when, first] of [
    ["arrive", undefined],
    ["change", tool("host: staging")],
  ] as const)
    it(`allows nothing in the guard's time after the details ${when}`, async () => {
      const t = await mount({ ...quick, ask: { permissionGuardMillis: 1000 } }, 40, 100);
      try {
        await t.push({
          type: "approval.requested",
          approvalId: "a1",
          prompt: "a1",
          ...(first === undefined ? {} : { detail: first }),
        });
        await wait(t, 5000);
        await describeAgain(t, tool("host: production"));
        await allowEveryWay(t);
        await wait(t, 500);
        await allowEveryWay(t);
        expect(t.control.answers).toEqual([]);
        await wait(t, 3000);
        await allowOnce(t);
        expect(t.control.answers).toEqual([["a1", "once"]]);
      } finally {
        await t.view.unmount();
      }
    });
});
