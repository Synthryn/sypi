import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resumeHint } from "../../../../apps/sypi/src/features/quit/resume-hint.ts";
import { resumeRequested } from "../../../../apps/sypi/src/features/session-commands/resume-last.ts";
import { runtimeFlags } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import type { LibrarySession } from "../../../../apps/sypi/src/runtime/control.ts";

const listed = (id: string, sequence: string): LibrarySession =>
  ({ id, title: id, sequence, archived: false }) as unknown as LibrarySession;

describe("resume at launch", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-continue-"));
  writeFileSync(
    join(dir, "home-activity.json"),
    JSON.stringify({
      a: { workspace: "/w", messages: 1, title: undefined, at: 1 },
      b: { workspace: "/w", messages: 1, title: undefined, at: 1 },
      c: { workspace: "/other", messages: 1, title: undefined, at: 1 },
    }),
  );
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const opened = (resumed: string[]) =>
    ({
      sessionId: "fresh",
      control: {
        library: {
          list: () => Promise.resolve([listed("a", "5"), listed("b", "9"), listed("c", "20")]),
          resume: (target: { id: string }) => {
            resumed.push(target.id);
            return Promise.resolve({ ok: true as const, sessionId: target.id });
          },
        },
      },
    }) as unknown as Parameters<typeof resumeRequested>[0];
  const where = { home: dir, workspace: "/w" };

  it("continues the workspace's newest session, or the one with the id", async () => {
    const resumed: string[] = [];
    const problems: string[] = [];
    const report = (p: string) => void problems.push(p);
    expect(await resumeRequested(opened(resumed), where, { kind: "last" }, report)).toBe("b");
    expect(await resumeRequested(opened(resumed), where, { kind: "id", id: "c" }, report)).toBe(
      "c",
    );
    expect(resumed).toEqual(["b", "c"]);
    expect(problems).toEqual([]);
  });

  it("continues the newest session even when the runtime already serves it", async () => {
    const resumed: string[] = [];
    const serving = { ...opened(resumed), sessionId: "b" };
    expect(await resumeRequested(serving, where, { kind: "last" }, () => {})).toBe("b");
  });

  it("reports a missing session, and leaves the choice open for a bare --continue and the picker", async () => {
    const resumed: string[] = [];
    const problems: string[] = [];
    const report = (p: string) => void problems.push(p);
    expect(await resumeRequested(opened(resumed), where, { kind: "id", id: "zz" }, report)).toBe(
      "fresh",
    );
    expect(
      await resumeRequested(
        opened(resumed),
        { ...where, workspace: "/empty" },
        { kind: "last" },
        report,
      ),
    ).toBeUndefined();
    expect(await resumeRequested(opened(resumed), where, { kind: "pick" }, report)).toBeUndefined();
    expect(resumed).toEqual([]);
    expect(problems).toEqual([
      'no session "zz" to continue',
      "no earlier session in this workspace to continue",
    ]);
  });

  it("continues nothing unnamed on an older runtime, whose list may hold unmarked private sessions", async () => {
    const resumed: string[] = [];
    const problems: string[] = [];
    const older = { ...opened(resumed), olderRuntime: true };
    const report = (p: string) => void problems.push(p);
    expect(await resumeRequested(older, where, { kind: "last" }, report)).toBeUndefined();
    expect(await resumeRequested(older, where, { kind: "id", id: "a" }, report)).toBe("a");
    expect(resumed).toEqual(["a"]);
    expect(problems).toEqual([expect.stringContaining("older version")]);
  });

  it("says which sessions --continue leaves out when nothing else is there", async () => {
    const problems: string[] = [];
    const served = opened([]);
    const archived = { ...listed("old", "7"), archived: true, workspace: "/w" };
    const list = () => Promise.resolve([archived, listed("unrecorded", "8")]);
    Object.assign(served.control.library ?? {}, { list });
    const report = (p: string) => void problems.push(p);
    expect(await resumeRequested(served, where, { kind: "last" }, report)).toBeUndefined();
    expect(problems).toEqual([
      "no earlier session in this workspace to continue; archived sessions are left out; sessions with no recorded folder are left out",
    ]);
  });
});

describe("resume command printed on exit", () => {
  const base = {
    id: "s-1",
    userMessages: 2,
    private: false,
    workspace: "/w",
    cwd: "/w",
    label: "Resume:",
    runtimeFlags: [],
  };

  it("names the exact command, with the workspace only when it is not the current directory", () => {
    expect(resumeHint(base)).toBe("Resume:\n  sypi --continue=s-1\n");
    expect(resumeHint({ ...base, cwd: "/elsewhere" })).toBe(
      "Resume:\n  sypi --continue=s-1 --workspace /w\n",
    );
  });

  it("names the runtime that holds the session when it is not the default one", () => {
    const flags = (args: Parameters<typeof runtimeFlags>[0]) =>
      resumeHint({ ...base, runtimeFlags: runtimeFlags(args) });
    expect(flags({ stateDirectory: "/their state", connectOnly: true })).toBe(
      `Resume:\n  sypi --connect '${resolve("/their state")}' --continue=s-1\n`,
    );
    const own = flags({ stateDirectory: "/s" });
    expect(own).toContain("sypi --state-directory ");
    expect(own).toContain(resolve("/s"));
    expect(own).toContain(" --continue=s-1\n");
    expect(flags({ stateDirectory: undefined })).toBe(resumeHint(base));
  });

  it("quotes what a shell would split", () => {
    expect(resumeHint({ ...base, workspace: "/my dir", cwd: "/" })).toContain(
      "--workspace '/my dir'",
    );
  });

  it("prints nothing for an empty or private session", () => {
    expect(resumeHint({ ...base, userMessages: 0 })).toBeUndefined();
    expect(resumeHint({ ...base, private: true })).toBeUndefined();
    expect(resumeHint({ ...base, id: undefined })).toBeUndefined();
  });
});
