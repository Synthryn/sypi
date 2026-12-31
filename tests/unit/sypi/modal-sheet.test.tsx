import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Button } from "../../../apps/sypi/src/ui/button.tsx";
import { ModalSheet } from "../../../apps/sypi/src/features/modal-sheet.tsx";
import { mountKit } from "./ui/testing.tsx";

const settings = { progress: { reduceMotion: true } };

/** Rows of the dialog's title and of its footer, which the sheet holds at its bottom. */
function cardBounds(frame: string): { readonly top: number; readonly bottom: number } {
  const lines = frame.split("\n");
  const top = lines.findIndex((line) => line.includes("Search items"));
  const bottom = lines.findLastIndex((line) => line.includes("Expand"));
  return { top, bottom };
}

function FixedSizeProbe() {
  const [count, setCount] = useState(1);
  return (
    <ModalSheet
      label="Search"
      title="Search items"
      width={60}
      height={14}
      onClose={() => undefined}
      footer={
        <>
          <Button label="Expand" onPress={() => setCount(12)} />
          <Button label="Clear" onPress={() => setCount(0)} />
        </>
      }
    >
      {Array.from({ length: count }, (_, index) => (
        <span key={index}>{`Entry ${index + 1}`}</span>
      ))}
    </ModalSheet>
  );
}

describe("ModalSheet scrim and fixed size", () => {
  it("uses translucent bg-scrim on desktop so background conversation stays visible beside the centered card", async () => {
    const view = (
      <div className="flex flex-col w-full h-full">
        <span>background-conversation-line</span>
        <ModalSheet label="Centered" title="Centered dialog" width={50} onClose={() => undefined}>
          <span>Modal body</span>
        </ModalSheet>
      </div>
    );
    const t = await mountKit(view, settings, { columns: 120, rows: 30 });
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Centered dialog");
      // Translucent bg-scrim lets the dimmed canvas underneath remain visible beside the card.
      expect(frame).toContain("background-conversation-line");
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps opaque bg-canvas on fullscreen narrow/phone sheets", async () => {
    const view = (
      <div className="flex flex-col w-full h-full">
        <span>background-conversation-line</span>
        <ModalSheet label="Phone" title="Phone dialog" width={50} onClose={() => undefined}>
          <span>Modal body</span>
        </ModalSheet>
      </div>
    );
    const t = await mountKit(view, settings, { columns: 45, rows: 30 });
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Phone dialog");
      expect(frame).not.toContain("background-conversation-line");
    } finally {
      await t.view.unmount();
    }
  });

  it("maintains identical dialog bounds when content grows and empties under fixed height", async () => {
    const t = await mountKit(<FixedSizeProbe />, settings, { columns: 120, rows: 30 });
    try {
      const initial = cardBounds(t.view.frame());
      expect(initial.top).toBeGreaterThan(0);
      expect(initial.bottom).toBeGreaterThan(initial.top + 10);

      await t.view.user.press(t.view.getByRole("button", { name: "Expand" }));
      expect(t.view.frame()).toContain("Entry 12");
      expect(cardBounds(t.view.frame())).toEqual(initial);

      await t.view.user.press(t.view.getByRole("button", { name: "Clear" }));
      expect(t.view.frame()).not.toContain("Entry 1");
      expect(cardBounds(t.view.frame())).toEqual(initial);
    } finally {
      await t.view.unmount();
    }
  });
});

function GrowingFooter() {
  const [chosen, setChosen] = useState(false);
  return (
    <ModalSheet
      label="Kits"
      title="Kits"
      width={60}
      onClose={() => undefined}
      footer={
        <div className="flex flex-col">
          <span>Hint line</span>
          {chosen && <Button label="Review one" onPress={() => undefined} />}
        </div>
      }
    >
      {Array.from({ length: 60 }, (_, index) => (
        <span key={index}>{`Entry ${index + 1}`}</span>
      ))}
      <Button label="Choose" onPress={() => setChosen(true)} />
    </ModalSheet>
  );
}

describe("ModalSheet footer that grows", () => {
  it("takes its rows from a full body scrolled to its end", async () => {
    const t = await mountKit(<GrowingFooter />, settings, { columns: 100, rows: 30 });
    try {
      // The focus brings the last row, and with it the end of the body, into view.
      await t.view.user.keyboard("{Tab}");
      expect(t.view.frame()).toContain("Choose");
      await t.view.user.keyboard("{Enter}");
      const lines = t.view.frame().split("\n");
      const at = (words: string): number => lines.findIndex((line) => line.includes(words));
      expect(at("Hint line"), t.view.frame()).toBeGreaterThan(at("Entry 5"));
      expect(at("Review one"), t.view.frame()).toBeGreaterThan(at("Hint line"));
      // All three rows of the button lie above the card's lower edge.
      expect(at("╰──"), t.view.frame()).toBeGreaterThan(at("Review one") + 1);
    } finally {
      await t.view.unmount();
    }
  });
});
