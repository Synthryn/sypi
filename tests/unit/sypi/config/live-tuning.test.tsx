import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import type { RuntimePolicy } from "../../../../apps/sypi/src/runtime/connect-shared.ts";
import { followRuntimePolicy } from "../../../../apps/sypi/src/runtime/policy.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { LIVE_TUNING_KEYS } from "../../../../packages/runtime/src/live-tuning-keys.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { mountSettings } from "../features/settings/harness.tsx";

const setting = (id: string) => {
  const found = SETTINGS.get(id);
  if (found === undefined) throw new Error(`no setting ${id}`);
  return found;
};

/** Each tuning key the runtime takes while it runs, the setting behind it and a value to change to. */
const live: Record<(typeof LIVE_TUNING_KEYS)[number], readonly [string, unknown, unknown?]> = {
  basePrompt: ["context.basePrompt", "off"],
  maxRunningJobs: ["runtime.maxRunningJobs", 3],
  jobOutputBytes: ["runtime.jobOutputBytes", 8192],
  jobDeadlineMinutes: ["runtime.jobDeadlineMinutes", 5],
  stopJobsWithRun: ["jobs.stopWithRun", false],
  autoDeliverJobs: ["jobs.autoDeliver", false],
  autoBackgroundSeconds: ["jobs.autoBackgroundSeconds", 7],
  jobWatchMaxLines: ["jobs.watchMaxLines", 5],
  jobWatchIntervalSeconds: ["jobs.watchIntervalSeconds", 30],
  skillFolders: ["skills.sources", { ".claude/skills": true }, [".claude/skills"]],
};

/** The settings page over a config that a runtime, here a list of what it was told, follows. */
async function running() {
  const m = await mountSettings();
  const sent: RuntimePolicy[] = [];
  const stop = followRuntimePolicy(
    {
      setPolicy: async (policy) => {
        sent.push(policy);
        return { ok: true };
      },
    },
    m.config,
    createClientStore({ schedule: () => () => undefined }),
    { read: () => [], subscribe: () => () => undefined },
  );
  const titleLine = async (id: string): Promise<string> => {
    await m.open(id);
    const { label } = setting(id).ui;
    return (
      m
        .frame()
        .split("\n")
        .find((line) => line.includes(label)) ?? ""
    );
  };
  return { ...m, sent, stop, titleLine };
}

describe("settings the running runtime takes again", () => {
  it.each(LIVE_TUNING_KEYS)("sends a change of %s without asking for a restart", async (key) => {
    const [id, value, told = value] = live[key];
    const m = await running();
    m.settings.set(setting(id), value, "global");
    expect(m.settings.pendingRestart).toEqual([]);
    await eventually(() => expect(m.sent.at(-1)?.liveTuning[key]).toEqual(told));
    const line = await m.titleLine(id);
    expect(line).toContain(setting(id).ui.label);
    expect(line).not.toContain("restart needed");
    m.stop();
  });

  it("still says so for a limit read when the runtime starts", async () => {
    const m = await running();
    m.settings.set(setting("runtime.waitMaxSeconds"), 900, "global");
    expect(m.settings.pendingRestart).toEqual(["runtime.waitMaxSeconds"]);
    expect(await m.titleLine("runtime.waitMaxSeconds")).toContain("restart needed");
    m.stop();
  });
});
