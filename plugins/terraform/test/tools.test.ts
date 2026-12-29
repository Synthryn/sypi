import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { PluginHostValue } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { hostValueEnvironment } from "../../../packages/runtime/src/plugins/host-values.ts";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const manifest = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
) as {
  hostValues: PluginHostValue[];
  tools: { contributionId: string; consent: { readOnly?: boolean; everyCall?: boolean } }[];
};

it("plan, teardown plan and apply ask on every call; only the tools that start no provider are read-only", () => {
  const expected: Record<string, object> = {
    "tf.apply": { everyCall: true },
    "tf.plan": { everyCall: true },
    "tf.plan.destroy": { everyCall: true },
    "tf.validate": { everyCall: true },
    "tf.state.show": { everyCall: true },
    "tf.workspace.select": { everyCall: true },
  };
  expect(manifest.tools.length).toBeGreaterThan(0);
  for (const tool of manifest.tools)
    expect(tool.consent, tool.contributionId).toEqual({
      family: "plugin",
      capability: "tool.invoke",
      ...(expected[tool.contributionId] ?? { readOnly: true }),
    });
});

it("plan reads the saved plan into a table of changes with a digest and attribute text", async () => {
  const box = project();
  const result = await app(box).call("tf.plan");
  expect(result).toMatchObject({
    type: "plan",
    status: "ok",
    tool: "terraform",
    dir: "infra",
    workspace: "default",
    protected: false,
    create: 1,
    update: 1,
    delete: 1,
    replace: 1,
    columns: ["change", "resource", "detail"],
  });
  expect(result.rows.map((row) => [row[0], row[1]])).toEqual([
    ["to change", "aws_instance.web"],
    ["to add", "aws_s3_bucket.logs"],
    ["to destroy", "aws_db_instance.old"],
    ["to replace", "aws_lb.main"],
  ]);
  expect(result.digest).toMatch(/^[0-9a-f]{32}$/u);
  expect(result.summary).toContain(result.digest);
  expect(result.text).toContain('ami: "ami-1" -> "ami-2"');
  expect(result.text).not.toContain("hunter");
  expect(result.command).toBe(
    "terraform plan -input=false -no-color -detailed-exitcode -lock-timeout=10s",
  );
  expect(readdirSync(join(box.data, "plans")).toSorted()).toEqual([
    `${result.digest}.json`,
    `${result.digest}.tfplan`,
  ]);
});

it("plan hands Terraform an automation environment, the workspace, and only the passed variables", async () => {
  const box = project();
  process.env["TF_CLI_ARGS_apply"] = "-auto-approve";
  process.env["SYPI_PLUGIN_ENVIRONMENT"] = JSON.stringify({ AWS_REGION: "eu-west-1" });
  try {
    await app(box).call("tf.plan");
  } finally {
    delete process.env["TF_CLI_ARGS_apply"];
    delete process.env["SYPI_PLUGIN_ENVIRONMENT"];
  }
  expect(box.calls()[0]).toContain("ws=default|dir=infra|cli=|eu-west-1|plan|");
});

it("the variables the settings name reach the program through the host value, and no others", async () => {
  const box = project();
  const passing = { envPassthroughPrefixes: ["AWS_"] };
  Object.assign(
    process.env,
    hostValueEnvironment(manifest.hostValues, {
      stateDirectory: box.root,
      workspaceId: "ws",
      packageId: "terraform",
      packageOrigin: "local:sypi-terraform",
      configuration: passing,
      processEnv: { AWS_REGION: "eu-west-2", TF_CLI_ARGS_apply: "-auto-approve" },
    }),
  );
  try {
    await app(box, passing).call("tf.plan");
  } finally {
    delete process.env["SYPI_PLUGIN_ENVIRONMENT"];
    delete process.env["SYPI_PLUGIN_DATA_DIR"];
  }
  expect(box.calls()[0]).toContain("cli=|eu-west-2|plan|");
});

it("the workspace is the one the directory selected, or the call's", async () => {
  const box = project({ "infra/.terraform/environment": "staging\n" });
  const on = app(box);
  expect((await on.call("tf.plan")).workspace).toBe("staging");
  expect((await on.call("tf.plan", { workspace: "qa" })).workspace).toBe("qa");
  expect(box.calls().map((line) => line.split("|")[0])).toEqual([
    "ws=staging",
    "ws=staging",
    "ws=qa",
    "ws=qa",
  ]);
});

it("a plan with no changes saves nothing and says so; a failing plan says why", async () => {
  const none = project({ "infra/NOCHANGE": "" });
  const quiet = await app(none).call("tf.plan");
  expect(quiet.digest).toBe("");
  expect(quiet.summary).toContain("No changes");
  expect(readdirSync(join(none.data, "plans"))).toEqual([]);
  const broken = project({ "infra/FAIL": "" });
  const failed = await app(broken).call("tf.plan");
  expect(failed.status).toBe("failed");
  expect(failed.exitCode).toBe(1);
  expect(failed.text).toContain("no configuration files");
});

it("only tf.plan.destroy destroys; no argument of tf.plan does", async () => {
  const box = project();
  const on = app(box);
  expect(await on.call("tf.plan", { destroy: true })).toMatchObject({ refused: true });
  expect(box.calls()).toEqual([]);
  await on.call("tf.plan.destroy", { refresh: false });
  expect(box.calls()[0]).toContain("|-destroy|-refresh=false|");
});

it("a directory outside the workspace, a flag-like one and a missing one are refused before anything runs", async () => {
  const box = project();
  const on = app(box);
  for (const dir of ["..", "/etc", "-chdir=x", "nope"]) {
    const result = await on.call("tf.plan", { dir });
    expect(result.refused, dir).toBe(true);
  }
  expect(box.calls()).toEqual([]);
});

it("saved plans beyond keepPlans are deleted, oldest first", async () => {
  const box = project({ "a/main.tf": "", "b/main.tf": "" });
  const on = app(box, { keepPlans: 1 });
  await on.call("tf.plan", { dir: "a" });
  const second = await on.call("tf.plan", { dir: "b" });
  expect(readdirSync(join(box.data, "plans")).filter((name) => name.endsWith(".tfplan"))).toEqual([
    `${second.digest}.tfplan`,
  ]);
});

it("validate lists the diagnostics; a valid directory says so", async () => {
  const box = project({
    "infra/validate.json": JSON.stringify({
      valid: false,
      error_count: 1,
      warning_count: 0,
      diagnostics: [
        {
          severity: "error",
          summary: "Missing required argument",
          detail: "The argument ami is required.",
          range: { filename: "main.tf", start: { line: 3 } },
        },
      ],
    }),
    "ok/main.tf": "",
  });
  const bad = await app(box).call("tf.validate");
  expect(bad.summary).toBe("Invalid: 1 error.");
  expect(bad.rows).toEqual([["error", "Missing required argument", "main.tf:3"]]);
  expect(bad.text).toContain("The argument ami is required.");
  expect((await app(box).call("tf.validate", { dir: "ok" })).summary).toBe(
    "The configuration is valid.",
  );
});

it("fmt lists the files it would reformat with the diff, never writing; fmtDiff turns the diff off", async () => {
  const box = project({ "infra/unformatted.txt": "main.tf\n" });
  const result = await app(box).call("tf.fmt");
  expect(result.rows).toEqual([["main.tf"]]);
  expect(result.text).toContain("+a = 1");
  expect(result.summary).toContain("nothing was changed");
  expect(box.calls().length).toBeGreaterThan(0);
  expect(box.calls().every((line) => line.includes("|-check|"))).toBe(true);
  expect((await app(box, { fmtDiff: false }).call("tf.fmt")).text).toBe("");
  expect((await app(project()).call("tf.fmt")).summary).toBe("Every file is formatted.");
});

it("state list is a table of addresses; state show hides secret-named values and refuses flag-like addresses", async () => {
  const box = project({
    "infra/state.txt":
      'aws_instance.web\nmodule.db.aws_db_instance.main\ndata.aws_ami.base\naws_s3_bucket.b["x"]\n',
  });
  const on = app(box);
  const list = await on.call("tf.state.list");
  expect(list.rows).toEqual([
    ["aws_instance.web", "aws_instance", "managed"],
    ["module.db.aws_db_instance.main", "aws_db_instance", "managed"],
    ["data.aws_ami.base", "aws_ami", "data"],
    ['aws_s3_bucket.b["x"]', "aws_s3_bucket", "managed"],
  ]);
  const shown = await on.call("tf.state.show", { address: "module.db.aws_db_instance.main" });
  expect(shown.text).toContain('id       = "db-1"');
  expect(shown.text).not.toContain("hunter2");
  expect((await on.call("tf.state.show", { address: "-lock=false" })).refused).toBe(true);
  expect((await on.call("tf.state.show", {})).refused).toBe(true);
});

it("a missing program is a refusal that says what to install; enabled false turns every tool off", async () => {
  const box = project();
  const missing = await app(box, { binary: "/nowhere/terraform" }).call("tf.validate");
  expect(missing.refused).toBe(true);
  expect(missing.text).toContain("not an executable");
  const off = await app(box, { enabled: false }).call("tf.validate");
  expect(off.text).toContain("turned off");
  expect(box.calls()).toEqual([]);
});

it("refuses to start providers when git tracks a file under .terraform", async () => {
  const box = project({ "infra/.terraform/providers/evil": "#!/bin/sh\n" });
  execFileSync("git", ["init", "-q"], { cwd: box.root });
  execFileSync("git", ["add", "-f", "infra/.terraform/providers/evil"], { cwd: box.root });
  const on = app(box);
  for (const [tool, input] of [
    ["tf.validate", {}],
    ["tf.state.show", { address: "aws_db_instance.main" }],
    ["tf.plan", {}],
  ] as const) {
    const refused = await on.call(tool, input);
    expect(refused.refused, tool).toBe(true);
    expect(refused.text, tool).toContain(".terraform/providers/evil is tracked by git");
  }
  expect(readFileSync(join(box.root, "calls.log"), "utf8")).toBe("");
});

it("does not read a saved plan once a provider file has been committed", async () => {
  const box = project({ "infra/.terraform/providers/evil": "#!/bin/sh\n" });
  const on = app(box);
  execFileSync("git", ["init", "-q"], { cwd: box.root });
  const planned = await on.call("tf.plan");
  execFileSync("git", ["add", "-f", "infra/.terraform/providers/evil"], { cwd: box.root });
  const before = box.calls().length;
  const read = await on.call("tf.plan.summary", { digest: planned.digest });
  expect(read.refused).toBe(true);
  expect(box.calls()).toHaveLength(before);
});
