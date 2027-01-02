import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger.ts";
import { notices, rig, scopeOf, statusText, statusTone } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));

const refused = async (box: ReturnType<typeof rig>, session?: string) => {
  const out = await box.guard.hook("occ", box.request(session));
  return out.status === "refused" ? out.message : undefined;
};

it("warns once per threshold and refuses the next request once the limit is reached", async () => {
  const box = make({ sessionLimit: 10 });
  await box.usage({ costUsd: 7 });
  expect(notices(box)).toHaveLength(0);
  await box.usage({ costUsd: 1.5 });
  expect(notices(box).map((n) => n.severity)).toEqual(["warning"]);
  expect(notices(box)[0]?.text).toContain("85% of the session spend limit");
  await box.usage({ costUsd: 1 });
  expect(notices(box)).toHaveLength(2);
  expect(notices(box)[1]?.text).toContain("95%");
  expect(await refused(box)).toBeUndefined();
  await box.usage({ costUsd: 0.5 });
  expect(notices(box).at(-1)?.severity).toBe("error");
  const message = await refused(box);
  expect(message).toContain("session spend limit is reached ($10.00 of $10.00)");
  expect(message?.slice(0, 200)).toContain("nothing was sent");
  expect(message?.slice(0, 200)).toContain("/budget raise");
});

it("counts a redelivered usage event once", async () => {
  const box = make({ sessionLimit: 10 });
  await box.usage({ costUsd: 6, id: "same" });
  await box.usage({ costUsd: 6, id: "same" });
  expect(box.ledger.session("session-1").usd).toBe(6);
  expect(await refused(box)).toBeUndefined();
});

it("the warning thresholds are a setting", async () => {
  const box = make({ sessionLimit: 10, warnThresholds: [50] });
  await box.usage({ costUsd: 5 });
  expect(notices(box)[0]?.text).toContain("50% of the session spend limit");
  const quiet = make({ sessionLimit: 10, warnThresholds: [], notify: false });
  await quiet.usage({ costUsd: 9.9 });
  expect(notices(quiet)).toHaveLength(0);
});

it("a token limit stops the session even with no prices", async () => {
  const box = make({ sessionTokenLimit: 1000 });
  await box.usage({ input: 700, output: 300, model: "unknown-model" });
  expect(await refused(box)).toContain("token limit is reached (1.0k tok of 1.0k tok)");
  expect(box.ledger.session("session-1").unpriced).toBe(1);
});

it("the hard stop can be turned off: the warning still fires but nothing is refused", async () => {
  const box = make({ sessionLimit: 1, hardStop: false });
  await box.usage({ costUsd: 2 });
  expect(await refused(box)).toBeUndefined();
  expect(notices(box).at(-1)?.severity).toBe("warning");
});

it("a reached limit tells the model to checkpoint, on any quota, and only then", async () => {
  const box = make({ sessionLimit: 10, dailyTokenLimit: 100, hardStop: false });
  const told = async () => {
    const out = await box.guard.hook("occ", { ...box.request(), instructions: ["base"] } as never);
    return out.status === "replaced" ? out.value.instructions : undefined;
  };
  await box.usage({ costUsd: 5 });
  expect(await told()).toBeUndefined();
  await box.usage({ input: 150, output: 0, costUsd: 0 });
  const sent = await told();
  expect(sent?.[0]).toBe("base");
  expect(sent).toHaveLength(2);
});

it("a disabled guard counts nothing and refuses nothing", async () => {
  const box = make({ sessionLimit: 1, enabled: false });
  await box.usage({ costUsd: 5 });
  expect(box.ledger.session("session-1").n).toBe(0);
  expect(await refused(box)).toBeUndefined();
});

it("the daily limit spans sessions and rolls over at midnight; the monthly one at month end", async () => {
  const box = make({ dailyLimit: 5, monthlyLimit: 8 });
  await box.usage({ costUsd: 5, session: "a" });
  expect(await refused(box, "b")).toContain("today spend limit");
  box.advance(24 * 3600_000);
  expect(await refused(box, "b")).toBeUndefined();
  await box.usage({ costUsd: 3, session: "b" });
  expect(await refused(box, "b")).toContain("this month spend limit");
  box.advance(31 * 24 * 3600_000);
  expect(await refused(box, "b")).toBeUndefined();
});

it("raising a session lifts its limits only", async () => {
  const box = make({ sessionLimit: 5, dailyLimit: 6, raiseAmount: 3, raiseTokens: 0 });
  await box.usage({ costUsd: 5, session: "a" });
  await box.usage({ costUsd: 0.2, session: "b" });
  expect(await refused(box, "a")).toContain("session spend limit");
  const out = await box.guard.command("occ", scopeOf("a"), "raise");
  expect(out.status).toContain("Raised every limit");
  expect(await refused(box, "a")).toBeUndefined();
  await box.usage({ costUsd: 2, session: "a" });
  expect(await refused(box, "a")).toBeUndefined();
  expect(await refused(box, "b")).toContain("today spend limit");
});

it("limits and the status line are in the display currency", async () => {
  // Settings arrive as host JSON, so a fractional rate is decimal text.
  const box = make({
    sessionLimit: 2,
    currencySymbol: "€",
    currencyRate: "0.5" as unknown as number,
  });
  await box.usage({ costUsd: 2 });
  expect(statusText(box)).toBe("● session €1.00/€2.00 (50%)");
  const after = make({
    sessionLimit: 2,
    currencySymbol: "kr",
    symbolAfter: true,
    currencyDecimals: 0,
    currencyRate: 10,
  });
  await after.usage({ costUsd: 0.1 });
  expect(statusText(after)).toBe("● session 1 kr/2 kr (50%)");
});

it("the status line shows the tightest limit with a glyph per level, or today's spend", async () => {
  const box = make({ sessionLimit: 10, glyphWarn: "!", segmentFormat: "{glyph} {percent}%" });
  await box.usage({ costUsd: 9 });
  expect(statusText(box)).toBe("! 90%");
  const free = make({});
  await free.usage({ costUsd: 1.234 });
  expect(statusText(free)).toBe("today $1.23");
  const off = make({ statusSegment: false, sessionLimit: 10 });
  await off.usage({ costUsd: 9 });
  expect(statusText(off)).toBeUndefined();
});

it("the status segment's tone follows the level, and statusTone turns it off", async () => {
  const box = make({ sessionLimit: 10 });
  await box.usage({ costUsd: 2 });
  expect(statusTone(box)).toBe("neutral");
  await box.usage({ costUsd: 6.5 });
  expect(statusText(box)).toContain("85%");
  expect(statusTone(box)).toBe("warning");
  await box.usage({ costUsd: 2 });
  expect(statusTone(box)).toBe("danger");
  const plain = make({ sessionLimit: 10, statusTone: false });
  await plain.usage({ costUsd: 9.5 });
  expect(statusText(plain)).toContain("95%");
  expect(statusTone(plain)).toBe("neutral");
});

/** A folder where the ledger should be cannot be read as one. */
const unreadable = (directory: string) => mkdirSync(join(directory, "ledger.json"));

describe("a guard that cannot tell whether a limit is reached", () => {
  /** What the runtime shows of a refusal. */
  const shown = async (box: ReturnType<typeof rig>) => (await refused(box))?.slice(0, 200);

  it.each([
    ["an unknown setting", { dailyLimt: 5 }, "dailyLimt"],
    ["a setting of the wrong type", { sessionLimit: true }, "sessionLimit"],
    ["settings that are not an object", "5", "expected an object"],
  ])("refuses with %s, says which and how to get on", async (_what, settings, named) => {
    const box = make();
    box.setSettings(settings);
    const message = await shown(box);
    expect(message).toContain("Nothing was sent");
    expect(message).toContain("/profile");
    expect(message).toContain('"Package cost-guard"');
    expect(message).toContain("/plugins");
    expect(message).toContain(named);
    // The status line is no reason to hold anything back: not with these settings, not when it cannot be drawn.
    expect(await box.guard.hook("occ", box.message())).toEqual({ status: "unchanged" });
    box.setSettings({ sessionLimit: 5 });
    box.refuseDrawing();
    expect(await box.guard.hook("occ", box.message())).toEqual({ status: "unchanged" });
    expect(await refused(box)).toBeUndefined();
  });

  it("refuses while its settings cannot be read, and goes on when they can", async () => {
    const box = make({ sessionLimit: 5 });
    box.setSettings(new Error("deadline-exceeded"));
    const message = await shown(box);
    expect(message).toContain("Nothing was sent");
    expect(message).toContain("/plugins");
    expect(message).toContain("deadline-exceeded");
    box.setSettings({ sessionLimit: 5 });
    expect(await refused(box)).toBeUndefined();
  });

  it("refuses while its ledger cannot be read, and goes on when it can", async () => {
    const box = make({ sessionLimit: 5 }, undefined, unreadable);
    const message = await shown(box);
    expect(message).toContain("Nothing was sent");
    expect(message).toContain("/plugins");
    expect(message).toContain("EISDIR");
    rmSync(box.ledger.file, { recursive: true });
    expect(await refused(box)).toBeUndefined();
  });

  it("lets requests go with an unreadable ledger when no limit can stop them", async () => {
    expect(await refused(make({}, undefined, unreadable))).toBeUndefined();
    const warning = make({ sessionLimit: 5, hardStop: false }, undefined, unreadable);
    expect(await refused(warning)).toBeUndefined();
  });

  it("says once that a damaged ledger was set aside and the count starts again", async () => {
    const box = make({ sessionLimit: 5 }, undefined, (directory) =>
      writeFileSync(join(directory, "ledger.json"), "{not json"),
    );
    const message = await shown(box);
    expect(message).toContain("Nothing was sent");
    expect(message).toContain("Send it again");
    expect(await refused(box)).toBeUndefined();
  });

  it("says it too when another process set the ledger aside and went on with a new one", async () => {
    const box = make({ sessionLimit: 5 });
    await box.usage({ costUsd: 4 });
    writeFileSync(box.ledger.file, "{not json");
    const other = new Ledger(box.directory);
    other.raise("another", 1, 0, 1);
    expect(await shown(box)).toContain("Send it again");
    expect(await refused(box)).toBeUndefined();
  });

  it("says it when its ledger was removed while it ran", async () => {
    const box = make({ sessionLimit: 5 });
    await box.usage({ costUsd: 4 });
    rmSync(box.ledger.file);
    expect(await shown(box)).toContain("Send it again");
    expect(await refused(box)).toBeUndefined();
  });

  it("says it after the process that set the ledger aside ended without a word, and only once", async () => {
    const box = make({ sessionLimit: 5 }, undefined, (directory) => {
      writeFileSync(join(directory, "ledger.json"), "{not json");
      new Ledger(directory).flush();
    });
    expect(await shown(box)).toContain("Send it again");
    expect(await refused(box)).toBeUndefined();
    const later = make({ sessionLimit: 5 }, undefined, (directory) =>
      copyFileSync(box.ledger.file, join(directory, "ledger.json")),
    );
    expect(await refused(later)).toBeUndefined();
  });

  it("stays out of the way when it is switched off, whatever else its settings say", async () => {
    const box = make();
    box.setSettings({ enabled: false, dailyLimt: 5 });
    expect(await refused(box)).toBeUndefined();
    await box.usage({ costUsd: 5 });
    expect(box.ledger.session("session-1").n).toBe(0);
  });

  it("counts a cost that came in while its settings could not be read before the next request", async () => {
    const box = make({ sessionLimit: 5 });
    box.setSettings(new Error("deadline-exceeded"));
    await box.usage({ costUsd: 5 });
    box.setSettings({ sessionLimit: 5 });
    expect(await refused(box)).toContain("session spend limit is reached ($5.00 of $5.00)");
  });
});
