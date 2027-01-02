import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { EDIT, mount, said, type Mounted } from "./harness.tsx";

const PATH = "src/features/approvals/some-file.ts";
const COVERS = `every later edit of ${PATH}, whatever is in it`;
const before = Array.from({ length: 40 }, (_, at) => `line ${at}\n`);
const after = before.map((line, at) => (at === 2 || at === 30 ? `NEW ${at}\n` : line));
const diff = changePreview(PATH, before.join(""), after.join(""));
if (diff === undefined) throw new Error("no change");
const TWO: ApprovalDetail = { ...EDIT, diff, covers: COVERS };

const height = (t: Mounted) => t.approvals.scrollBox.current?.getScroll()?.extent.height;
const covered = (t: Mounted): boolean => said(t).includes("whateverisinit");
const down = async (t: Mounted, seen = (): void => undefined): Promise<void> => {
  for (let step = 0; step < 60; step++) {
    await t.actions.run("approval.scrollDown");
    await t.refresh();
    seen();
  }
};
const always = async (t: Mounted, way: string): Promise<void> => {
  if (way === "key") await t.actions.run("approval.allowAlways");
  else await t.view.user.press(t.view.getByRole("button", { name: /^Always allow/u }));
  await t.refresh();
};

describe.each(["key", "button"])("an edit whose review was read to its end", (way) => {
  it.each(["Escape", "button"])(
    `is not always allowed by ${way} from the whole change before what that covers was on screen (back by %s)`,
    async (back) => {
      const t = await mount({}, 24, 80);
      try {
        await t.ask("a1", TWO);
        expect(t.view.frame()).toContain("Change 1 of 2");
        await down(t);
        const review = height(t);
        if (back === "Escape") await t.view.user.keyboard("{Escape}");
        else await t.view.user.press(t.view.getByRole("button", { name: "Review as a whole" }));
        await t.refresh();
        // As tall as the other one, so nothing about the size of the card tells them apart.
        expect(height(t)).toBe(review);
        let seen = covered(t);
        await always(t, way);
        expect(t.control.answers).toEqual([]);
        await down(t);
        for (let step = 0; step < 60 && !seen; step++) {
          await t.actions.run("approval.scrollUp");
          await t.refresh();
          seen = covered(t);
        }
        expect(seen).toBe(true);
        await down(t);
        await always(t, way);
        expect(t.control.answers).toEqual([["a1", "always"]]);
      } finally {
        await t.view.unmount();
      }
    },
  );
});

it("is read again when the settings change what stands on the card", async () => {
  const t = await mount({ approvals: { reviewEnabled: false } }, 24, 80);
  try {
    await t.ask("a1", TWO);
    await down(t);
    const tall = height(t);
    t.config.set(
      testConfig({
        approvals: { reviewEnabled: false, always: "Keep allowing" },
        ask: { permissionGuardMillis: 0 },
      }),
    );
    await t.refresh();
    expect(height(t)).toBe(tall);
    await t.actions.run("approval.allowAlways");
    expect(t.control.answers).toEqual([]);
  } finally {
    await t.view.unmount();
  }
});

it("is read again when Show all puts the change in the place of the arguments", async () => {
  let equal = 0;
  for (let count = 2; count <= 8; count++) {
    const t = await mount({ approvals: { showDiff: false } }, 14, 80);
    try {
      const small = changePreview("a.ts", "", "one\ntwo\nthree\n");
      if (small === undefined) throw new Error("no change");
      const args = Array.from({ length: count }, (_, at) => `field${at}: ${at}`).join("\n");
      await t.ask("a1", { ...EDIT, arguments: args, diff: small });
      await down(t);
      const tall = height(t);
      await t.view.user.press(t.view.getByRole("button", { name: "Show all" }));
      await t.refresh();
      if (height(t) !== tall) continue;
      equal++;
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([]);
      await down(t);
      await t.actions.run("approval.allowOnce");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  }
  expect(equal).toBeGreaterThan(0);
});

type Settings = Record<string, Record<string, unknown>>;
const open = createStore(false);
function Sheet() {
  return useStore(open, (value) => value) ? (
    <ModalSheet label="Servers" title="Servers" width={60} onClose={() => open.set(false)}>
      <span>Probe</span>
    </ModalSheet>
  ) : null;
}
const named = async (t: Mounted, name: string): Promise<void> => {
  await t.view.user.press(t.view.getByRole("button", { name }));
  await t.refresh();
};
const toWhole = (t: Mounted) => named(t, "Review as a whole");
const toReview = async (t: Mounted): Promise<void> => {
  await named(t, "More answers");
  await t.view.user.press(t.view.getByRole("menuitem", { name: "Review change by change" }));
  await t.refresh();
};
const uses = (settings: Settings) => async (t: Mounted) => {
  t.config.set(testConfig({ ...settings, ask: { permissionGuardMillis: 0 } }));
  await t.refresh();
};
const sheet = (shown: boolean) => async (t: Mounted) => {
  open.set(shown);
  await t.refresh();
};
const WHOLE = { approvals: { reviewEnabled: false } };
const HIDDEN = { approvals: { showDiff: false, reviewEnabled: false } };
const ARGUMENTS = {
  ...TWO,
  arguments: Array.from({ length: 30 }, (_, at) => `field${at}: ${at}`).join("\n"),
};
const OTHER = changePreview(PATH, before.join(""), after.join("").replace("NEW 2", "OLD 2"));
if (OTHER === undefined) throw new Error("no change");

const CUT = { approvals: { reviewEnabled: false, diffLines: 5 } };
const MINIMAL = { ui: { mode: "minimal" }, ...WHOLE };
const LONG_ARGUMENTS = { ...EDIT, covers: COVERS, arguments: ARGUMENTS.arguments };
const FOLDED = ["Show all", "Show less", "Show all"].map((name) => (t: Mounted) => named(t, name));

/** Each way one request comes to be drawn in another view, each step after the view before was read to its end. */
const SWITCHES: readonly (readonly [
  name: string,
  settings: Settings,
  first: ApprovalDetail | undefined,
  steps: readonly ((t: Mounted, columns: number) => Promise<unknown>)[],
])[] = [
  ["from the review to the whole change", {}, TWO, [toWhole]],
  ["to the whole change, the review and back", {}, TWO, [toWhole, toReview, toWhole]],
  ["by Show all from arguments to the change", HIDDEN, ARGUMENTS, [(t) => named(t, "Show all")]],
  ["by Show all of a cut change, folded and opened again", CUT, TWO, FOLDED],
  ["by Show all of cut arguments, folded and opened again", MINIMAL, LONG_ARGUMENTS, FOLDED],
  ["by details that arrive late", WHOLE, undefined, [(t) => t.ask("a1", TWO)]],
  ["by details that change", WHOLE, TWO, [(t) => t.ask("a1", { ...TWO, diff: OTHER })]],
  ["from Minimal to Full", MINIMAL, TWO, [uses(WHOLE)]],
  ["from Full to Minimal", WHOLE, TWO, [uses(MINIMAL)]],
  ["from the page to an open sheet", WHOLE, TWO, [sheet(true)]],
  ["to an open sheet and back", WHOLE, TWO, [sheet(true), sheet(false)]],
  ["from the review above a sheet to the whole change", {}, TWO, [sheet(true), toWhole]],
  [
    "by a resize between the review and the whole change",
    {},
    TWO,
    [(t) => t.view.user.resize(90, 30), toWhole, (t, columns) => t.view.user.resize(columns, 24)],
  ],
];
const WAYS = [
  ["key", 80],
  ["button", 80],
  ["menu entry", 70],
] as const;

describe.each(SWITCHES)("a request drawn in another view: %s", (_name, settings, first, steps) => {
  it.each(WAYS)(
    "is always allowed by %s only after this view said what that covers",
    async (way, columns) => {
      open.set(false);
      const t = await mount(settings, 24, columns, <Sheet />);
      const answer = async (): Promise<void> => {
        const button = t.view.queryByRole("button", {
          name: way === "button" ? /^Always allow/u : "More answers",
        });
        // Minimal has no buttons, and the review offers this answer by key alone.
        if (way === "key" || button === null) await t.actions.run("approval.allowAlways");
        else await t.view.user.press(button);
        const entry = t.view.queryByRole("menuitem", { name: /^Always allow/u });
        if (entry !== null) await t.view.user.press(entry);
        await t.refresh();
      };
      try {
        if (first === undefined)
          await t.push({ type: "approval.requested", approvalId: "a1", prompt: "a1" });
        else await t.ask("a1", first);
        let seen = false;
        const look = (): void => void (seen ||= covered(t));
        for (const step of steps) {
          await down(t);
          await step(t, columns);
          await t.refresh();
          seen = covered(t);
        }
        for (const scroll of ["scrollDown", "scrollUp", "scrollDown"])
          for (let step = 0; step < 50 && t.control.answers.length === 0; step++) {
            await answer();
            if (t.control.answers.length > 0) break;
            look();
            await t.actions.run(`approval.${scroll}`);
            await t.refresh();
            look();
          }
        expect(t.control.answers).toEqual([["a1", "always"]]);
        expect(seen).toBe(true);
      } finally {
        open.set(false);
        await t.view.unmount();
      }
    },
  );
});
