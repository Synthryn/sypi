import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  accessProblem,
  makePrivateDirectory,
  type AccessSystem,
} from "../../../packages/protocol/src/private-access.ts";

const ME = "S-1-5-21-1111-2222-3333-500";
const list = (rules: readonly string[], owner = ME) =>
  [`me ${ME}`, `owner ${owner}`, ...rules, "end", ""].join("\r\n");
const OWNER_ONLY = [`allow ${ME}`, "allow S-1-5-18", "allow S-1-5-32-544"];

type Ran = ReturnType<AccessSystem["run"]>;

function windows(answer: Ran, env: NodeJS.ProcessEnv = { SystemRoot: "C:\\Windows" }) {
  const runs: { program: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
  const system: AccessSystem = {
    platform: "win32",
    env,
    run: (program, args, childEnv) => {
      runs.push({ program, args, env: childEnv });
      const folder = childEnv["SYPI_PRIVATE_FOLDER"];
      if (childEnv["SYPI_CREATE_FOLDER"] === "1" && folder !== undefined)
        mkdirSync(folder, { recursive: true });
      return answer;
    },
  };
  return { system, runs };
}

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-acl-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const folder = (name: string) => {
  const path = join(root, name);
  mkdirSync(path);
  return path;
};
const problem = (path: string, system: AccessSystem) =>
  accessProblem(path, { uid: 0, mode: 0o666, isDirectory: () => true }, 0o700, system);

it("accepts an owner-only list once, for the folder and what is inside it", () => {
  const { system, runs } = windows({ status: 0, stdout: list(OWNER_ONLY) });
  const state = folder("state");
  const inside = join(state, "area");
  mkdirSync(inside);

  expect(problem(state, system)).toBeUndefined();
  expect(problem(inside, system)).toBeUndefined();
  expect(
    accessProblem(
      join(inside, "file.json"),
      { uid: 0, mode: 0o666, isDirectory: () => false },
      0o600,
      system,
    ),
  ).toBeUndefined();
  expect(runs).toHaveLength(1);
  expect(runs[0]?.program).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  expect(runs[0]?.env["SYPI_PRIVATE_FOLDER"]).toBe(state);
  expect(Buffer.from(runs[0]?.args.at(-1) ?? "", "base64").toString("utf16le")).not.toContain(
    state,
  );
});

it.each([
  ["another ordinary user", "S-1-5-21-1111-2222-3333-1001"],
  ["Everyone", "S-1-1-0"],
  ["Users", "S-1-5-32-545"],
  ["INTERACTIVE", "S-1-5-4"],
])("refuses a folder that %s can use", (_name, sid) => {
  const { system } = windows({ status: 0, stdout: list([...OWNER_ONLY, `allow ${sid}`]) });
  expect(problem(folder("state"), system)).toBe("open-to-others");
});

it("refuses a folder another account owns or that does not admit this user", () => {
  const owned = windows({ status: 0, stdout: list(OWNER_ONLY, "S-1-5-21-1111-2222-3333-1001") });
  expect(problem(folder("owned"), owned.system)).toBe("another-user");
  const shut = windows({ status: 0, stdout: list(["allow S-1-5-18"]) });
  expect(problem(folder("shut"), shut.system)).toBe("owner-lacks-access");
});

it.each<[string, Ran]>([
  [
    "names instead of SIDs, as a localized tool prints",
    {
      status: 0,
      stdout: list([...OWNER_ONLY, "allow VORDEFINIERT\\Benutzer"]),
    },
  ],
  ["a cut-off list", { status: 0, stdout: `me ${ME}\nowner ${ME}\nallow ${ME}\n` }],
  ["no access rule at all", { status: 0, stdout: list([]) }],
  ["nothing", { status: 0, stdout: "" }],
  ["a failing program", { status: 1, stdout: list(OWNER_ONLY) }],
  ["a missing program", { status: null, stdout: "", error: new Error("spawn ENOENT") }],
])("refuses on %s", (_name, answer) => {
  const { system } = windows(answer);
  expect(() => problem(folder("state"), system)).toThrow("cannot check");
});

it("refuses without running anything when the Windows folder is unknown", () => {
  const { system, runs } = windows({ status: 0, stdout: list(OWNER_ONLY) }, {});
  expect(() => problem(folder("state"), system)).toThrow("SystemRoot");
  expect(runs).toHaveLength(0);
});

it("reads a link out of a private folder, and a replaced folder, for themselves", () => {
  const { system, runs } = windows({ status: 0, stdout: list(OWNER_ONLY) });
  const state = folder("state");
  const outside = folder("outside");
  expect(problem(state, system)).toBeUndefined();

  const link = join(state, "link");
  symlinkSync(outside, link);
  // A link is not a folder: nothing is concluded about it from where it sits.
  expect(() => problem(link, system)).toThrow("not a real folder");

  renameSync(state, join(root, "moved"));
  mkdirSync(state);
  expect(problem(state, system)).toBeUndefined();
  expect(runs).toHaveLength(2);
});

it("creates the state folder with its list, and folders inside it without another run", () => {
  const { system, runs } = windows({ status: 0, stdout: list(OWNER_ONLY) });
  const state = join(root, "home", "state");
  makePrivateDirectory(state, system);
  makePrivateDirectory(join(state, "area"), system);
  expect(runs.map((run) => run.env["SYPI_CREATE_FOLDER"])).toEqual(["1"]);
});

it("refuses a folder it created that did not come out private", () => {
  const { system } = windows({ status: 0, stdout: list([...OWNER_ONLY, "allow S-1-1-0"]) });
  expect(() => makePrivateDirectory(join(root, "state"), system)).toThrow("could not be made");
});
