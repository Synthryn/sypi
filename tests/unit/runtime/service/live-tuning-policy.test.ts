import { expect, it } from "vitest";
import { liveTuningOf } from "../../../../packages/runtime/src/live-tuning-keys.ts";
import { parseTransportPolicy } from "../../../../packages/runtime/src/service/application/transport-policy.ts";

it("takes the live tuning a client sends, and refuses a key a running runtime cannot take again", () => {
  expect(
    parseTransportPolicy({
      liveTuning: { basePrompt: "off", maxRunningJobs: 3, jobDeadlineMinutes: 10 },
    }),
  ).toMatchObject({ liveTuning: { basePrompt: "off", maxRunningJobs: 3 } });
  expect(parseTransportPolicy({ liveTuning: { deniedPaths: ["/x"] } })).toBe("invalid live tuning");
  expect(parseTransportPolicy({ liveTuning: { maxRunningJobs: 0 } })).toBe("invalid live tuning");
});

it("sends the ticked skill folders along, also when none is ticked any more", () => {
  for (const skillFolders of [[".claude/skills"], []]) {
    const liveTuning = liveTuningOf({ skillFolders, deniedPaths: ["/x"] });
    expect(parseTransportPolicy({ liveTuning })).toMatchObject({ liveTuning: { skillFolders } });
  }
});
