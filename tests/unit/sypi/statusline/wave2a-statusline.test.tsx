import { afterEach, describe, expect, it } from "vitest";
import { statusline } from "../../../../apps/sypi/src/features/statusline/index.tsx";
import { ACTION_OF } from "../../../../apps/sypi/src/features/statusline/segments.ts";
import { configWith, mountFeature } from "../features/testing.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("Wave 2A statusline routing, StatusDot, overflow chip, and clock", () => {
  it("maps context and tokens segments to context.open rather than status.open", async () => {
    expect(ACTION_OF["context"]).toEqual(["context.open"]);
    expect(ACTION_OF["tokens"]).toEqual(["context.open"]);

    mounted = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "context,tokens", right: "" } },
      columns: 100,
    });
    const ran: string[] = [];
    mounted.actions.register({
      id: "context.open",
      title: "Context viewer",
      run: () => void ran.push("context.open"),
    });
    mounted.actions.register({
      id: "status.open",
      title: "Status",
      run: () => void ran.push("status.open"),
    });
    mounted.slots.register({
      slot: "statusline.segment.context",
      owner: "test:context",
      op: { kind: "add" },
      render: () => "ctx 42%",
    });
    mounted.slots.register({
      slot: "statusline.segment.tokens",
      owner: "test:tokens",
      op: { kind: "replace" },
      render: () => "1.2k tok",
    });
    await mounted.settle();

    await mounted.view.user.press(mounted.view.getByRole("button", { name: "ctx 42%" }));
    await mounted.view.user.press(mounted.view.getByRole("button", { name: "1.2k tok" }));
    expect(ran).toEqual(["context.open", "context.open"]);
  });

  it("renders StatusDot on runtime and run segments with ASCII fallback", async () => {
    mounted = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "runtime", right: "run" } },
      columns: 80,
    });
    expect(mounted.view.frame()).toContain("\u25cf");
    expect(mounted.view.frame()).toContain("idle");

    mounted.config.set(
      configWith({
        statusline: { left: "runtime", right: "run" },
        appearance: { ascii: true, icons: "ascii" },
      }),
    );
    await mounted.settle();
    const asciiFrame = mounted.view.frame();
    expect(asciiFrame).toContain("*");
    expect(asciiFrame).not.toContain("\u25cf");
    expect(asciiFrame).not.toContain("\u2713");
  });

  it("shows the overflow chip when unlisted plugin status segments are clipped on narrow widths", async () => {
    mounted = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "runtime", right: "run", overflowLabel: "+{count} more" } },
      columns: 44,
    });
    mounted.slots.register({
      slot: "statusline.segment.alpha",
      owner: "plugin:alpha",
      op: { kind: "add" },
      render: () => "alpha-status-long",
    });
    mounted.slots.register({
      slot: "statusline.segment.beta",
      owner: "plugin:beta",
      op: { kind: "add" },
      render: () => "beta-status-long",
    });
    await mounted.settle();

    const frame = mounted.view.frame();
    expect(frame).toMatch(/\+[12] more/u);
  });

  it("formats clock as 12-hour h:mm AM/PM by default per R13", async () => {
    mounted = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "clock", right: "" } },
      columns: 60,
    });
    expect(mounted.view.frame()).toMatch(/\b\d{1,2}:\d{2} (AM|PM)\b/u);
  });
});
