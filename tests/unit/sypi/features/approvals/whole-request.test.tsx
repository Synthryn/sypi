import { afterEach, describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { EDIT, mount } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mount>>;

/** A plugin's tool call as the runtime describes it, with every answer on offer. */
const tool = (args: string, more: Partial<ApprovalDetail> = {}): ApprovalDetail => ({
  tool: "ssh-hosts.ssh.exec",
  session: true,
  runsTool: true,
  scope: "tool.invoke for ssh-hosts",
  arguments: args,
  ...more,
});

const END = "THE-END";
const lines = (count: number): string =>
  [...Array.from({ length: count - 1 }, (_, at) => `arg${at + 1}: value ${at + 1}`), END].join(
    "\n",
  );
const wraps = (columns: number): string =>
  `host: prod\ntext: ${"word ".repeat(Math.ceil((columns * 4) / 5))}${END}`;

const quick = { approvals: { smoothScroll: false } };
const seesEnd = (t: Mounted): boolean => t.view.frame().includes(END);

/** Answers with keys alone until the request is allowed; true when its end was on screen by then. */
async function allowByKeys(t: Mounted): Promise<boolean> {
  let seen = seesEnd(t);
  for (let step = 0; step < 90; step++) {
    await t.actions.run("approval.allowOnce");
    if (t.control.answers.length > 0) return seen;
    await t.refresh();
    seen ||= seesEnd(t);
    await t.actions.run("approval.scrollDown");
    await t.refresh();
    seen ||= seesEnd(t);
  }
  throw new Error(`never allowed:\n${t.view.frame()}`);
}

describe("a request of any tool", () => {
  for (const rows of [24, 30, 36, 40, 60])
    for (const columns of [100, 160])
      it(`is allowed by keys only after its end was on screen, at ${columns}x${rows}`, async () => {
        for (const args of [...[1, 4, 5, 6, 9, 30].map(lines), wraps(columns)]) {
          const t = await mount(quick, rows, columns);
          try {
            await t.ask("a1", tool(args));
            // Cut or taller than the card, the card says so.
            expect(t.view.frame()).toMatch(/THE-END|Show all|More below/u);
            expect(await allowByKeys(t), args).toBe(true);
            expect(t.control.answers).toEqual([["a1", "once"]]);
          } finally {
            await t.view.unmount();
          }
        }
      });

  it("shows five lines at once in every window from 36 rows, before its buttons grow", async () => {
    for (const rows of [36, 40, 60]) {
      const t = await mount({}, rows, 100);
      try {
        await t.ask("a1", tool(lines(5)));
        expect(seesEnd(t), t.view.frame()).toBe(true);
        for (const label of ["Allow once", "Allow for session", "Always allow", "Deny"])
          expect(t.view.frame()).toContain(label);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is allowed by no button or menu entry while its end is out of sight", async () => {
    // Wide enough for every answer, then so narrow that the menu holds the wider ones.
    for (const columns of [160, 70]) {
      const t = await mount(quick, 30, columns);
      try {
        await t.ask("a1", tool(lines(80)));
        await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
        for (const name of [/Allow once/u, /Allow for session/u, /Always allow/u]) {
          let answer = t.view.queryByRole("button", { name });
          if (answer === null) {
            await t.view.user.press(t.view.getByRole("button", { name: "More answers" }));
            answer = t.view.getByRole("menuitem", { name });
          }
          const shown = t.view.frame();
          await t.view.user.press(answer);
          await t.refresh();
          // The press shows the next rows instead.
          expect(t.view.frame()).not.toBe(shown);
        }
        expect(seesEnd(t)).toBe(false);
        expect(t.control.answers).toEqual([]);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is not read by folding it again", async () => {
    const t = await mount(quick, 40, 100);
    try {
      await t.ask("a1", tool(lines(30)));
      await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
      await t.view.user.press(t.view.getByRole("button", { name: "Show less" }));
      expect(await allowByKeys(t)).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("still has to be read to its end after the window was resized", async () => {
    for (const [from, to] of [
      [160, 100],
      [100, 160],
    ] as const) {
      const t = await mount(quick, from === 160 ? 60 : 24, from);
      try {
        await t.ask("a1", tool(`${"path: a.ts\n".repeat(12)}${wraps(100)}`));
        await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
        await t.view.user.resize(to, to === 160 ? 60 : 24);
        await t.refresh();
        expect(await allowByKeys(t)).toBe(true);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("names in full a tool and a file too long for the title row", async () => {
    const t = await mount({}, 40, 100);
    try {
      const folder = `src/${"deep/".repeat(24)}`;
      const diff = changePreview(`${folder}last.ts`, "a\n", "b\n");
      if (diff === undefined) throw new Error("no change");
      const said = (): string => t.view.frame().replace(/[│\s]+/gu, "");
      await t.ask("a1", { ...EDIT, diff });
      expect(said()).toContain(`${folder}last.ts`);
      await t.resolve("a1");
      const name = `mcp.${"server-".repeat(16)}end.delete`;
      await t.ask("a2", tool("path: x", { tool: name }));
      expect(said()).toContain(name);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a long change", () => {
  it("is allowed only once its last row was on screen", async () => {
    const text = `${Array.from({ length: 40 }, (_, at) => `row ${at}`).join("\n")}\n${END}\n`;
    const diff = changePreview("src/app.ts", "", text);
    if (diff === undefined) throw new Error("no change");
    const t = await mount(quick, 40, 100);
    try {
      await t.ask("a1", { ...EDIT, diff });
      expect(t.view.frame()).toContain("More below");
      expect(await allowByKeys(t)).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("an answer key held down", () => {
  afterEach(() => void vi.useRealTimers());

  it("opens the card and does not answer what it just showed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const t = await mount({ ask: { permissionGuardMillis: 1000 } }, 40, 160);
    try {
      await t.ask("a1", tool(lines(6)));
      await vi.advanceTimersByTimeAsync(1000);
      await t.refresh();
      for (let held = 0; held < 20; held++) {
        await t.actions.run("approval.allowOnce");
        await vi.advanceTimersByTimeAsync(30);
        await t.refresh();
      }
      expect(seesEnd(t)).toBe(true);
      expect(t.control.answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      await t.refresh();
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
