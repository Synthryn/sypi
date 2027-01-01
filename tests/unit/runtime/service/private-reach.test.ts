import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { targetOf, withFolders, type Window } from "./folder-runs.fixture.ts";
import { privateWindow, sessionOf } from "./private-session.fixture.ts";

// A private session's commands, messages and copies are its own windows' business.

const jobsOf = async (window: Window) =>
  (await window.rpc("client.jobs.state"))["jobs"] as ControlObject[];
const hitsOf = async (window: Window, query: string) => {
  const page = await window.rpc("client.session.recorded.messages.search", { query });
  return (page["hits"] as ControlObject[]).map((hit) => hit["excerpt"]);
};
const forksOf = async (window: Window) =>
  ((await window.rpc("client.session.forks.list"))["forks"] as ControlObject[]).map(
    (fork) => fork["sessionId"],
  );

it("a background command of a private session is listed, read and stopped only in its window", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const hidden = await privateWindow(f, f.folders.a);
    const turn = hidden.run("later:secret");
    await hidden.rpc("client.command.approval.decide", {
      target: targetOf(await f.commandAsked()),
      decision: "allow-once",
    });
    await turn;
    const [job] = await jobsOf(hidden);
    const jobId = job?.["jobId"] as string;
    expect(await jobsOf(other)).toEqual([]);
    const range = { jobId, offset: 0, limit: 100 };
    await expect(other.rpc("client.job.output", range)).rejects.toThrow("that job is gone");
    await expect(other.rpc("client.job.cancel", { jobId })).rejects.toThrow(
      "that job is not running",
    );
    await expect(hidden.rpc("client.job.output", range)).resolves.toMatchObject({ done: false });
    writeFileSync(join(f.folders.a, "secret.go"), "");
    // The other window reads the list first, and its own still hears of the end.
    await eventually(async () => {
      expect(await jobsOf(other)).toEqual([]);
      const [ended] = await jobsOf(hidden);
      expect(ended).toMatchObject({ jobId, status: "exited" });
    });
  });
});

it("another window does not stop the ! command of a private one", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const hidden = await privateWindow(f, f.folders.a);
    await hidden.rpc("client.session.shell", {
      command: "until [ -e never.go ]; do sleep 0.05; done",
      addToContext: false,
    });
    await expect(other.rpc("client.session.shell.stop")).resolves.toEqual({ status: "idle" });
    await expect(hidden.rpc("client.session.shell.stop")).resolves.toEqual({ status: "stopping" });
  });
});

it("a message search finds a private session's messages only in its window, also after a restart", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    await other.run("attach: zebra in the open");
    const hidden = await privateWindow(f, f.folders.a);
    await hidden.run("attach: zebra in private");
    expect(await hitsOf(other, "zebra")).toEqual(["attach: zebra in the open"]);
    expect(await hitsOf(hidden, "zebra")).toHaveLength(2);
    await f.restart(f.folders.a);
    const later = await f.window("later", f.folders.a);
    expect(await hitsOf(later, "zebra")).toEqual(["attach: zebra in the open"]);
  });
});

it("a private session's forks are listed only in its window", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.b);
    const hidden = await privateWindow(f, f.folders.a);
    await hidden.run("attach: forked in private");
    const fork = await hidden.rpc("client.session.fork", { excerptChars: 80 });
    expect(await forksOf(hidden)).toEqual([fork["sessionId"]]);
    expect(await forksOf(other)).toEqual([]);
  });
});

it("a private session's id gives another window nothing to read, change or export", async () => {
  await withFolders(async (f) => {
    const other = await f.window("other", f.folders.a);
    const hidden = await privateWindow(f, f.folders.a);
    await hidden.run("attach: kept to itself");
    const sessionId = sessionOf(hidden);
    const calls: [string, ControlObject][] = [
      ["client.context.state.get", {}],
      ["client.context.compact.request", {}],
      ["client.context.prune.request", { mode: "keep-last", count: 0 }],
      ["client.side.ask", { askId: "ask", question: "what is this about?" }],
      [
        "client.session.pack",
        { path: join(f.folders.a, "packed.json"), includeFiles: false, maxBytes: 1_000_000 },
      ],
      [
        "client.session.metadata.update",
        { expectedRevision: "0", values: { title: "found", pinned: false, archived: false } },
      ],
    ];
    for (const [method, params] of calls)
      await expect(other.rpc(method, { sessionId, ...params }), method).rejects.toThrow(
        "session is unavailable",
      );
  });
});
