import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { AgentAccess } from "../../../../packages/runtime/src/providers/antigravity/agent.ts";
import { gate } from "../sessions/child-work.fixture.ts";
import { wired, withFolders } from "./folder-runs.fixture.ts";

// A run works with files in the folder of the window that sent it, though the runtime started in
// another.

it("a run reads the folder of the window that sent it; the launch folder's window still reads its own", async () => {
  await withFolders(async ({ folders, results, asked, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const a = await window("window-a", folders.a);
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    expect([...asked.values()]).toEqual([join(folders.b, "f.txt"), join(folders.a, "f.txt")]);
    expect(results).toEqual([
      expect.stringContaining("text of folder b"),
      expect.stringContaining("text of folder a"),
    ]);
  });
});

it("a run creates a file in the folder of the window that sent it, once allowed there", async () => {
  await withFolders(async ({ folders, results, asked, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("write:made.txt")).resolves.toBe("completed");
    expect([...asked.values()]).toEqual([join(folders.b, "made.txt")]);
    expect(readFileSync(join(folders.b, "made.txt"), "utf8")).toBe("made\n");
    expect(existsSync(join(folders.a, "made.txt"))).toBe(false);
    expect(results).toHaveLength(1);
  });
});

it("a read kept for another folder is kept there, not for the launch folder", async () => {
  await withFolders(async ({ folders, asked, keep, window }) => {
    const b = await window("window-b", folders.b);
    keep.scope = "workspace";
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    delete keep.scope;
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const a = await window("window-a", folders.a);
    await expect(a.run("read:f.txt")).resolves.toBe("completed");
    expect([...asked.values()]).toEqual([join(folders.b, "f.txt"), join(folders.a, "f.txt")]);
  });
});

it("a file attached in a window is read from that window's folder", async () => {
  await withFolders(async ({ folders, results, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("attach:", [{ path: "f.txt" }])).resolves.toBe("completed");
    expect(results.join("")).toContain("text of folder b");
    expect(results.join("")).not.toContain("text of folder a");
  });
});

it("a directory added in a window is added to its folder alone", async () => {
  await withFolders(async ({ folders, results, asked, window }) => {
    const extra = join(folders.b, "..", "extra");
    mkdirSync(extra);
    writeFileSync(join(extra, "x.txt"), "text of the added directory\n");
    const b = await window("window-b", folders.b);
    const a = await window("window-a", folders.a);
    await expect(
      b.rpc("client.workspace.directories", { action: "add", path: extra }),
    ).resolves.toMatchObject({ ok: true, directories: [extra] });
    await expect(a.rpc("client.workspace.directories", { action: "list" })).resolves.toMatchObject({
      ok: true,
      directories: [],
    });
    await expect(b.run(`read:${join(extra, "x.txt")}`)).resolves.toBe("completed");
    expect([...asked.values()]).toEqual([join(extra, "x.txt")]);
    expect(results.at(-1)).toContain("text of the added directory");
    await expect(b.run("attach:", [{ path: join(extra, "x.txt") }])).resolves.toBe("completed");
    expect(results.at(-1)).toContain("text of the added directory");
    await expect(a.run(`read:${join(extra, "x.txt")}`)).resolves.toBe("completed");
    expect(asked.size).toBe(1);
    expect(results.at(-1)).toContain("denied");
  });
});

it("a window's own address link reads its folder; the launch folder's read grant does not reach another", async () => {
  await withFolders(
    async ({ folders, window }) => {
      for (const [name, folder] of Object.entries(folders)) {
        const git = (...args: string[]) =>
          execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
            cwd: folder,
          });
        git("init", "-q");
        git("add", ".");
        git("commit", "-qm", `commit in ${name}`);
      }
      const a = await window("window-a", folders.a);
      await expect(a.rpc("client.address.read", { address: "@git/log" })).resolves.toEqual({
        text: expect.stringContaining("commit in a"),
      });
      const b = await window("window-b", folders.b);
      await expect(b.rpc("client.address.read", { address: "@git/log" })).rejects.toThrow(
        "@git needs a read grant that covers the whole workspace",
      );
    },
    { readGrant: (folders) => folders.a },
  );
});

it("a window's address link reads its own folder when a read grant covers both", async () => {
  await withFolders(
    async ({ folders, window }) => {
      for (const [name, folder] of Object.entries(folders)) {
        const git = (...args: string[]) =>
          execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
            cwd: folder,
          });
        git("init", "-q");
        git("add", ".");
        git("commit", "-qm", `commit in ${name}`);
      }
      const b = await window("window-b", folders.b);
      const log = await b.rpc("client.address.read", { address: "@git/log" });
      expect(log["text"]).toContain("commit in b");
      expect(log["text"]).not.toContain("commit in a");
    },
    { readGrant: (folders) => dirname(folders.a) },
  );
});

it("a session records the folder of the window that first ran in it as its directory", async () => {
  await withFolders(async ({ folders, window }) => {
    const b = await window("window-b", folders.b);
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    const later = await window("window-later", folders.b);
    expect(later.opened).toMatchObject({ session: { cwd: folders.b } });
    // A later window of the launch folder starts in a chat of its own, not in folder b's.
    const launch = await window("window-a", folders.a);
    expect((launch.opened["session"] as ControlObject)["id"]).not.toBe(
      (later.opened["session"] as ControlObject)["id"],
    );
  });
});

it("an agent provider's session opens in the folder of the window that sent the run", async () => {
  const opened: string[] = [];
  const agent: AgentAccess = {
    label: "Folder agent",
    session: ({ cwd }) => {
      opened.push(cwd);
      return Promise.reject(new Error("no agent behind this fake"));
    },
    release: () => undefined,
  };
  await withFolders(
    async ({ folders, window }) => {
      const b = await window("window-b", folders.b);
      await b.run("hello");
      const a = await window("window-a", folders.a);
      await a.run("hello");
      expect(opened).toEqual([folders.b, folders.a]);
    },
    { agent },
  );
});

it("revoking a folder's file grant refuses a write waiting in that folder", async () => {
  await withFolders(async ({ folders, asked, keep, window }) => {
    const b = await window("window-b", folders.b);
    keep.hold = true;
    const finished = b.run("write:held.txt");
    await eventually(() => expect([...asked.values()]).toEqual([join(folders.b, "held.txt")]));
    await expect(b.rpc("client.file.grant.revoke", { grantId: "writes" })).resolves.toEqual({
      revoked: true,
    });
    await expect(finished).resolves.toBe("completed");
    expect(existsSync(join(folders.b, "held.txt"))).toBe(false);
  });
});

it("a run queued in a window runs in that window's folder after the window closes", async () => {
  await withFolders(async (f) => {
    writeFileSync(join(f.folders.a, "g.txt"), "g of folder a\n");
    writeFileSync(join(f.folders.b, "g.txt"), "g of folder b\n");
    // The launch folder's window stays open, and answers the approvals the runs raise.
    await f.window("folder-a", f.folders.a);
    const b = await f.window("folder-b", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await b.submit("read:f.txt");
    await eventually(() => expect(f.model.asked).toBe(1));
    await b.submit("read:g.txt");
    await b.close();
    model.resolve();
    await eventually(() => expect(f.results.join("")).toContain("g of folder b"));
    expect(f.results.join("")).not.toContain("g of folder a");
  });
});

it("a run queued in another folder resumes in that folder after a restart", async () => {
  await withFolders(async (f) => {
    writeFileSync(join(f.folders.a, "g.txt"), "g of folder a\n");
    writeFileSync(join(f.folders.b, "g.txt"), "g of folder b\n");
    await f.window("folder-a", f.folders.a);
    const b = await f.window("folder-b", f.folders.b);
    const model = gate<void>();
    f.model.until = model.promise;
    await b.submit("wait");
    await eventually(() => expect(f.model.asked).toBe(1));
    await b.submit("read:g.txt");
    // The first run is stopped while it waits, so the queued one is left waiting with nothing half
    // done before it; the stopped message names no file, so the resumed one reads only g.txt.
    const { status: _status, ...running } = (await b.rpc("client.runtime.open"))[
      "activeStop"
    ] as ControlObject;
    await b.rpc("client.session.stop", running);
    model.resolve();
    f.model.until = undefined;
    await eventually(async () => {
      const rows = (await b.rpc("client.queue.snapshot"))["rows"] as ControlObject[];
      expect(rows.find((row) => row["text"] === "wait")).toMatchObject({
        state: "cancelled",
      });
    });
    await f.restart(f.folders.a);
    const a = await f.window("folder-a-again", f.folders.a);
    // The held run shows, and resumes, only in folder b's window, where its read is answered.
    const again = await f.window("folder-b-again", f.folders.b);
    const inA = (await a.rpc("client.queue.snapshot"))["rows"] as ControlObject[];
    expect(inA.map((row) => row["text"])).not.toContain("read:g.txt");
    const rows = (await again.rpc("client.queue.snapshot"))["rows"] as ControlObject[];
    const waiting = rows.find((row) => row["text"] === "read:g.txt");
    expect(waiting).toMatchObject({ state: "suspended" });
    await again.rpc("client.queue.resume", {
      scope: waiting?.["scope"] ?? null,
      expectedVersion: waiting?.["version"] ?? null,
    });
    await eventually(() => expect(f.results.join("")).toContain("g of folder b"));
    expect(f.results.join("")).not.toContain("g of folder a");
  });
});

it("a message from another session wakes a session shown in another folder, and its turn reads that folder", async () => {
  await withFolders(async ({ folders, asked, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = (a.opened["profile"] as ControlObject)["id"];
    const created = await b.rpc("client.session.create", { profileId });
    await a.rpc("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      addresses: { modelWrites: true },
    });
    // The new session and the changed policy both move the window's selection on.
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    await expect(
      a.run("send:" + ((created["session"] as ControlObject)["id"] as string)),
    ).resolves.toBe("completed");
    await eventually(() => expect([...asked.values()]).toEqual([join(folders.b, "f.txt")]));
  });
});

it("a new chat in another folder shows that folder before its first run", async () => {
  await withFolders(async ({ folders, window }) => {
    await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = (b.opened["profile"] as ControlObject)["id"];
    await b.rpc("client.session.create", { profileId });
    expect((await b.rpc("client.runtime.open"))["session"]).toMatchObject({ cwd: folders.b });
  });
});

it("a message from the launch folder wakes a session in the folder its first run worked in", async () => {
  await withFolders(async ({ folders, asked, window }) => {
    const a = await window("window-a", folders.a);
    const b = await window("window-b", folders.b);
    const profileId = (a.opened["profile"] as ControlObject)["id"];
    const created = (await b.rpc("client.session.create", { profileId }))[
      "session"
    ] as ControlObject;
    Object.assign(b.opened, await b.rpc("client.runtime.open"));
    await expect(b.run("read:f.txt")).resolves.toBe("completed");
    // A window of the launch folder cannot show the session, so the message cannot reach it there.
    await expect(a.rpc("client.session.open", { sessionId: created["id"] })).rejects.toThrow(
      wired(`That chat works in ${folders.b}.`),
    );
    await a.rpc("client.runtime.policy.set", {
      resumeJitterSeconds: 15,
      redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
      addresses: { modelWrites: true },
    });
    Object.assign(a.opened, await a.rpc("client.runtime.open"));
    await expect(a.run("send:" + (created["id"] as string))).resolves.toBe("completed");
    await eventually(() =>
      expect([...asked.values()]).toEqual([join(folders.b, "f.txt"), join(folders.b, "f.txt")]),
    );
    // The woken session's transcript events reach folder b's window, never the launch folder's.
    const woken = new RegExp(String.raw`^\{"frame":.*sessionId\\*":\\*"${created["id"] as string}`);
    expect(b.notices.some((notice) => woken.test(notice))).toBe(true);
    expect(a.notices.some((notice) => woken.test(notice))).toBe(false);
  });
});

it("a skill folder ticked while the runtime runs is named in the next request", async () => {
  await withFolders(async ({ folders, requests, window }) => {
    const skill = join(folders.a, ".claude", "skills", "deploy");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "---\nname: deploy\ndescription: Ships.\n---\nBody.\n");
    const a = await window("window-a", folders.a);
    const tick = async (skillFolders: string[]) => {
      await a.rpc("client.runtime.policy.set", {
        resumeJitterSeconds: 15,
        redaction: { transcript: true, log: true, patterns: [], secretFiles: [] },
        liveTuning: { skillFolders },
      });
      Object.assign(a.opened, await a.rpc("client.runtime.open"));
    };
    const listed = async () => {
      await expect(a.run("attach:")).resolves.toBe("completed");
      return requests.at(-1)?.includes(".claude/skills/deploy/SKILL.md");
    };
    expect(await listed()).toBe(false);
    await tick([".claude/skills"]);
    expect(await listed()).toBe(true);
    await tick([]);
    expect(await listed()).toBe(false);
  });
});
