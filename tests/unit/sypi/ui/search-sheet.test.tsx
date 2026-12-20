import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SearchSheet } from "../../../../apps/sypi/src/ui/search-sheet.tsx";
import { mountKit } from "./testing.tsx";

const NAMES = ["Alpha", "Beta", "Gamma"];

function Probe({ onClose, onPick }: { onClose: () => void; onPick: (name: string) => void }) {
  const [query, setQuery] = useState("");
  const shown = NAMES.filter((name) => name.toLowerCase().includes(query.toLowerCase()));
  return (
    <SearchSheet
      label="Pick"
      title="Pick one"
      width={50}
      height={16}
      onClose={onClose}
      search={{
        label: "Pick",
        placeholder: "Find a name",
        value: query,
        onChange: setQuery,
        onKeyDown: (event) => {
          if (event.key === "Enter" && shown[0] !== undefined) onPick(shown[0]);
        },
        onEscape: onClose,
      }}
    >
      {shown.map((name) => (
        <span key={name}>{name}</span>
      ))}
    </SearchSheet>
  );
}

describe("SearchSheet", () => {
  it("shows the field under the title, filters as you type, Enter picks, Escape closes", async () => {
    const picked: string[] = [];
    let closed = 0;
    const t = await mountKit(
      <Probe onClose={() => (closed += 1)} onPick={(name) => picked.push(name)} />,
      { progress: { reduceMotion: true } },
      { columns: 120, rows: 30 },
    );
    try {
      const lines = t.view.frame().split("\n");
      const title = lines.findIndex((line) => line.includes("Pick one"));
      const field = lines.findIndex((line) => line.includes("Find a name"));
      const first = lines.findIndex((line) => line.includes("Alpha"));
      expect(title).toBeGreaterThanOrEqual(0);
      expect(field).toBeGreaterThan(title);
      expect(first).toBeGreaterThan(field);
      expect(t.view.frame()).toContain("Gamma");

      await t.view.user.keyboard("bet");
      expect(t.view.frame()).toContain("Beta");
      expect(t.view.frame()).not.toContain("Gamma");

      await t.view.user.keyboard("{Enter}");
      expect(picked).toEqual(["Beta"]);

      await t.view.user.keyboard("{Escape}");
      expect(closed).toBeGreaterThan(0);
    } finally {
      await t.view.unmount();
    }
  });
});
