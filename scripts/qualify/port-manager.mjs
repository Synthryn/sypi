// port-manager end to end on the real runtime and the real machine's ports: three node listeners (one
// started from the workspace and stopped from the panel, one started from the workspace and freed by the
// model, one started elsewhere). The model lists the workspace's ports and a filtered full listing, then frees
// a port (the approval asks every call); `/ports` marks the workspace's port, a chosen port offers Open (an
// opener script from the settings records the URL), Copy URL and Stop (the panel shows the signal and waits for
// Confirm); afterwards the process is gone and the panel no longer lists it.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

/** The port the model frees: a script cannot know a free port, so this one is checked before the run. */
const FREE_PORT = 47911;
const OTHER = "pm-elsewhere";
const HOME = "pm-workspace";

export const scripts = {
  "list the workspace ports": {
    steps: [{ tool: "ports.list", args: { workspaceOnly: true, filter: HOME } }],
    final: "Those are this workspace's ports.",
  },
  "list the other ports": {
    steps: [{ tool: "ports.list", args: { filter: OTHER } }],
    final: "That port belongs to another project.",
  },
  "free the port": {
    steps: [{ tool: "ports.free", args: { port: FREE_PORT } }],
    final: "The port is free.",
  },
};

/** A node process in `cwd` that listens on `port` (0: any) on loopback; resolves with its port once it does. */
async function listener(cwd, marker, port = 0) {
  const script = `//${marker}\nconst s=require("net").createServer().listen(${port},"127.0.0.1",()=>console.log(s.address().port));process.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000)`;
  const child = spawn(process.execPath, ["-e", script], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = new Promise((done) => child.once("exit", done));
  const ready = await new Promise((done, fail) => {
    child.stdout.once("data", (chunk) => done(Number(String(chunk).trim())));
    child.once("exit", () => fail(new Error(`the ${marker} listener exited early`)));
  });
  return { child, port: ready, exited };
}

/** The newest /ports panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "ports",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function portManager({ run, out, model, log }) {
  const probe = createServer();
  await new Promise((done, fail) =>
    probe.once("error", fail).listen(FREE_PORT, "127.0.0.1", done),
  ).catch(() => {
    throw new Error(`port ${FREE_PORT} is in use: the scenario needs it free`);
  });
  await new Promise((done) => probe.close(done));

  const bin = join(run.workspace, "bin");
  mkdirSync(bin, { recursive: true });
  const opened = join(run.workspace, "opened.txt");
  writeFileSync(join(bin, "opener"), `#!/bin/sh\necho "$1" >> '${opened}'\n`);
  chmodSync(join(bin, "opener"), 0o755);
  const elsewhere = join(tmpdir(), `pm-qualify-${process.pid}`);
  mkdirSync(elsewhere, { recursive: true });
  const stopAll = [];
  const home = await listener(run.workspace, HOME);
  const freed = await listener(run.workspace, HOME, FREE_PORT);
  const other = await listener(elsewhere, OTHER);
  for (const { child } of [home, freed, other]) stopAll.push(() => child.kill("SIGKILL"));

  try {
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "port-manager");
    const { peer, profileId } = client;
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: "local:sypi-port-manager",
          packageId: "port-manager",
          value: { openCommand: join(bin, "opener"), killGraceSeconds: 2, rowsShown: 30 },
        },
      ],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
    const shot = (name, options = {}) =>
      log(
        capture(run, join(out, name), {
          settle: 3,
          rows: 50,
          cellsOnly: true,
          timeout: 12,
          ...options,
        }),
      );
    const asked = [];
    peer.onPluginApproval((approval) => asked.push(approval.operation));

    for (const prompt of ["list the workspace ports", "list the other ports"])
      await sendMessage(client, `please ${prompt}`);
    let tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
    check(
      "ports.list workspaceOnly returned the workspace's listener with its pid, source and the mark yes",
      tools.some(
        (entry) =>
          entry.content.includes(`"${home.port}"`) &&
          entry.content.includes(`"${home.child.pid}"`) &&
          entry.content.includes('"yes"') &&
          /"source":"(lsof|ss|netstat)"/u.test(entry.content),
      ),
    );
    check(
      "the listener started elsewhere is listed as not from this workspace",
      tools.some(
        (entry) => entry.content.includes(`"${other.port}"`) && entry.content.includes('"no"'),
      ),
    );

    await pluginCommand(client, "ports", HOME);
    let text = await panel(client);
    check(
      "/ports pm-workspace marks the workspace's ports and leaves the other process out",
      text.includes(`● ${home.port}`) &&
        text.includes(`● ${FREE_PORT}`) &&
        !text.includes(`"${other.port}"`),
    );
    shot("port-manager-1-panel.png");

    await viewAction(
      client,
      await until("the ports choice", () => findAction(client, "ports", /^ports$/u)),
      {
        kind: "choice",
        optionId: `tcp:${home.port}:${home.child.pid}`,
      },
    );
    await until("the open button", () => findAction(client, "ports", /^open$/u));
    check(
      "a chosen port offers Open, Copy URL and Stop",
      (await findAction(
        client,
        "ports",
        new RegExp(`^client:copy:http://localhost:${home.port}$`, "u"),
      )) !== undefined && (await findAction(client, "ports", /^stop$/u)) !== undefined,
    );
    await viewAction(client, await findAction(client, "ports", /^open$/u), { kind: "press" });
    await until("the opener to run", () => existsSync(opened));
    check(
      "Open handed http://localhost:PORT to the opener from the settings",
      readFileSync(opened, "utf8").trim() === `http://localhost:${home.port}`,
    );

    await viewAction(client, await findAction(client, "ports", /^stop$/u), { kind: "press" });
    await until("Stop to wait for Confirm", async () => (await panel(client)).includes("SIGTERM"));
    check("the panel waits: the process still runs until Confirm", home.child.exitCode === null);
    shot("port-manager-2-confirm.png");
    await viewAction(
      client,
      await until("Confirm", () => findAction(client, "ports", /^confirm$/u)),
      {
        kind: "press",
      },
    );
    await home.exited;
    await until("the notice", async () => (await panel(client)).includes("stopped with SIGTERM"));
    text = await panel(client);
    check(
      "after Confirm the process ended and the port left the panel",
      home.child.signalCode === null &&
        home.child.exitCode === 0 &&
        !text.includes(`● ${home.port}`),
    );
    shot("port-manager-3-stopped.png");

    await sendMessage(client, "please free the port");
    tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
    check(
      "ports.free stopped the listener and reported the port free",
      tools.some((entry) => entry.content.includes(`Port ${FREE_PORT} is free`)) &&
        freed.child.exitCode === 0,
    );
    check(
      "ports.free asked on its own (every call)",
      asked.some(
        (operation) =>
          operation.includes('"everyCall":true') && operation.includes(String(FREE_PORT)),
      ),
    );
    check("the listener started elsewhere was never touched", other.child.exitCode === null);
  } finally {
    for (const stop of stopAll) stop();
  }
}
