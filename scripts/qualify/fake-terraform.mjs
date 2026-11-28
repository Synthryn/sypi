// A stand-in for terraform for the terraform scenario: answers from fixtures next to it and from files in
// its working directory, appends every call (workspace, directory, arguments) to <dir>/calls.log as one
// JSON line. `installFakeTerraform(dir)` writes it executable and returns its folder.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify([process.env.TF_WORKSPACE, path.basename(process.cwd()), ...args]) + "\\n");
const here = (name) => fs.existsSync(name);
const out = (text, code = 0) => { process.stdout.write(text); process.exit(code); };
const [verb, second] = args;
if (verb === "plan") {
  const target = args.find((arg) => arg.startsWith("-out=")).slice(5);
  if (here("NOCHANGE")) out("No changes.\\n");
  fs.writeFileSync(target, "fake plan\\n");
  out("Plan: 1 to add, 1 to change, 1 to destroy.\\n", 2);
}
if (verb === "show") out(fs.readFileSync(path.join(dir, "show.json"), "utf8"));
if (verb === "apply") {
  if (!here(args.at(-1))) { process.stderr.write("Error: Failed to load plan file\\n"); process.exit(1); }
  process.stdout.write("aws_instance.web: Modifying...\\n");
  setTimeout(() => out("aws_instance.web: Modifications complete\\nApply complete! Resources: 1 added, 1 changed, 1 destroyed.\\n"), 300);
} else if (verb === "validate") out('{"valid":true,"error_count":0,"warning_count":0,"diagnostics":[]}\\n');
else if (verb === "fmt") {
  if (args.includes("-diff")) out("--- old/main.tf\\n+++ new/main.tf\\n@@ -1 +1 @@\\n-a=1\\n+a = 1\\n");
  out(here("unformatted.txt") ? "main.tf\\n" : "", here("unformatted.txt") ? 3 : 0);
} else if (verb === "state" && second === "list") out("aws_instance.web\\naws_db_instance.main\\n");
else if (verb === "state") out('# aws_db_instance.main:\\nresource "aws_db_instance" "main" {\\n    id       = "db-1"\\n    password = "hunter2-secret"\\n}\\n');
else process.exit(2);
`;

const change = (address, actions, before, after, more = {}) => ({
  address,
  mode: "managed",
  type: address.split(".")[0],
  change: { actions, before, after, ...more },
});
const SHOW = {
  format_version: "1.2",
  resource_changes: [
    change(
      "aws_instance.web",
      ["update"],
      { ami: "ami-1", instance_type: "t3.micro", admin_password: "hunter2-secret" },
      { ami: "ami-2", instance_type: "t3.micro", admin_password: "hunter3-secret" },
    ),
    change(
      "aws_s3_bucket.logs",
      ["create"],
      null,
      { bucket: "logs-1" },
      { after_unknown: { arn: true } },
    ),
    change("aws_db_instance.old", ["delete"], { identifier: "old-db" }, null),
    change(
      "aws_lb.main",
      ["delete", "create"],
      { name: "lb-a" },
      { name: "lb-b" },
      { replace_paths: [["name"]] },
    ),
  ],
  output_changes: {},
};

/** Writes the fake into `dir` and returns the folder to name in the `path` setting. */
export function installFakeTerraform(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "terraform");
  writeFileSync(file, SOURCE);
  chmodSync(file, 0o755);
  writeFileSync(join(dir, "show.json"), JSON.stringify(SHOW));
  return dir;
}
