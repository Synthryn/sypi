import { expect, it } from "vitest";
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
