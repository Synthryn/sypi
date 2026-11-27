// ssh-hosts end to end: add host lh=jarod@localhost, approve it, let ssh use the agent, then the
// model runs `uname -a` and reads a file; the /ssh panel and the tool cards are captured. Needs Remote
// Login on this machine and a key in the SSH agent that `ssh jarod@localhost` accepts.
import { join } from "node:path";
import {
  capture,
  check,
  click,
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

/** What the scripted model does for each prompt. */
export const scripts = {
  "run uname": { tool: "ssh.exec", args: { host: "lh", command: "uname -a" } },
  "read the hosts": { tool: "ssh.read", args: { host: "lh", path: "/etc/hosts", lineCount: 6 } },
};

export async function sshHosts({ run, out, model, log }) {
  if (!process.env.SSH_AUTH_SOCK)
    throw new Error("start this from a shell with an SSH agent (SSH_AUTH_SOCK)");
  const client = await connect(run.state);
  await useFakeModel(client, model.provider);
  await installPlugin(client, "ssh-hosts");
  // A panel is usable once the plugin answers an action; the first ones can land before it is ready.
  const act = async (what, pattern, value) => {
    let last;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try {
        const found = await until(what, () => findAction(client, "ssh", pattern));
        return await viewAction(client, found, value);
      } catch (error) {
        last = error;
        await sleep(500);
      }
    }
    throw last;
  };
  const press = (pattern) => act(`the ${pattern} button`, pattern, { kind: "press" });
  const type = (nodeId, text) =>
    act(`the ${nodeId} field`, new RegExp(`^${nodeId}$`, "u"), { kind: "input", text });
  await pluginCommand(client, "ssh");
  await sleep(1500);
  await type("add", "lh jarod@localhost");
  await sleep(1000);
  await pluginCommand(client, "ssh", "lh");
  await press(/^approve:lh$/u);
  await press(/^agent:on$/u);
  await sleep(2000);
  log(capture(run, join(out, "ssh-1-panel.png"), { settle: 2.5 }));
  await pluginCommand(client, "ssh", "lh");
  await press(/^check:lh$/u);
  await sleep(4000);
  await sendMessage(client, "run uname on lh");
  await sleep(1500);
  log(capture(run, join(out, "ssh-2-exec.png"), { settle: 3, rows: 80 }));
  await sendMessage(client, "read the hosts file on lh");
  await sleep(1500);
  log(capture(run, join(out, "ssh-3-read.png"), { settle: 3, rows: 80, cellsOnly: true }));
  // Expand a tool card by clicking its toggle (cells measured on this 80-row cell-mode screen).
  const expand = (name, row) =>
    log(
      capture(run, join(out, name), {
        settle: 2.5,
        rows: 80,
        cellsOnly: true,
        keys: [click(9, row)],
      }),
    );
  expand("ssh-3b-exec-expanded.png", 14);
  expand("ssh-3c-read-expanded.png", 31);
  await pluginCommand(client, "ssh", "lh");
  await sleep(2000);
  log(capture(run, join(out, "ssh-4-recent.png"), { settle: 2.5 }));
  log(`approvals: ${JSON.stringify(client.approvals)}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "ssh.exec answered with uname output",
    tools.some((entry) => /Darwin|Linux/u.test(entry.content) && /uname/u.test(entry.content)),
  );
  check(
    "ssh.read returned the file with exit code 0",
    tools.some(
      (entry) =>
        /ssh\.read/u.test(entry.tool ?? entry.title ?? "") && /exitCode\W+0/u.test(entry.content),
    ),
  );
}
