// containers end to end over a fake docker (a shell script with a state file, found through the
// `path` setting): the model lists containers and images, inspects one (environment hidden), reads logs
// and stops a container (the approval names the exact command and asks every call); `/containers`
// shows counts, the table with state glyphs, a chosen container's logs, and a Stop button that shows the
// command and waits for Confirm; the status segment follows the running count.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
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

const FAKE = (state) => `#!/bin/sh
STATE='${state}'
case "$1" in
  ps) while IFS='|' read -r id name image st status ports; do
        if [ "$2" = "-a" ] || [ "$st" = "running" ]; then
          printf '{"ID":"%s","Names":"%s","Image":"%s","State":"%s","Status":"%s","Ports":"%s"}\\n' "$id" "$name" "$image" "$st" "$status" "$ports"
        fi
      done < "$STATE" ;;
  images) echo '{"Repository":"nginx","Tag":"1.27","ID":"3f2a9c1d44aa","Size":"187MB","CreatedSince":"2 weeks ago"}' ;;
  container) echo '[{"Name":"/web","Created":"2026-11-20T09:00:00Z","State":{"Status":"running","ExitCode":0,"Health":{"Status":"healthy"}},"Config":{"Image":"nginx:1.27","Cmd":["nginx","-g","daemon off;"],"Env":["API_KEY=hunter2-secret","MODE=prod"]},"HostConfig":{"RestartPolicy":{"Name":"always"}},"NetworkSettings":{"Ports":{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8080"}]},"Networks":{"bridge":{}}},"Mounts":[{"Source":"/srv/www","Destination":"/usr/share/nginx/html"}]}]' ;;
  logs) echo '10.0.0.4 - "GET / HTTP/1.1" 200 612'; echo '10.0.0.7 - "GET /health HTTP/1.1" 200 2'; echo 'worker: retry 3 failed' >&2 ;;
  stop) shift; for n in "$@"; do sed -i.bak "s/^\\([^|]*|$n|[^|]*|\\)running|Up [^|]*/\\1exited|Exited (0) just now/" "$STATE"; done; rm -f "$STATE.bak"; echo "$@" ;;
  *) echo "fake docker: unsupported $1" >&2; exit 2 ;;
esac
`;
const CONTAINERS = [
  "aaaaaaaaaaaa|web|nginx:1.27|running|Up 2 hours (healthy)|0.0.0.0:8080->80/tcp",
  "bbbbbbbbbbbb|worker|app/worker:3|running|Up 2 hours (unhealthy)|",
  "cccccccccccc|db|postgres:16|running|Up 2 hours|5432/tcp",
  "dddddddddddd|old|busybox|exited|Exited (0) 3 days ago|",
].join("\n");

export const scripts = {
  "list the containers": {
    steps: [{ tool: "containers.list", args: {} }],
    final: "Those are the containers.",
  },
  "list the images": {
    steps: [{ tool: "containers.list", args: { kind: "images" } }],
    final: "Those are the images.",
  },
  "inspect web": {
    steps: [{ tool: "containers.inspect", args: { name: "web" } }],
    final: "That is the web container.",
  },
  "read the web logs": {
    steps: [{ tool: "containers.logs", args: { name: "web", tail: 5 } }],
    final: "That is the end of the log.",
  },
  "stop the db": {
    steps: [{ tool: "containers.act", args: { action: "stop", names: ["db"] } }],
    final: "The db is stopped.",
  },
};

/** The newest /containers panel (or status segment) as one JSON string. */
async function view({ plugins }, viewId) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId,
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function containers({ run, out, model, log }) {
  const bin = join(run.workspace, "bin");
  mkdirSync(bin, { recursive: true });
  const state = join(run.workspace, "containers.state");
  writeFileSync(state, `${CONTAINERS}\n`);
  writeFileSync(join(bin, "docker"), FAKE(state));
  chmodSync(join(bin, "docker"), 0o755);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "containers");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-containers",
        packageId: "containers",
        value: { path: [bin], runtime: "docker", statusSegment: true, panelLogLines: 4 },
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

  // connect() answers every plugin approval; this listener only remembers what each one asked for.
  const asked = [];
  peer.onPluginApproval((approval) => asked.push(approval.operation));

  for (const prompt of [
    "list the containers",
    "list the images",
    "inspect web",
    "read the web logs",
    "stop the db",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "containers.list returned every container with its state, the stopped one too",
    result(/"columns":\["name","image","state","status","ports"\]/u) &&
      result(/"busybox"/u) &&
      result(/Up 2 hours \(unhealthy\)/u),
  );
  check("containers.list kind images returned the image table", result(/nginx:1\.27/u));
  check(
    "inspect showed the facts and kept the environment values hidden",
    result(/running \(healthy\)/u) && result(/MODE=\[hidden\]/u) && !result(/hunter2-secret/u),
  );
  check(
    "logs came back with stdout and stderr together",
    result(/GET \/health/u) && result(/retry 3 failed/u),
  );
  check("the stop ran the exact command", result(/"command":"docker stop db"/u));
  check(
    "containers.act asked on its own (every call) and the approval named the containers",
    asked.some((text) => text.includes('"everyCall":true') && text.includes('"db"')),
  );
  check(
    "the status segment followed the stop: 2 running, 1 unhealthy",
    (await view(client, "containers-status")).includes("2 running · 1 unhealthy"),
  );
  shot("containers-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "containers", "");
  const listed = await view(client, "containers");
  check(
    "/containers shows the counts, the table and the picker",
    listed.includes("2 running") &&
      listed.includes("2 stopped") &&
      listed.includes('"kind":"table"') &&
      listed.includes("select:aaaaaaaaaaaa"),
  );
  shot("containers-2-panel.png");

  await viewAction(
    client,
    await until("the web button", () => findAction(client, "containers", /^select:aaaaaaaaaaaa$/u)),
    { kind: "press" },
  );
  await viewAction(
    client,
    await until("the Logs button", () => findAction(client, "containers", /^logs:aaaaaaaaaaaa$/u)),
    { kind: "press" },
  );
  await until("the log in the panel", async () =>
    (await view(client, "containers")).includes("retry 3 failed"),
  );
  shot("containers-3-logs.png");

  await viewAction(
    client,
    await until("the Stop button", () => findAction(client, "containers", /^stop:aaaaaaaaaaaa$/u)),
    { kind: "press" },
  );
  await until("the command to confirm", async () =>
    (await view(client, "containers")).includes("docker stop web"),
  );
  check(
    "the panel waits: web still runs until Confirm",
    (await view(client, "containers")).includes("Up 2 hours (healthy)"),
  );
  shot("containers-4-confirm.png");
  await viewAction(
    client,
    await until("Confirm", () => findAction(client, "containers", /^confirm$/u)),
    { kind: "press" },
  );
  await until("web stopped", async () =>
    (await view(client, "containers")).includes("stop web: done."),
  );
  check(
    "after Confirm the panel shows web exited and the status segment 1 running",
    (await view(client, "containers")).includes("1 running") &&
      (await view(client, "containers-status")).includes("1 running · 1 unhealthy"),
  );
  shot("containers-5-after.png");
}
