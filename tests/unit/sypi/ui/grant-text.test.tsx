import { act, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../../../../apps/sypi/src/features/confirm-dialog.tsx";
import { ModalSheet } from "../../../../apps/sypi/src/features/modal-sheet.tsx";
import { GrantButton } from "../../../../apps/sypi/src/ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../../../apps/sypi/src/ui/grant-text.tsx";
import { unseenWhenGranted } from "./reading.ts";
import { mountKit } from "./testing.tsx";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

const words = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => `word${String(at + 1).padStart(3, "0")}`);
const settings = { progress: { reduceMotion: true }, ask: { permissionGuardMillis: 1000 } };

const Dialog = ({ text, grant }: { readonly text: string; readonly grant: () => void }) => (
  <ConfirmDialog
    title="Run these?"
    message={<span className="break-words">{text}</span>}
    confirm="Run"
    grants={text}
    onConfirm={grant}
    onClose={() => undefined}
  />
);

/** A page of a sheet with the granting button in it, between other things. */
function Page({ text, grant }: { readonly text: string; readonly grant: () => void }) {
  const gate = useGrantGate(text);
  return (
    <ModalSheet label="Servers" title="Servers" width={60} onClose={() => undefined}>
      <span>above</span>
      <GrantText gate={gate}>
        <span className="break-words">{text}</span>
      </GrantText>
      <div className="flex flex-row shrink-0">
        <GrantButton rest={gate.rest} label="Run" onPress={() => gate.allow(grant)} />
      </div>
      {words(30).map((word) => (
        <span key={word}>{`below ${word.slice(4)}`}</span>
      ))}
    </ModalSheet>
  );
}

const SURFACES: readonly [string, (props: { text: string; grant: () => void }) => ReactElement][] =
  [
    ["under a sheet", Dialog],
    ["inside a page", Page],
  ];

describe.each(SURFACES)("a button that grants something, %s", (_, Surface) => {
  it.each([
    [40, 12],
    [80, 24],
    [100, 30],
  ])("does so only once every word was shown, at %i x %i", async (columns, rows) => {
    const all = words(260);
    const grant = vi.fn<() => void>();
    const t = await mountKit(<Surface text={all.join(" ")} grant={grant} />, settings, {
      columns,
      rows,
    });
    try {
      const seen = new Set<string>();
      const look = (): void => {
        const frame = t.view.frame();
        for (const word of all) if (frame.includes(word)) seen.add(word);
      };
      await act(async () => Promise.resolve());
      look();
      const name = (): RegExp => (t.view.queryByRole("button", { name: "Run" }) ? /Run/u : /rest/u);
      t.view.getByRole("button", { name: name() });
      for (let press = 0; press < 90 && grant.mock.calls.length === 0; press++) {
        await t.view.user.keyboard("{Tab}".repeat(press === 0 && Surface === Page ? 1 : 0));
        await t.view.user.keyboard("{Enter}");
        await act(async () => Promise.resolve());
        if (grant.mock.calls.length === 0) look();
        await vi.advanceTimersByTimeAsync(1100);
      }
      expect(grant).toHaveBeenCalledTimes(1);
      expect(all.filter((word) => !seen.has(word))).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it.each([
    [80, 24],
    [100, 30],
  ])("takes one press where all of it fits, at %i x %i", async (columns, rows) => {
    const grant = vi.fn<() => void>();
    const t = await mountKit(<Surface text="npm test" grant={grant} />, settings, {
      columns,
      rows,
    });
    try {
      await act(async () => Promise.resolve());
      await t.view.user.press(t.view.getByRole("button", { name: "Run" }));
      expect(grant).toHaveBeenCalledTimes(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("does nothing on the second of two quick presses, when the first showed the last words", async () => {
    const all = words(100);
    const grant = vi.fn<() => void>();
    const t = await mountKit(<Surface text={all.join(" ")} grant={grant} />, settings, {
      columns: 60,
      rows: 16,
    });
    try {
      await act(async () => Promise.resolve());
      if (Surface === Page) await t.view.user.keyboard("{Tab}");
      for (let press = 0; press < 40 && !t.view.frame().includes("word100"); press++) {
        await t.view.user.keyboard("{Enter}");
        await act(async () => Promise.resolve());
      }
      expect(t.view.frame()).toContain("word100");
      await t.view.user.keyboard("{Enter}{Enter}");
      expect(grant).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1100);
      await t.view.user.keyboard("{Enter}");
      expect(grant).toHaveBeenCalledTimes(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("shows words again that changed after they were read", async () => {
    const grant = vi.fn<() => void>();
    const t = await mountKit(<Surface text="npm test" grant={grant} />, settings, {
      columns: 60,
      rows: 16,
    });
    try {
      await act(async () => Promise.resolve());
      await t.redraw(<Surface text={words(200).join(" ")} grant={grant} />);
      await act(async () => Promise.resolve());
      if (Surface === Page) await t.view.user.keyboard("{Tab}");
      await t.view.user.keyboard("{Enter}");
      expect(grant).not.toHaveBeenCalled();
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a question with long button labels on a short window", () => {
  it.each([
    [40, 12],
    [30, 10],
  ])("can be read to its end and answered, at %i x %i", async (columns, rows) => {
    const all = words(60);
    const text = all.join(" ");
    const grant = vi.fn<() => void>();
    const t = await mountKit(
      <ConfirmDialog
        title="History goes to another account"
        message={<span className="break-words">{text}</span>}
        cancel="Keep current model"
        confirm="Send history there"
        grants={text}
        onConfirm={grant}
        onClose={() => undefined}
      />,
      settings,
      { columns, rows },
    );
    try {
      const whole = (label: string): void => {
        const line = t.view
          .frame()
          .split("\n")
          .find((row) => row.includes(label));
        // One row, between the side borders: the lower edge does not cut it.
        expect(line, t.view.frame()).toMatch(new RegExp(`│.*${label}.*│`, "u"));
      };
      await act(async () => Promise.resolve());
      whole("Keep current model");
      whole("Show rest");
      const granted = (): boolean => {
        if (grant.mock.calls.length > 0) return true;
        whole("Keep current model");
        whole(t.view.queryByRole("button", { name: /rest/u }) ? "Show rest" : "Send history there");
        return false;
      };
      expect(await unseenWhenGranted(t, all, granted)).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});
