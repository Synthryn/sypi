// Tier 1: one generated smoke check per catalog plugin. Install from the local catalog artifact into a
// fresh home, activate, assert the host started with no error/refusal notice, open every declared
// command and see its view, uninstall clean. RPC level (the runtime and plugin client, no terminal).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REAL_HOME } from "../core/lib/osenv.mjs";
import { findAction, pluginCommand, viewAction } from "../../../scripts/qualify/lib.mjs";
import {
  badNotices,
  catalogEntries,
  installEntry,
  manifestOf,
  snapshotOf,
  sleep,
  startHome,
  until,
} from "./lib.mjs";

/** Words a plugin view or notice only contains when the package itself broke (a "needs setup" view is fine). */
export const CRASH =
  /TypeError|ReferenceError|SyntaxError|RangeError|Unhandled|\bENOENT\b|\bEACCES\b|\[object Object\]|\bundefined\b|\bNaN\b|stack trace|internal error|crashed|at \S+\.(?:js|ts|mjs):\d+/u;

/** Every string a view tree shows, in order. */
export function viewText(node, out = []) {
  if (typeof node === "string") return out;
  if (Array.isArray(node)) for (const item of node) viewText(item, out);
  else if (node !== null && typeof node === "object")
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string" && !["kind", "nodeId", "id", "tone", "icon"].includes(key))
        out.push(value);
      else viewText(value, out);
    }
  return out;
}

/** A workspace a daily-coding plugin finds something in: a git repo with a commit, a package.json, a source file. */
export function seedWorkspace(dir) {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/index.ts"), "export const answer: number = 42;\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "pe", scripts: { test: "true" } }),
  );
  writeFileSync(join(dir, "README.md"), "# pe\n");
  const git = (...args) =>
    spawnSync("git", ["-c", "user.name=pe", "-c", "user.email=pe@example.invalid", ...args], {
      cwd: dir,
    });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
}

/** Invokes a command as the client does and returns the view it presented (undefined: it presented none in time). */
async function openCommand(client, record, n) {
  const before = await snapshotOf(client);
  const seen = new Set(before.viewBindings.map((b) => b.scope.viewRevision));
  await client.plugins.invokePluginCommand({
    attachmentId: "qualify",
    command: { registrationId: record.registrationId, expectedRevision: record.revision },
    profileId: client.profileId,
    expectedConfigRevision: before.snapshot.configRevision,
    submissionId: `pe-${process.pid}-${n}-${Date.now()}`,
    arguments: null,
  });
  const shown = await until(
    "a view",
    async () => {
      const now = await snapshotOf(client);
      return now.viewBindings.find((b) => !seen.has(b.scope.viewRevision)) && now;
    },
    6000,
  ).catch(() => undefined);
  if (shown === undefined) return undefined;
  const fresh = shown.viewBindings.filter((b) => !seen.has(b.scope.viewRevision));
  const views = shown.snapshot.deliveries
    .map(({ delivery }) => delivery)
    .filter(
      (d) =>
        d.kind === "panel" && fresh.some((b) => b.scope.viewRevision === d.view.scope.viewRevision),
    );
  return views.map((d) => ({ id: d.view.scope.viewId, text: viewText(d.view.root).join(" | ") }));
}

/** A private scratch folder for a scenario's fixtures, removed when it ends. */
export function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pe-fixture-"));
  t.onDone(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A 1x1 PNG the fake capture program hands back.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

/** A fake capture program in `dir` and the screenshot settings that use it alone: no real screen grab. */
export function fakeCapture(dir) {
  writeFileSync(join(dir, "shot.png"), PIXEL);
  const fake = join(dir, "gnome-screenshot");
  // Writes the file named after -f, as the real program would.
  writeFileSync(
    fake,
    `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-f" ] && out="$2"; shift; done\n/bin/cp "${join(dir, "shot.png")}" "$out"\n`,
  );
  chmodSync(fake, 0o755);
  return { backend: "gnome-screenshot", path: [dir], systemPath: false };
}

/** Points ssh-hosts at an alternate ssh config (its `configPath` setting, kept in the package's own state). */
export async function sshConfigFixture(client, dir, text = "") {
  const config = join(dir, "ssh_config");
  writeFileSync(config, text);
  await pluginCommand(client, "ssh", "");
  const found = await until("the ssh settings input", () => findAction(client, "ssh", /^set$/u));
  await viewAction(client, found, { kind: "input", text: `configPath ${config}` });
}

/** What a catalog plugin needs so its smoke run reads nothing of the real machine: ssh config, screen. */
async function isolate(t, client, id) {
  if (id === "ssh-hosts") await sshConfigFixture(client, scratch(t));
  if (id === "screenshot") {
    const { peer, profileId } = client;
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-screenshot", packageId: id, value: fakeCapture(scratch(t)) }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  }
}

/** One scenario per catalog entry that has a source in plugins/. */
export function smokeScenarios() {
  return catalogEntries().map((entry) => ({
    id: `smoke.${entry.id}`,
    tier: "smoke",
    plugin: entry.id,
    title: `${entry.id}: install, activate, open every command, uninstall`,
    async run(t) {
      const manifest = manifestOf(entry.id);
      const commands = manifest.commands ?? [];
      const home = await startHome();
      t.onDone(() => home.close());
      seedWorkspace(home.run.workspace);
      const { client } = home;
      const { plugins } = client;

      const installed = await t.step("install from the catalog artifact", () =>
        installEntry(client, entry),
      );
      const pkg = installed.packages.find((p) => p.binding.manifest.identity.id === entry.id);
      t.check(pkg !== undefined, "the installed list does not name the package");
      t.check(pkg.state === "active" && pkg.enabled, `state ${pkg.state}, enabled ${pkg.enabled}`);
      const { origin } = pkg.binding.manifest.identity;

      await t.step("the host starts", async () => {
        if (manifest.entry?.kind === "process")
          await until(
            "the plugin process to report resources",
            async () =>
              (await client.peer.pluginResources?.())?.some((r) => r.packageId === entry.id),
            20000,
          ).catch(() => t.fail("the plugin process never reported memory use (host not running)"));
        await sleep(1000);
        const listed = (await plugins.listPlugins()).packages.find(
          (p) => p.binding.manifest.identity.id === entry.id,
        );
        t.check(listed?.state === "active", `after activation the package is ${listed?.state}`);
        const snapshot = await snapshotOf(client);
        const refused = snapshot.snapshot.records.filter((r) => r.state !== "eligible");
        t.check(
          refused.length === 0,
          `contributions not eligible: ${refused.map((r) => `${r.descriptor.kind}:${r.descriptor.name ?? ""}:${r.state}`).join(", ")}`,
        );
        const notices = badNotices(snapshot);
        t.check(notices.length === 0, `host notices: ${notices.join(" / ")}`);
      });

      await isolate(t, client, entry.id);
      const records = (await snapshotOf(client)).snapshot.records.filter(
        (r) => r.descriptor.kind === "command",
      );
      t.check(
        commands.every((c) => records.some((r) => r.descriptor.name === c.name)),
        `declared commands not registered: ${commands.filter((c) => !records.some((r) => r.descriptor.name === c.name)).map((c) => c.name)}`,
      );
      let n = 0;
      for (const command of commands) {
        await t.step(`/${command.name} opens`, async () => {
          const record = records.find((r) => r.descriptor.name === command.name);
          const views = await openCommand(client, record, ++n);
          if (views === undefined) return t.note(`/${command.name} presented no view`);
          for (const view of views) {
            t.check(
              !CRASH.test(view.text),
              `/${command.name} view "${view.id}" shows a failure: ${view.text.slice(0, 300)}`,
            );
            t.check(
              !view.text.includes(REAL_HOME),
              `/${command.name} view "${view.id}" shows the real home path (HOME is not isolated)`,
            );
            t.note(`/${command.name} -> ${view.id}: ${view.text.slice(0, 90)}`);
          }
        });
      }
      await t.step("no error notice after the commands", async () => {
        const notices = badNotices(await snapshotOf(client));
        t.check(notices.length === 0, `host notices: ${notices.join(" / ")}`);
      });
      if (client.approvals.length > 0)
        t.note(`approvals asked (denied): ${[...new Set(client.approvals)].join(", ")}`);

      await t.step("uninstall", async () => {
        const removed = await plugins.removePlugin(origin, entry.id, "cancel", true);
        t.check(
          removed.status === "removed",
          `removal ${removed.status}: ${removed.remaining.join("; ")}`,
        );
        const left = (await plugins.listPlugins()).packages.filter(
          (p) => p.binding.manifest.identity.id === entry.id,
        );
        t.check(left.length === 0, `still listed after uninstall: ${left.map((p) => p.state)}`);
        const after = await snapshotOf(client);
        t.check(
          !after.snapshot.records.some(
            (r) =>
              r.descriptor.name !== undefined && commands.some((c) => c.name === r.descriptor.name),
          ),
          "its commands are still registered after uninstall",
        );
        t.check(
          !(await client.peer.pluginResources?.())?.some((r) => r.packageId === entry.id),
          "its process is still running after uninstall",
        );
      });
    },
  }));
}
