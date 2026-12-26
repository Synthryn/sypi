import {
  existsSync,
  appendFileSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

it("applies the saved plan file as a job whose output streams to the Jobs tray, then spends the plan", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  const result = await on.call("tf.apply", { digest });
  expect(result).toMatchObject({
    type: "apply",
    status: "ok",
    exitCode: 0,
    workspace: "default",
    digest,
    create: 1,
    summary: "Apply complete! Resources: 1 added, 1 changed, 1 destroyed.",
  });
  expect(result.text).toContain("aws_instance.web: Modifying...");
  expect(on.effects.find((effect) => effect.kind === "job.register")).toMatchObject({
    jobId: result.job,
    title: "terraform apply infra (default)",
    stoppable: true,
  });
  expect(on.reports.map((report) => report.append ?? report.status).join("")).toContain(
    "Modifying",
  );
  expect(on.reports.at(-1)).toMatchObject({ jobId: result.job, status: "exited", exitCode: 0 });
  expect(box.applies()).toEqual([
    `ws=default|dir=infra|cli=||apply|-input=false|-no-color|-lock-timeout=10s|${join(box.data, "plans", `${digest}.tfplan`)}|`,
  ]);
  await eventually(() =>
    expect(!readdirSync(join(box.data, "plans")).includes(`${digest}.tfplan`)).toBe(true),
  );
  const again = await on.call("tf.apply", { digest });
  expect(again.refused).toBe(true);
  expect(box.applies()).toHaveLength(1);
});

it("a digest nobody planned, a plan file changed on disk and a plan for another directory are refused", async () => {
  const box = project({ "other/main.tf": "" });
  const on = app(box);
  const digest = await on.planned();
  expect((await on.call("tf.apply", { digest: "0".repeat(32) })).text).toContain("no saved plan");
  expect((await on.call("tf.apply", { digest: "abc" })).refused).toBe(true);
  expect((await on.call("tf.apply", { digest, dir: "other" })).text).toContain("made for infra");
  appendFileSync(join(box.data, "plans", `${digest}.tfplan`), "tampered");
  expect((await on.call("tf.apply", { digest })).text).toContain("changed since it was made");
  expect(box.applies()).toEqual([]);
});

it("a plan record that lost its fields is refused as damaged, and the intact plan still applies", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  const record = join(box.data, "plans", `${digest}.json`);
  const saved = readFileSync(record, "utf8");
  writeFileSync(record, JSON.stringify({ digest }));
  expect((await on.call("tf.apply", { digest })).text).toContain("damaged");
  expect(box.applies()).toEqual([]);
  writeFileSync(record, saved);
  expect(await on.call("tf.apply", { digest })).toMatchObject({ status: "ok" });
});

it("a plan older than planMaxAgeMinutes is refused", async () => {
  const box = project();
  let now = 1_000_000;
  const on = app(box, { planMaxAgeMinutes: 5 }, { now: () => now });
  const digest = await on.planned();
  now += 6 * 60_000;
  expect((await on.call("tf.apply", { digest })).text).toContain("older than planMaxAgeMinutes");
  now = 1_000_000 + 4 * 60_000;
  expect((await on.call("tf.apply", { digest })).status).toBe("ok");
});

it("a protected workspace asks the user, protectedApply never refuses without asking, allow needs nothing", async () => {
  const box = project({ "infra/.terraform/environment": "production\n" });
  const on = app(box);
  const plan = await on.call("tf.plan");
  expect(plan.protected).toBe(true);
  const { digest } = plan;
  const refused = await on.call("tf.apply", { digest });
  expect(refused.refused).toBe(true);
  expect(refused.text).toContain("did not confirm");
  expect(on.asks[0]).toContain("production");
  expect(box.applies()).toEqual([]);

  const never = app(box, { protectedApply: "never" });
  never.answer.yes = true;
  expect((await never.call("tf.apply", { digest })).text).toContain('protectedApply is "never"');
  expect(box.applies()).toEqual([]);

  expect(never.asks).toEqual([]);
  // A flag from the model cannot stand in for the user's answer.
  expect((await on.call("tf.apply", { digest, allowProtected: true })).refused).toBe(true);
  on.answer.yes = true;
  const allowed = await on.call("tf.apply", { digest });
  expect(allowed).toMatchObject({ status: "ok", protected: true, workspace: "production" });
  expect(box.applies()[0]).toMatch(/^ws=production\|/u);
});

it("a protected directory is guarded by its path, and the patterns are settings", async () => {
  const box = project();
  const on = app(box, { dir: "envs/prod" });
  const digest = await on.planned();
  expect((await on.call("tf.apply", { digest })).text).toContain("directory envs/prod");
  const loose = app(box, { dir: "envs/prod", protectedDirs: "", protectedWorkspaces: "" });
  expect((await loose.call("tf.apply", { digest })).status).toBe("ok");
  const custom = app(project({ "stage/main.tf": "" }), { dir: "stage", protectedDirs: "^stage$" });
  expect((await custom.call("tf.plan")).protected).toBe(true);
});

it("a host that refuses the job registration means nothing is started", async () => {
  const box = project();
  const on = app(box, {}, { refuseJobs: true });
  const digest = await on.planned();
  const result = await on.call("tf.apply", { digest });
  expect(result.refused).toBe(true);
  expect(result.text).toContain("not accept the apply as a job");
  expect(box.applies()).toEqual([]);
});

it("a failed apply reports Terraform's error and keeps the plan", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  box.write("infra/APPLYFAIL");
  const result = await on.call("tf.apply", { digest });
  expect(result.status).toBe("failed");
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("Error: boom");
  expect(on.reports.at(-1)).toMatchObject({ status: "exited", exitCode: 1 });
  expect(readdirSync(join(box.data, "plans"))).toContain(`${digest}.tfplan`);
});

it("an apply that outlasts the host's deadline keeps running as a job: one at a time, stoppable in the tray", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  box.write("infra/SLOW");
  const result = await on.call("tf.apply", { digest }, undefined, 3500);
  expect(result.status).toBe("running");
  expect(result.job).not.toBe("");
  expect(result.summary).toContain("Jobs tray");
  // The call may give up before the shell is running: it has logged and is interruptible once ready.
  await eventually(() => expect(existsSync(join(box.root, "infra", "ready"))).toBe(true));
  const second = await on.call("tf.apply", { digest });
  expect(second.text).toContain("already running");
  expect(box.applies()).toHaveLength(1);
  expect(on.jobs.stop(result.job)).toBe(true);
  await eventually(() =>
    expect(on.reports.some((report) => report.status === "cancelled")).toBe(true),
  );
  rmSync(join(box.root, "infra", "SLOW"));
  const third = await on.call("tf.apply", { digest });
  expect(third.status).not.toBe("refused");
});

it("cancelling the call stops waiting but not the apply", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  writeFileSync(join(box.root, "infra", "SLOW"), "");
  const stop = new AbortController();
  const pending = on.call("tf.apply", { digest }, stop.signal);
  // Stop once the slow process is up: a shell still starting it could miss the interrupt.
  await eventually(() => expect(existsSync(join(box.root, "infra", "ready"))).toBe(true));
  expect(box.applies()).toHaveLength(1);
  stop.abort();
  const result = await pending;
  expect(result.status).toBe("running");
  expect(on.jobs.running()).toBe(1);
  on.jobs.stop(result.job);
  await eventually(() => expect(on.jobs.running() === 0).toBe(true));
});

it("the approval card counts what the saved plan changes, without applying or spending it", async () => {
  const box = project();
  const on = app(box);
  const digest = await on.planned();
  expect(await on.preview("tf.apply", { digest })).toMatch(
    /saved for infra \(workspace default\): 1 to create, \d+ to change, \d+ to replace, \d+ to destroy\.$/u,
  );
  expect(await on.preview("tf.apply", { digest: "abc" })).toBeNull();
  expect(box.applies()).toEqual([]);
  expect((await on.call("tf.apply", { digest })).status).toBe("ok");
});
