import { vi } from "vitest";
import type { ControlResult } from "../../runtime/control.ts";
import type { RuntimeEntry } from "../../runtime/adapter.ts";
import {
  createSubagentSource,
  type SubagentCall,
  type SubagentView,
} from "../../runtime/subagents.ts";
import { statusline } from "../statusline/index.tsx";
import { mountFeature } from "../testing.tsx";
import { subagentsFeature } from "./index.ts";

export const NOW = Date.parse("2026-11-22T12:00:00Z");

export const agent = (over: Partial<SubagentView> = {}): SubagentView => ({
  id: "run-1",
  name: "Reviewer",
  model: "fast-model",
  state: "running",
  startedAt: NOW - 65_000,
  endedAt: undefined,
  intent: "Reading the diff",
  served: undefined,
  transcript: [],
  ...over,
});

export const said = (id: string, content: string): RuntimeEntry => ({
  id,
  kind: "assistant",
  status: "completed",
  content,
});

export const readCall = (id: string, path: string): RuntimeEntry => ({
  id,
  kind: "tool",
  status: "completed",
  tool: "read",
  input: JSON.stringify({ path }),
  title: `read ${path}`,
  content: "file text",
});

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

export async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const calls: [string, string][] = [];
  let reply: ControlResult = { ok: true };
  const call: SubagentCall = (method, params) => {
    calls.push([method, params.childRunId]);
    return Promise.resolve(reply);
  };
  const source = createSubagentSource(call);
  const { feature, subagents } = subagentsFeature({ source });
  mounted = await mountFeature(feature, ["sidebar.right", "session.dock", "statusline"], {
    settings,
    columns: 120,
  });
  statusline.install({ ...mounted });
  await mounted.settle();
  const set = async (...agents: SubagentView[]) => {
    source.agents.set(agents);
    await mounted?.settle();
  };
  return {
    ...mounted,
    source,
    subagents,
    calls,
    set,
    failWith: (reason: string) => (reply = { ok: false, reason }),
    frame: () => mounted?.view.frame() ?? "",
  };
}

export async function unmount(): Promise<void> {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
}
