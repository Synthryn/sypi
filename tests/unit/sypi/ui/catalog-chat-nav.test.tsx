import { describe, expect, it } from "vitest";
import {
  ContextGauge,
  Kbd,
  List,
  ListItem,
  Output,
  Spinner,
  StatusDot,
  TONE_EDGE,
  TONE_FILL,
  TONE_SOFT,
  TONE_TEXT,
  Thinking,
  contextGaugeTone,
} from "../../../../apps/sypi/src/ui/index.ts";
import { mountKit } from "./testing.tsx";

describe("Output", () => {
  it("collapses outputs longer than 8 lines behind Show more and toggles expansion", async () => {
    const lines = Array.from({ length: 12 }, (_, idx) => `line-${idx + 1}`);
    const t = await mountKit(<Output lines={lines} testId="cmd-out" />);
    try {
      const collapsed = t.view.frame();
      expect(collapsed).toContain("line-1");
      expect(collapsed).toContain("line-8");
      expect(collapsed).not.toContain("line-9");
      expect(collapsed).not.toContain("line-12");
      expect(collapsed).toContain("Show more (4 more)");

      await t.view.user.press(t.view.getByRole("button", { name: "Show more (4 more)" }));
      const expanded = t.view.frame();
      expect(expanded).toContain("line-9");
      expect(expanded).toContain("line-12");
      expect(expanded).toContain("Show less");

      await t.view.user.press(t.view.getByRole("button", { name: "Show less" }));
      expect(t.view.frame()).not.toContain("line-12");
    } finally {
      await t.view.unmount();
    }
  });

  it("shows short outputs without a collapse toggle", async () => {
    const t = await mountKit(<Output lines={["ok-1", "ok-2", "ok-3"]} />);
    try {
      const frame = t.view.frame();
      expect(frame).toContain("ok-1");
      expect(frame).toContain("ok-3");
      expect(frame).not.toContain("Show more");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("Thinking", () => {
  it("shows duration label and toggles reasoning content on press", async () => {
    const t = await mountKit(
      <Thinking secs={4}>Checked parser edge cases before editing.</Thinking>,
      { progress: { reduceMotion: true } },
    );
    try {
      const folded = t.view.frame();
      expect(folded).toContain("Thought for 4s");
      expect(folded).not.toContain("Checked parser edge cases");

      await t.view.user.press(t.view.getByRole("button", { name: "Thought for 4s" }));
      expect(t.view.frame()).toContain("Checked parser edge cases before editing.");

      await t.view.user.press(t.view.getByRole("button", { name: "Thought for 4s" }));
      expect(t.view.frame()).not.toContain("Checked parser edge cases");
    } finally {
      await t.view.unmount();
    }
  });

  it("displays live Thinking label while streaming", async () => {
    const t = await mountKit(<Thinking live>Drafting approach…</Thinking>, {
      progress: { reduceMotion: true },
    });
    try {
      expect(t.view.frame()).toContain("Thinking…");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("ContextGauge", () => {
  it("maps percentage thresholds to muted, warning, and danger tones", () => {
    expect(contextGaugeTone(42)).toBe("muted");
    expect(contextGaugeTone(80)).toBe("warning");
    expect(contextGaugeTone(89)).toBe("warning");
    expect(contextGaugeTone(90)).toBe("danger");
    expect(contextGaugeTone(100)).toBe("danger");
  });

  it("renders percentage readout and invokes press callback when clicked", async () => {
    let opened = 0;
    const t = await mountKit(
      <ContextGauge
        pct={84}
        onPress={() => {
          opened += 1;
        }}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("ctx 84%");
      await t.view.user.press(t.view.getByRole("button", { name: "Context window 84%" }));
      expect(opened).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("ListItem and Tone mapping", () => {
  it("aliases error/danger and muted/neutral tone tokens consistently", () => {
    expect(TONE_TEXT.error).toBe(TONE_TEXT.danger);
    expect(TONE_FILL.error).toBe(TONE_FILL.danger);
    expect(TONE_SOFT.error).toBe(TONE_SOFT.danger);
    expect(TONE_EDGE.error).toBe(TONE_EDGE.danger);
    expect(TONE_TEXT.muted).toBe(TONE_TEXT.neutral);
    expect(TONE_FILL.muted).toBe(TONE_FILL.neutral);
    expect(TONE_EDGE.muted).toBe(TONE_EDGE.neutral);
  });

  it("draws filled selection highlight on selected ListItem and invokes onPress", async () => {
    const caps = /[\u2590\u258c\ue0b6\ue0b4]/u;
    const chosen: string[] = [];
    const t = await mountKit(
      <List box>
        <ListItem
          icon="session"
          title="Active session"
          shortcut="Enter"
          selected
          onPress={() => chosen.push("active")}
        />
        <ListItem icon="settings" title="Preferences" onPress={() => chosen.push("prefs")} />
      </List>,
    );
    try {
      const rows = t.view.frame().split("\n");
      const activeRow = rows.find((row) => row.includes("Active session")) ?? "";
      const prefsRow = rows.find((row) => row.includes("Preferences")) ?? "";
      expect(activeRow).toMatch(caps);
      expect(prefsRow).not.toMatch(caps);

      await t.view.user.press(t.view.getByRole("button", { name: "Preferences" }));
      expect(chosen).toEqual(["prefs"]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("Kbd, Spinner, and StatusDot", () => {
  it("formats chord strings through shortcut formatting and uses ASCII fallbacks when enabled", async () => {
    const t = await mountKit(
      <div className="flex flex-row gap-2">
        <Kbd>ctrl+k</Kbd>
        <Spinner tone="accent" />
        <StatusDot tone="success" label="Online" />
      </div>,
      { appearance: { ascii: true }, progress: { reduceMotion: true } },
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Ctrl+K");
      expect(frame).toContain("|");
      expect(frame).toContain("*");
    } finally {
      await t.view.unmount();
    }
  });
});
