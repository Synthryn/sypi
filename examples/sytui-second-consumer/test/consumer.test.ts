import { describe, expect, it } from "vitest";

import {
  createDashboardApp,
  diagnoseFixture,
  exerciseLifecycle,
  exerciseRecovery,
  replayFixture,
} from "../src/index.ts";

function requireSuccess<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("expected a successful result");
  return result.value;
}

function requireFailure<Error>(result: { readonly ok: boolean; readonly error?: Error }): Error {
  if (result.ok || result.error === undefined) throw new Error("expected a typed failure");
  return result.error;
}

describe("independent SyTUI second consumer", () => {
  it("renders a browser-familiar shell from public primitives", () => {
    const app = createDashboardApp();
    const wide = requireSuccess(app.render({ columns: 100, rows: 40 }));

    expect(wide.primitives.map((primitive) => primitive.kind)).toEqual([
      "navbar",
      "sidebar",
      "panel",
      "dialog",
      "tabs",
      "table",
      "chart",
      "list",
      "editor",
    ]);
    expect(wide.primitives.every((primitive) => primitive.rect.width <= 100)).toBe(true);
    expect(wide.accessibilityView.lines.length).toBeGreaterThan(0);
  });

  it("switches every structural surface to its narrow alternative", () => {
    const app = createDashboardApp();
    const narrow = requireSuccess(app.render({ columns: 20, rows: 120 }));
    const variants = new Map(
      narrow.primitives.map((primitive) => [primitive.kind, primitive.variant]),
    );

    expect(variants.get("navbar")).toBe("command-strip");
    expect(variants.get("sidebar")).toBe("drawer");
    expect(variants.get("panel")).toBe("stacked-panel");
    expect(variants.get("dialog")).toBe("sheet");
    expect(variants.get("tabs")).toBe("scroll-tabs");
    expect(variants.get("table")).toBe("records");
    expect(variants.get("chart")).toBe("summary");
    expect(variants.get("editor")).toBe("linear-editor");
    expect(narrow.lines.some((line) => line.includes("[enter]"))).toBe(true);
  });

  it("keeps keyboard and pointer input on the same public controller path", () => {
    const app = createDashboardApp();

    expect(app.dispatch("sidebar", { kind: "keyboard", key: "ArrowDown" }).ok).toBe(true);
    expect(app.snapshot().sidebar.activeIndex).toBe(1);
    expect(app.dispatch("sidebar", { kind: "pointer", gesture: "activate", index: 2 }).ok).toBe(
      true,
    );
    expect(app.snapshot().sidebar.activeIndex).toBe(2);

    expect(app.dispatch("tabs", { kind: "keyboard", key: "ArrowDown" }).ok).toBe(true);
    expect(app.snapshot().tabs.activeIndex).toBe(1);
    expect(app.dispatch("tabs", { kind: "pointer", gesture: "activate", index: 2 }).ok).toBe(true);
    expect(app.snapshot().tabs.activeIndex).toBe(2);

    expect(app.dispatch("search", { kind: "command", commandId: "input.focus" }).ok).toBe(true);
    expect(app.dispatch("search", { kind: "keyboard", key: "r" }).ok).toBe(true);
    expect(app.snapshot().search.value).toBe("r");
    expect(app.dispatch("data", { kind: "keyboard", key: "ArrowDown" }).ok).toBe(true);
    expect(app.snapshot().data.offset).toBe(1);
  });

  it("returns typed errors instead of swallowing invalid input", () => {
    const app = createDashboardApp();
    const error = requireFailure(app.dispatch("tabs", { kind: "keyboard", key: "Unbound" }));

    expect(error.code).toBe("controller-invalid-input");
    expect(error.remedy).toContain("public contract");
  });

  it("uses the public memory host recovery path", () => {
    const result = exerciseRecovery();

    const observation = requireSuccess(result);

    expect(observation.failureCode).toBe("SYTUI_WRITER_DESYNCHRONIZED");
    expect(observation.recovered).toBe(true);
    expect(observation.phase).toBe("active");
    expect(observation.recoveryState).toBe("restored");
    expect(observation.terminalText.length).toBeGreaterThan(0);
  });

  it("keeps cancellation and close lifecycle state deterministic", () => {
    const first = requireSuccess(exerciseLifecycle());
    const second = requireSuccess(exerciseLifecycle());

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      cancelledBuildId: "1",
      closeReason: "cancelled",
      phase: "closed",
      queueSize: 0,
      recoveryState: "none",
    });
  });

  it("exposes route and Unicode diagnostics through the public testing API", () => {
    const report = requireSuccess(diagnoseFixture());

    expect(report.status).toBe("healthy");
    expect(report.findings.map((finding) => finding.code)).toEqual([
      "route-evidence-declared",
      "unicode-profile-declared",
    ]);
    expect(report.claims).toHaveLength(2);
    expect(report.artifactHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("replays a local deterministic scenario through the public testing API", () => {
    const first = replayFixture();
    const second = replayFixture();

    const firstResult = requireSuccess(first);
    const secondResult = requireSuccess(second);

    expect(firstResult.outcome).toBe("closed");
    expect(firstResult.outcomeMatches).toBe(true);
    expect(firstResult.events).toEqual(secondResult.events);
    expect(firstResult.finalViewport).toEqual({ columns: 80, rows: 24 });
  });
});
