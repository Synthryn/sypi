import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_SESSION_CATALOG_QUERY } from "../../../../packages/protocol/src/session-catalog.ts";
import {
  sessionIdentity,
  historyScope,
} from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { run } from "../../../../apps/sypi/src/cli/complete-values.ts";

const printed = async (args: string[]): Promise<{ code: number; out: string }> => {
  let out = "";
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (text: string) => ((out += text), true);
  try {
    return { code: await run(args), out };
  } finally {
    process.stdout.write = write;
  }
};

it("lists themes and model roles one per line, and nothing for a state with no sessions", async () => {
  const home = mkdtempSync(join(tmpdir(), "sypi-complete-"));
  const previous = process.env["SYPI_HOME"];
  process.env["SYPI_HOME"] = home;
  try {
    const themes = await printed(["themes"]);
    expect(themes.code).toBe(0);
    expect(themes.out.split("\n")).toContain("synthryn");
    expect((await printed(["models"])).out.split("\n")).toContain("fast");
    expect(await printed(["profiles"])).toEqual({ code: 0, out: "" });
    expect(await printed(["sessions", "--state-directory", join(home, "none")])).toEqual({
      code: 0,
      out: "",
    });
    expect(await printed(["bogus"])).toEqual({ code: 0, out: "" });
  } finally {
    if (previous === undefined) delete process.env["SYPI_HOME"];
    else process.env["SYPI_HOME"] = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

const withHome = async (body: (home: string) => Promise<void>): Promise<void> => {
  const home = mkdtempSync(join(tmpdir(), "sypi-complete-"));
  const previous = process.env["SYPI_HOME"];
  process.env["SYPI_HOME"] = home;
  try {
    await body(home);
  } finally {
    if (previous === undefined) delete process.env["SYPI_HOME"];
    else process.env["SYPI_HOME"] = previous;
    rmSync(home, { recursive: true, force: true });
  }
};

it("lists real sessions as id and title, and profiles by directory name, either spelling of the flag", async () => {
  await withHome(async (home) => {
    const state = join(home, "state");
    mkdirSync(state);
    const journal = await openJournal(join(state, "journal.sqlite"));
    const turn = { identity: sessionIdentity(state, "s-1"), clientId: "user", submissionId: "t" };
    await journal.admit({ scope: turn, payload: { text: "hello" } });
    const scope = { ...historyScope(state), clientId: null };
    const [row] = (await journal.pageSessionCatalog(scope, DEFAULT_SESSION_CATALOG_QUERY)).sessions;
    if (row === undefined) throw new Error("no session");
    await journal.updateSessionMetadata(scope, row.identity, row.metadata.revision, {
      title: "my  title",
      pinned: false,
      archived: false,
    });
    await journal.close();
    mkdirSync(join(home, "config", "profiles", "work"), { recursive: true });
    writeFileSync(join(home, "config", "profiles", "stray.toml"), "");

    const before = readdirSync(state).toSorted();
    const bytes = readFileSync(join(state, "journal.sqlite"));
    for (const flag of [["--state-directory", state], [`--state-directory=${state}`]]) {
      expect(await printed(["sessions", ...flag])).toEqual({ code: 0, out: "s-1\tmy title\n" });
    }
    expect(await printed(["profiles"])).toEqual({ code: 0, out: "work\n" });
    // Reading wrote and copied nothing.
    expect(readdirSync(state).toSorted()).toEqual(before);
    expect(readFileSync(join(state, "journal.sqlite")).equals(bytes)).toBe(true);
    // Control: another state directory has no sessions.
    expect(await printed(["sessions", `--state-directory=${join(home, "other")}`])).toEqual({
      code: 0,
      out: "",
    });
  });
});

it("prints nothing for a journal it cannot open read-only, and creates no file", async () => {
  await withHome(async (home) => {
    const state = join(home, "state");
    mkdirSync(state);
    writeFileSync(join(state, "journal.sqlite"), "not a database");
    expect(await printed(["sessions", "--state-directory", state])).toEqual({ code: 0, out: "" });
    expect(readdirSync(state)).toEqual(["journal.sqlite"]);
  });
});

it("refuses a write-ahead log without its shared-memory file rather than create one", async () => {
  await withHome(async (home) => {
    const state = join(home, "state");
    mkdirSync(state);
    const journal = await openJournal(join(state, "journal.sqlite"));
    await journal.admit({
      scope: { identity: sessionIdentity(state, "left-1"), clientId: "user", submissionId: "t" },
      payload: { text: "hello" },
    });
    await journal.close();
    // Control: the closed journal lists its session.
    expect((await printed(["sessions", "--state-directory", state])).out).toBe("left-1\t\n");
    writeFileSync(join(state, "journal.sqlite-wal"), "");
    rmSync(join(state, "journal.sqlite-shm"), { force: true });
    const before = readdirSync(state).toSorted();
    expect(await printed(["sessions", "--state-directory", state])).toEqual({ code: 0, out: "" });
    expect(readdirSync(state).toSorted()).toEqual(before);
  });
});

it("lists a session of a journal a live runtime still has open, without touching its files", async () => {
  await withHome(async (home) => {
    const state = join(home, "state");
    mkdirSync(state);
    const journal = await openJournal(join(state, "journal.sqlite"));
    try {
      const turn = {
        identity: sessionIdentity(state, "live-1"),
        clientId: "user",
        submissionId: "t",
      };
      await journal.admit({ scope: turn, payload: { text: "hello" } });
      const before = readdirSync(state).toSorted();
      expect(before).toEqual(expect.arrayContaining(["journal.sqlite-wal", "journal.sqlite-shm"]));
      expect((await printed(["sessions", "--state-directory", state])).out).toBe("live-1\t\n");
      expect(readdirSync(state).toSorted()).toEqual(before);
    } finally {
      await journal.close();
    }
  });
});
