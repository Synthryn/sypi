import { afterEach, describe, expect, it, vi } from "vitest";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { modalsOpen } from "../../../../../apps/sypi/src/ui/modals-open.ts";
import { mount, type Mounted } from "./harness.tsx";

const paste = (text: string): string => `\u001b[200~${text}\u001b[201~`;

async function mountWatched(
  options: {
    readonly contextMenu?: boolean;
    readonly columns?: number;
    readonly rows?: number;
  } = {},
) {
  const mounted = await mount({}, { images: {}, ...options });
  const left: string[] = [];
  const toasts: string[] = [];
  for (const id of ["app.quit", "app.exit"])
    mounted.context.actions.provide({ id, title: "Quit", run: () => void left.push(id) });
  mounted.context.actions.provide({
    id: "toast.show",
    title: "Toast",
    run: (text) => void toasts.push(text ?? ""),
  });
  mounted.client.switchSession("a");
  await mounted.settle();
  return { ...mounted, left, toasts };
}

const running = (mounted: Mounted): void => {
  mounted.client.push(
    { type: "session.opened", sessionId: "a", seq: 1, title: "A" },
    { type: "run.started", sessionId: "a", seq: 2, runId: "r1" },
  );
  mounted.client.flush();
};

const interrupt = async (mounted: Mounted): Promise<void> => {
  await mounted.actions.run("composer.interrupt");
  await mounted.settle();
};

/** The cell of the first line holding `text`. */
function cell(mounted: Mounted, text: string): { column: number; row: number } {
  const lines = mounted.view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  expect(row).toBeGreaterThanOrEqual(0);
  return { column: lines[row]?.indexOf(text) ?? 0, row };
}

const click = async (mounted: Mounted, at: { column: number; row: number }): Promise<void> => {
  await mounted.view.user.pointer({ ...at, action: "click" });
  await mounted.settle();
};

const openAttachMenu = async (mounted: Mounted): Promise<void> => {
  await click(mounted, cell(mounted, "⊕"));
  expect(mounted.view.frame()).toContain("File or folder");
};

afterEach(() => {
  vi.restoreAllMocks();
  modalsOpen.set(0);
});

describe("Ctrl+C while a turn runs", () => {
  it("stops the turn, stays open, and a second press quits through the question", async () => {
    const mounted = await mountWatched();
    try {
      running(mounted);
      await interrupt(mounted);
      expect(mounted.stops).toEqual([1]);
      expect(mounted.left).toEqual([]);
      expect(mounted.toasts).toEqual(["Turn stopped. Press Ctrl+C again to quit"]);
      await interrupt(mounted);
      expect(mounted.left).toEqual(["app.quit"]);
      expect(mounted.stops).toEqual([1]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("stops again, instead of quitting, once about a second has passed", async () => {
    const mounted = await mountWatched();
    try {
      running(mounted);
      const start = Date.now();
      const clock = vi.spyOn(Date, "now").mockReturnValue(start);
      await interrupt(mounted);
      clock.mockReturnValue(start + 1500);
      await interrupt(mounted);
      expect(mounted.stops).toEqual([1, 1]);
      expect(mounted.left).toEqual([]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("keeps the draft; the next press clears it instead of quitting", async () => {
    const mounted = await mountWatched();
    try {
      running(mounted);
      await mounted.view.user.keyboard("next question");
      await interrupt(mounted);
      expect(mounted.stops).toEqual([1]);
      expect(mounted.view.frame()).toContain("next question");
      await interrupt(mounted);
      expect(mounted.view.frame()).not.toContain("next question");
      expect(mounted.left).toEqual([]);
    } finally {
      await mounted.view.unmount();
    }
  });

  it("only closes the paste menu when one is open", async () => {
    const mounted = await mountWatched();
    try {
      running(mounted);
      await mounted.view.user.keyboard(paste("line\n".repeat(12)));
      expect(mounted.view.frame()).toContain("Insert as text");
      await interrupt(mounted);
      expect(mounted.view.frame()).not.toContain("Insert as text");
      expect(mounted.view.frame()).toContain("Pasted 13 lines");
      expect(mounted.stops).toEqual([]);
      expect(mounted.left).toEqual([]);
    } finally {
      await mounted.view.unmount();
    }
  });
});

describe("the composer box and its menu", () => {
  it("focuses the field on a click one row below the text", async () => {
    const mounted = await mountWatched();
    try {
      const field = cell(mounted, "Message SyPi");
      // Newer SyTUI spends a first Tab on showing the focus ring; a typed key shows it already.
      await mounted.view.user.keyboard("a{Tab}");
      await mounted.view.user.keyboard("lost");
      expect(mounted.view.frame()).not.toContain("lost");
      await click(mounted, { column: field.column, row: field.row + 1 });
      await mounted.view.user.keyboard("found");
      expect(mounted.view.frame()).toContain("found");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("closes the attachment menu on a press outside it", async () => {
    const mounted = await mountWatched();
    try {
      await openAttachMenu(mounted);
      await click(mounted, { column: 2, row: 1 });
      expect(mounted.view.frame()).not.toContain("File or folder");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("closes the attachment menu by a press on its close button, inside a 40x20 screen", async () => {
    const mounted = await mountWatched({ columns: 40, rows: 20 });
    try {
      await openAttachMenu(mounted);
      const close = mounted.view.getByRole("button", { name: "Close" });
      expect(close.row).toBeGreaterThanOrEqual(0);
      expect(close.row).toBeLessThan(20);
      expect(close.column).toBeLessThan(40);
      await mounted.view.user.press(close);
      await mounted.settle();
      expect(mounted.view.frame()).not.toContain("File or folder");
      // Focus is back in the message box: typing lands there.
      await mounted.view.user.keyboard("hello");
      await mounted.settle();
      expect(mounted.view.frame()).toContain("hello");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("still picks a clicked row", async () => {
    const mounted = await mountWatched();
    try {
      await openAttachMenu(mounted);
      await click(mounted, cell(mounted, "File or folder"));
      expect(mounted.view.frame()).not.toContain("File or folder");
      expect(mounted.client.get().ui["a"]?.draft).toBe("@");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("closes the attachment menu when a sheet opens", async () => {
    const mounted = await mountWatched();
    try {
      await openAttachMenu(mounted);
      modalsOpen.set(1);
      await mounted.settle();
      expect(mounted.view.frame()).not.toContain("File or folder");
    } finally {
      await mounted.view.unmount();
    }
  });
});

describe("the message box's context menu", () => {
  it("offers the draft items on a right click, and each changes the draft", async () => {
    const mounted = await mountWatched({ contextMenu: true });
    try {
      await mounted.view.user.keyboard("hello");
      const at = cell(mounted, "hello");
      const pick = async (label: string): Promise<void> => {
        await mounted.view.user.pointer({ ...at, button: "secondary", action: "click" });
        await mounted.settle();
        await click(mounted, cell(mounted, label));
      };
      await pick("New line");
      expect(mounted.client.get().ui["a"]?.draft).toBe("hello\n");
      await pick("Clear draft");
      expect(mounted.client.get().ui["a"]?.draft).toBe("");
    } finally {
      await mounted.view.unmount();
    }
  });

  it("copies and cuts the selected part of the draft, not all of it", async () => {
    const mounted = await mountWatched({ contextMenu: true });
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    try {
      await mounted.view.user.keyboard("cat dog");
      await mounted.view.user.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}");
      const at = cell(mounted, "cat dog");
      const pick = async (label: string): Promise<void> => {
        await mounted.view.user.pointer({ ...at, button: "secondary", action: "click" });
        await mounted.settle();
        await click(mounted, cell(mounted, label));
      };
      await pick("Copy selection");
      expect(copied).toEqual(["dog"]);
      await pick("Cut selection");
      expect(copied).toEqual(["dog", "dog"]);
      expect(mounted.client.get().ui["a"]?.draft).toBe("cat ");
    } finally {
      copySink.current = undefined;
      await mounted.view.unmount();
    }
  });
});
