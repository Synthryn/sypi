import { expect } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { connectIn, profileOf } from "./folder-mcp.fixture.ts";
import { targetOf, type Fixture, type Window } from "./folder-runs.fixture.ts";
import { sessionOf } from "./private-session.fixture.ts";

// A private session at work, with one word in everything of it that holds text.

export const SECRET = "quokka";

/** An MCP server that can put a request to its client. */
export interface AskingServer {
  readonly endpoint: string;
  request: (method: string) => Promise<unknown>;
}

const allow = async (f: Fixture, window: Window) => {
  const target = targetOf(await f.commandAsked());
  await window.rpc("client.command.approval.decide", { target, decision: "allow-once" });
};

/** Follows the queue from now on; what it was then. */
export async function follow(window: Window): Promise<ControlObject> {
  const { epoch, cursor } = await window.rpc("client.queue.snapshot");
  await window.rpc("client.queue.follow", { epoch, cursor });
  return { epoch, cursor };
}

/** Leaves the session `hidden` shows in a run that waits for an answer, with a message behind it. */
export async function atWork(f: Fixture, hidden: Window, server: AskingServer) {
  const session = sessionOf(hidden);
  Object.assign(hidden.opened, await hidden.rpc("client.runtime.open"));
  await hidden.run(`attach: ${SECRET} said`);
  await hidden.run(`write:${SECRET}.txt`);
  await hidden.rpc("client.session.metadata.update", {
    sessionId: session,
    expectedRevision: "0",
    values: { title: `${SECRET} title`, pinned: true, archived: false },
  });
  const fork = { excerptChars: 80, title: `${SECRET} fork` };
  const { sessionId: copy } = await hidden.rpc("client.session.fork", fork);
  const turn = hidden.run(`later:${SECRET}`);
  await allow(f, hidden);
  await turn;
  const jobs = (await hidden.rpc("client.jobs.state"))["jobs"] as ControlObject[];
  await hidden.rpc("client.session.shell", {
    command: `echo ${SECRET}; until [ -e never.go ]; do sleep 0.05; done`,
    addToContext: false,
  });
  await connectIn(hidden, "asking", server.endpoint, "project", "2024-11-05");
  const call = hidden.run(`call:mcp ${SECRET}`);
  const pending = "runtime.mcp.approval.pending";
  await eventually(() => expect(hidden.heard).toContain(pending));
  const approval = JSON.parse(hidden.notices[hidden.heard.indexOf(pending)] as string);
  await hidden.rpc("client.mcp.approval.decide", { approval, decision: "deny" });
  await call;
  await hidden.submit(`run:${SECRET}`);
  const target = targetOf(await f.commandAsked());
  await hidden.submit(`attach: ${SECRET} queued`);
  server.request("roots/list").catch(() => undefined);
  const question = /asks for your workspace folders/u;
  await eventually(() => expect(hidden.notices.join()).toMatch(question));
  const asked = hidden.notices.find((notice) => question.test(notice)) ?? "";
  const queue = await hidden.rpc("client.queue.snapshot");
  const rows = queue["rows"] as ControlObject[];
  const scope = rows.find((row) => row["state"] === "running")?.["scope"] as ControlObject;
  return {
    secret: SECRET,
    session,
    copy: copy as string,
    identity: scope["identity"] as ControlObject,
    submission: scope["submissionId"] as string,
    job: jobs[0]?.["jobId"] as string,
    approval: target["approvalId"] as string,
    question: /askId\W+([\w-]+)/u.exec(asked)?.[1] as string,
    execution: target["execution"] as ControlObject,
    target,
  };
}

/** Saves the servers the MCP methods name: one that answers, one with a header that does not, one with a variable. */
export async function saveServers(window: Window, endpoint: string): Promise<void> {
  const profileId = profileOf(window);
  const transports = {
    remote: { kind: "remote", url: endpoint },
    headed: { kind: "remote", url: "http://127.0.0.1:9/mcp", headers: ["X-Token"] },
    local: { kind: "stdio", command: "/nowhere/server", argv: [], env: ["TOKEN"] },
  };
  for (const [id, transport] of Object.entries(transports)) {
    const { revision } = await window.rpc("client.mcp.settings.get", { profileId });
    const server = { id, name: id, enabled: true, transport };
    const saved = { profileId, scope: "profile", expectedRevision: revision, server };
    await window.rpc("client.mcp.settings.set", saved);
  }
  Object.assign(window.opened, await window.rpc("client.runtime.open"));
}

/** Makes a profile from `window` and returns its id. */
export async function makeProfile(window: Window, params: ControlObject): Promise<string> {
  const { result } = await window.rpc("client.profile.create", params);
  return ((result as ControlObject)["profile"] as ControlObject)["id"] as string;
}
