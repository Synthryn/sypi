import { describe, expect, it } from "vitest";
import {
  activityMessage,
  ActivityService,
  type ActivityDeclaration,
} from "../src/core/tui/activity.ts";

const longIntent = "install the release toolchain and verify the artifact checksum";

function service(now: () => number): ActivityService {
  return new ActivityService(now);
}

describe("ActivityService intent capture", () => {
  it("captures the model intent argument on begin", () => {
    const activities = service(() => 1_000);
    activities.declare("bash", { verb: "running" });
    activities.begin("call-1", "bash", { i: "installing dependencies", command: "npm install" });

    expect(activities.current()).toMatchObject({
      id: "call-1",
      verb: "running",
      intent: "installing dependencies",
    });
  });

  it("keeps the derived subject when no intent argument is present", () => {
    const activities = service(() => 1_000);
    activities.declare("read", {
      verb: "reading",
      subject: (args) => (args as { path?: string }).path ?? "",
    });
    activities.begin("call-1", "read", { path: "src/main.ts" });

    const live = activities.current();
    expect(live?.intent).toBeUndefined();
    expect(live?.subject).toBe("main.ts");
  });

  it("drops blank intents and updates the intent on later args", () => {
    const activities = service(() => 1_000);
    activities.declare("bash", {
      verb: "running",
      subject: (args) => (args as { command?: string }).command ?? "",
    });
    activities.begin("call-1", "bash", { i: "   " });
    expect(activities.current()?.intent).toBeUndefined();

    activities.update("call-1", { i: "running tests", command: "npm test" });
    expect(activities.current()?.intent).toBe("running tests");
  });

  it("counts live calls for the +N suffix", () => {
    const activities = service(() => 1_000);
    activities.declare("bash", { verb: "running" });
    activities.begin("call-1", "bash", { command: "npm install" });
    activities.begin("call-2", "bash", { command: "npm test" });
    activities.begin("call-3", "bash", { command: "npm build" });

    expect(activities.liveCount()).toBe(3);
    activities.end("call-1");
    expect(activities.liveCount()).toBe(2);
  });
});

describe("activityMessage intent rendering", () => {
  const declarations: Record<string, ActivityDeclaration> = {
    bash: { verb: "running", subject: (args) => (args as { command?: string }).command ?? "" },
  };

  function liveActivity(now: number, args: unknown) {
    const activities = service(() => now);
    activities.declare("bash", declarations["bash"]);
    activities.begin("call-1", "bash", args);
    const live = activities.current();
    if (live === undefined) throw new Error("expected live activity");
    return live;
  }

  it("prefers the intent over the derived subject", () => {
    const live = liveActivity(1_000, {
      i: "publishing the release",
      command: "npm publish --tag next",
    });
    expect(activityMessage(live, 80)).toBe("running publishing the release");
  });

  it("uses the derived subject when no intent is present", () => {
    const live = liveActivity(1_000, { command: "npm publish --tag next" });
    expect(activityMessage(live, 80)).toBe("running npm");
  });

  it("falls back to the derived subject when intent is disabled", () => {
    const live = liveActivity(1_000, {
      i: "publishing the release",
      command: "npm publish --tag next",
    });
    expect(activityMessage(live, 80, undefined, { preferIntent: false })).toBe("running npm");
  });

  it("truncates an over-long intent to the subject width", () => {
    const live = liveActivity(1_000, { i: longIntent, command: "npm install" });
    const message = activityMessage(live, 120);
    expect(message).toMatch(/^running install the release/);
    expect(message).not.toContain("checksum");
    expect(message).not.toContain("verify");
  });

  it("appends +N when other calls are live", () => {
    const live = liveActivity(1_000, { i: "installing", command: "npm install" });
    expect(activityMessage(live, 80, undefined, { others: 2 })).toBe("running installing +2");
  });

  it("keeps the elapsed suffix after the intent label", () => {
    const live = liveActivity(1_000, { i: "installing", command: "npm install" });
    expect(activityMessage(live, 80, 65_000, { others: 1 })).toBe("running installing +1 · 1m");
  });
});
