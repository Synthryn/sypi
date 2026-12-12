import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { write } from "../../../tests/helpers/git-repo.ts";
import { planApp, reply, submitTool, toolResults, type Script } from "./harness.ts";

const PLAN = {
  title: "Rework login",
  steps: [
    { text: "Read the session code", files: ["src/b.txt"] },
    { text: "Change the check", files: ["a.txt"] },
  ],
  risks: ["Sessions drop"],
};
const edit = (id: string, revision = `sha256:${"0".repeat(64)}`) =>
  reply({
    type: "tool_use",
    id,
    name: "edit",
    input: { path: ".env", expectedRevision: revision, replacement: "KEY=2\n" },
  });
/** After approval the agent reads the file and makes the edit it was held from before. */
const carryOn: Script = (raw) => {
  if (!raw.includes("Carry on")) return reply({ type: "text", text: "ok" });
  const since = raw.slice(raw.indexOf("Carry on"));
  const done = toolResults(since);
  const revision = /revision\\":\\"(sha256:[0-9a-f]{64})/u.exec(since)?.[1];
  if (done === 0)
    return reply({ type: "tool_use", id: "read-env", name: "read", input: { path: ".env" } });
  return done === 1 && revision
    ? edit("approved-edit", revision)
    : reply({ type: "text", text: "ok" });
};

/** An agent that tries to edit, reads, submits a plan, then waits; `after` answers any later prompt. */
const planner =
  (after: Script = () => reply({ type: "text", text: "ok" })): Script =>
  (raw, body) => {
    if (raw.includes("Carry on") || !raw.includes("Plan the login change")) return after(raw, body);
    const done = toolResults(raw);
    if (done === 0) return edit("held-edit");
    if (done === 1)
      return reply({ type: "tool_use", id: "look", name: "read", input: { path: "a.txt" } });
    if (done === 2)
      return reply({ type: "tool_use", id: "plan", name: submitTool(body), input: PLAN });
    return reply({ type: "text", text: "Waiting for approval" });
  };

it("plan mode holds edits, takes the plan as a card, and an approved plan is pinned in every request", async () => {
  const app = await planApp(planner(carryOn));
  try {
    write(app.repo.root, ".env", "KEY=1\n");
    expect(await app.command("")).toContain("Phase: planning");
    expect(await app.submit("Plan the login change")).toMatchObject({
      params: { status: "completed" },
    });
    // Research ran; the edit was refused before it could touch the file, and the agent was told why.
    expect(readFileSync(join(app.repo.root, ".env"), "utf8")).toBe("KEY=1\n");
    expect(app.bodies[0]).toContain("Plan mode is on");
    expect(app.bodies.some((body) => body.includes("Plan mode refused your edit .env"))).toBe(true);
    expect(app.bodies.at(-1)).toContain("three");
    // The plan came back as a result card and waits as a panel with the three decisions.
    expect(app.bodies.at(-1)).toContain("Waiting for the user to approve, revise or cancel");
    const waiting = await app.panel();
    expect(waiting).toContain("Phase: review");
    expect(waiting).toContain("2. Change the check");
    expect(waiting).toContain("Sessions drop");
    for (const control of ["approve", "revise", "cancel"]) expect(waiting).toContain(control);

    expect(await app.press("approve")).toContain("Phase: approved");
    expect(await app.submit("Carry on")).toMatchObject({ params: { status: "completed" } });
    // Approved: the edit that was held now runs.
    expect(readFileSync(join(app.repo.root, ".env"), "utf8")).toBe("KEY=2\n");
    const pinned = app.bodies.at(-1) ?? "";
    expect(pinned).toContain("The user approved this plan");
    expect(pinned).toContain("1. Read the session code [files: src/b.txt]");
    expect(pinned).toContain("call the todo tool with op init");
    expect(pinned).not.toContain("Plan mode refused");

    expect(await app.command("cancel")).toContain("Phase: off");
    await app.submit("One more question");
    expect(app.bodies.at(-1)).not.toContain("approved this plan");
  } finally {
    await app.close();
  }
}, 90000);

it("revise sends the plan back with the feedback; cancel leaves plan mode", async () => {
  const app = await planApp(planner());
  try {
    expect(await app.command("")).toContain("Phase: planning");
    expect(await app.command("revise too early")).toContain("no submitted plan");
    await app.submit("Plan the login change");
    expect(await app.press("feedback", { kind: "input", text: "Also cover logout" })).toContain(
      "Also cover logout",
    );
    expect(await app.press("revise")).toContain("Phase: planning");
    await app.submit("Think again");
    expect(app.bodies.at(-1)).toContain("The user sent your plan back: Also cover logout");
    expect(await app.press("cancel")).toContain("Phase: off");
  } finally {
    await app.close();
  }
}, 90000);

it("the agent cannot submit a plan while plan mode is off", async () => {
  const app = await planApp(planner());
  try {
    write(app.repo.root, ".env", "KEY=1\n");
    await app.submit("Plan the login change");
    // Not in plan mode: the edit is not held, and the submit is refused with the reason.
    expect(app.bodies.some((body) => body.includes("Plan mode refused"))).toBe(false);
    expect(app.bodies.at(-1)).toContain("Plan mode is off");
  } finally {
    await app.close();
  }
}, 90000);

it("a held edit does not poison the session: the next message in plan mode runs normally", async () => {
  const app = await planApp(planner());
  try {
    write(app.repo.root, ".env", "KEY=1\n");
    await app.command("");
    expect(await app.submit("Plan the login change")).toMatchObject({
      params: { status: "completed" },
    });
    expect(app.bodies.some((body) => body.includes("Plan mode refused your edit .env"))).toBe(true);
    expect(await app.submit("What did you find?")).toMatchObject({
      params: { status: "completed" },
    });
    expect(app.bodies.at(-1)).toContain("What did you find?");
    expect(readFileSync(join(app.repo.root, ".env"), "utf8")).toBe("KEY=1\n");
  } finally {
    await app.close();
  }
}, 90000);
