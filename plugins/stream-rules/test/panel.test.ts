import { expect, it } from "vitest";
import { emptyState } from "../src/engine.ts";
import { nodes } from "../src/panel.ts";
import { settings } from "../src/rules.ts";

const rule = { id: "r", watch: "text", action: "remind", pattern: "TODO" };
const shown = (extra: Record<string, unknown>) =>
  JSON.stringify(nodes(settings({ rules: [{ ...rule, ...extra }] }), emptyState(), "● Watching"));

it("a rule's description replaces its pattern in the panel, and a disabled rule is marked off", () => {
  expect(shown({})).toContain("reply /TODO/ → remind");
  expect(shown({ description: "Reminds about TODOs" })).toContain("Reminds about TODOs");
  expect(shown({ description: "Reminds about TODOs" })).not.toContain("/TODO/");
  expect(shown({ enabled: false })).toContain("○ r · 0 hits");
  expect(shown({})).toContain("● r · 0 hits");
});

it("the last stop and the recent hits appear once there are any", () => {
  const state = emptyState();
  state.stopped = "Rule r stopped this turn";
  state.hits = { r: 2 };
  state.recent = [{ rule: "r", action: "stop", what: "assistant reply" }];
  const text = JSON.stringify(
    nodes(settings({ rules: [{ ...rule, action: "stop" }] }), state, "s"),
  );
  expect(text).toContain("Rule r stopped this turn");
  expect(text).toContain("r → stop: assistant reply");
  expect(text).toContain("r · 2 hits");
  expect(JSON.stringify(nodes(undefined, emptyState(), "s"))).not.toContain("Recent hits");
});
