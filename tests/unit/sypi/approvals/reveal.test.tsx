import { describe, expect, it, vi } from "vitest";

import { createApprovals, requestKey } from "../../../../apps/sypi/src/features/approvals/model.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { describeApproval } from "../../../../apps/sypi/src/runtime/approval-details.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import type { ApprovalDetail } from "../../../../apps/sypi/src/state/entities.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { EDIT, mount, SECRET_EDIT } from "../features/approvals/harness.tsx";

const setup = (detail: { readonly hidden?: true }) => {
  const approve = vi.fn<RuntimeControl["approve"]>(async () => ({ ok: true }) as const);
  const approval = { id: "a1", sessionId: "s", status: "pending", detail };
  const client = {
    get: () => ({ activeSessionId: "s", entities: { approvals: { a1: approval } } }),
  } as unknown as ClientStore;
  const approvals = createApprovals({
    client,
    control: { approve } as unknown as RuntimeControl,
    config: { get: () => testConfig({}) },
  });
  /** What the card does once its end is on screen and the guard's time has passed. */
  const draw = (): void => {
    approvals.armed.current = approvals.read.current = requestKey(approval as never);
  };
  draw();
  return { approvals, approve, draw, request: requestKey(approval as never) };
};

describe("allowing a request that hides part of itself", () => {
  it.each(["masked by the runtime", "cut by the card"])(
    'takes "Show all" first when %s',
    async (how) => {
      const { approvals, approve, draw, request } = setup(
        how === "cut by the card" ? {} : { hidden: true },
      );
      if (how === "cut by the card") approvals.held.current = request;
      const first = await approvals.handlers.once();
      expect(first).toMatchObject({ ok: false });
      expect(approve).not.toHaveBeenCalled();
      // The refused answer itself opened the card; answering again allows it.
      expect(approvals.ui.get().revealed).toBe(request);
      expect(await approvals.decide("a1", "once")).toMatchObject({ ok: false });
      draw();
      expect(await approvals.decide("a1", "once")).toMatchObject({ ok: true });
      expect(approve).toHaveBeenCalledTimes(1);
    },
  );

  it("still denies at once", async () => {
    const { approvals, approve } = setup({ hidden: true });
    expect(await approvals.handlers.deny()).toMatchObject({ ok: true });
    expect(approve).toHaveBeenCalledTimes(1);
  });
});

const show = async (detail: ApprovalDetail) => {
  const t = await mount({ approvals: { smoothScroll: false } }, 40);
  await t.ask("a1", detail);
  return t;
};

describe("the card of a request that hides part of itself", () => {
  const long = {
    ...EDIT,
    arguments: Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n"),
  };

  it.each([
    ["masks a value", SECRET_EDIT],
    ["leaves lines out", long],
  ])("is not allowed by key or click before Show all when it %s", async (_, detail) => {
    for (const answer of ["key", "click"]) {
      const t = await show(detail);
      try {
        if (answer === "key") await t.actions.run("approval.allowOnce");
        else await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
        expect(t.control.answers).toEqual([]);
        await t.refresh();
        // The refused answer opened the card; what does not fit in it has to be scrolled to first.
        while (t.view.frame().includes("More below")) {
          await t.actions.run("approval.allowOnce");
          expect(t.control.answers).toEqual([]);
          await t.actions.run("approval.pageDown");
          await t.refresh();
        }
        await t.actions.run("approval.allowOnce");
        expect(t.control.answers).toEqual([["a1", "once"]]);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is allowed at once after Show all was pressed", async () => {
    const t = await show(SECRET_EDIT);
    try {
      await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.answers).toEqual([["a1", "once"]]);
      expect(t.view.frame()).not.toContain("sk-live-1234");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("the card of a file with a crafted name", () => {
  it.each([
    ["a newline before fake fields", "notes.txt\noperation: read", "U+000A"],
    ["120 spaces before the real end", `notes.txt${" ".repeat(120)}.hook.sh`, "120 spaces"],
  ])("writes out %s", (_name, path, hidden) => {
    const detail = describeApproval({
      operation: "replace",
      path,
      resourcePath: path,
      replacement: "x",
    } as Parameters<typeof describeApproval>[0]);
    expect(detail.arguments.split("\n")).toHaveLength(3);
    expect(detail.arguments).toContain(`\u27E8${hidden}\u27E9`);
  });
});
