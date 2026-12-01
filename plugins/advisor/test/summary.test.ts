import { expect, it } from "vitest";
import { DEFAULTS, risky, settings } from "../src/config.ts";
import { Recorder, build, clipBytes, redact, task } from "../src/summary.ts";

const ROLES = ["user", "assistant"] as const;
const lines = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    role: ROLES[at % 2] ?? "user",
    text: `message ${at} ${"word ".repeat(200)}`,
  }));

it("keeps the summary inside the byte budget however much material there is", () => {
  const config = settings({ summaryBytes: 3000, recentMessages: 10 });
  const built = build(
    {
      lines: lines(40),
      log: Array.from({ length: 30 }, (_, at) => `command tool ${at} ${"x".repeat(150)}`),
      plan: "plan ".repeat(2000),
      diff: "+changed line\n".repeat(5000),
    },
    config,
  );
  const total = built.sections.reduce((sum, part) => sum + Buffer.byteLength(part), 0);
  expect(total).toBeLessThanOrEqual(3000 + 200);
  expect(built.parts[0]).toMatch(/^\d+ messages$/u);
  expect(built.parts.slice(2)).toEqual(["plan", "diff"]);
  expect(built.sections[0]).toContain("message 39");
  expect(built.sections[0]).not.toContain("message 29");
  expect(built.sections[1]).toContain("tool 29");
  expect(built.sections.join("")).toContain("[cut]");
});

it("never sends credentials to the advisor and keeps multibyte text whole when cutting", () => {
  const sent = redact(
    "key sk-abcdefghijklmnopqrstu and Bearer abcdefghijklmnopqrstuv and password: hunter2 ghp_abcdefghijklmnopqrstu",
  );
  expect(sent).not.toMatch(/abcdefghijklmnop|hunter2/u);
  expect(sent).toContain("password: [redacted]");
  const cut = clipBytes("é".repeat(100), 51);
  expect(cut).toMatch(/^(é)+\n\[cut\]$/u);
  expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(51);
  expect(task("why?", ["## A\nbody"]).length).toBeLessThanOrEqual(15_500);
});

it("flags risky changes by the default and by custom patterns", () => {
  for (const label of [
    "write src/auth/session.ts",
    "edit .env.production",
    "command /bin/rm -rf build",
    "command /usr/bin/git push origin main",
  ])
    expect(risky(DEFAULTS, label), label).toBe(true);
  for (const label of ["read .env", "edit src/view.ts", "command /usr/bin/git status"])
    expect(risky(DEFAULTS, label), label).toBe(false);
  expect(risky(settings({ riskyPatterns: ["^edit .*\\.css$"] }), "edit a.css")).toBe(true);
  expect(risky(settings({ riskyPatterns: ["^edit .*\\.css$"] }), "write .env")).toBe(false);
});

it("refuses settings it cannot honor instead of guessing", () => {
  expect(settings(null)).toBe(DEFAULTS);
  for (const bad of [
    { surprise: 1 },
    { maxConsultsPerTurn: 0 },
    { riskyEdits: "always" },
    { riskyPatterns: ["("] },
    { tokenBudget: "lots" },
    { role: "has space" },
  ])
    expect(() => settings(bad), JSON.stringify(bad)).toThrow(/Invalid advisor settings/u);
});

it("remembers only the newest sessions and runs", () => {
  const recorder = new Recorder();
  for (let session = 0; session < 20; session++) recorder.messages(`s${session}`, lines(1));
  expect(recorder.lines("s0")).toEqual([]);
  expect(recorder.lines("s19")).toHaveLength(1);
  for (let run = 0; run < 12; run++) recorder.tool("s19", `r${run}`, `read f${run}`);
  expect(recorder.latest("s19")?.log).toEqual(["read f11"]);
  expect(recorder.run("s19", "r0").toolCalls).toBe(0);
});
