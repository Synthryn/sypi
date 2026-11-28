// A stand-in for kubectl for the kubernetes scenario: answers from fixtures, appends every call's
// arguments to <dir>/calls.log as one JSON line. `installFakeKubectl(dir)` writes it executable.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify(args) + "\\n");
const fixture = (name) => { try { return fs.readFileSync(path.join(dir, "fixtures", name), "utf8"); } catch { return undefined; } };
const [verb, second] = args;
const out = (text, code = 0) => { process.stdout.write(text); process.exit(code); };
if (verb === "config" && second === "current-context") out(fixture("current") ?? "dev\\n");
if (verb === "config" && second === "view") out(fixture("contexts.json"));
if (verb === "get") out(fixture("get-" + second + ".json") ?? '{"items":[]}');
if (verb === "describe") out(fixture("describe.txt"));
if (verb === "logs") out(fixture(args.includes("--previous") ? "logs-previous.txt" : "logs.txt"));
if (verb === "diff") out(fixture("diff.txt"), 1);
out(verb + " ok\\n");
`;

const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const pod = (name, hours, ready, state, restarts) => ({
  metadata: { name, namespace: "shop", creationTimestamp: ago(hours) },
  spec: { nodeName: "node-1", containers: [{ name: "app" }] },
  status: { phase: "Running", containerStatuses: [{ ready, restartCount: restarts, state }] },
});
const FIXTURES = {
  "contexts.json": JSON.stringify({
    "current-context": "dev",
    contexts: [
      { name: "dev", context: { cluster: "dev-cluster", namespace: "shop" } },
      { name: "prod-eu", context: { cluster: "prod-cluster", namespace: "shop" } },
    ],
  }),
  "get-pods.json": JSON.stringify({
    items: [
      pod("web-7d9f-abc", 50, true, { running: {} }, 0),
      pod("worker-5c4d-xyz", 2, false, { waiting: { reason: "CrashLoopBackOff" } }, 7),
    ],
  }),
  "get-namespaces.json": JSON.stringify({
    items: [
      { metadata: { name: "shop", creationTimestamp: ago(900) }, status: { phase: "Active" } },
      {
        metadata: { name: "kube-system", creationTimestamp: ago(900) },
        status: { phase: "Active" },
      },
    ],
  }),
  "describe.txt":
    "Name:         worker-5c4d-xyz\nStatus:       Running\nEvents:\n  Warning  BackOff  Back-off restarting failed container\n",
  "logs.txt": "worker started\n",
  "logs-previous.txt": "panic: out of memory\n",
  "diff.txt":
    "--- apps.v1.Deployment.shop.web\n+++ apps.v1.Deployment.shop.web\n@@ -1,3 +1,3 @@\n-  replicas: 2\n+  replicas: 3\n   image: web:1\n",
};

/** Writes the fake into `dir` and returns its path. */
export function installFakeKubectl(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "fixtures"), { recursive: true });
  const file = join(dir, "kubectl");
  writeFileSync(file, SOURCE);
  chmodSync(file, 0o755);
  for (const [name, body] of Object.entries(FIXTURES))
    writeFileSync(join(dir, "fixtures", name), body);
  return file;
}
