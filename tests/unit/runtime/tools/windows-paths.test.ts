import { win32 } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  isDeniedPath,
  setDeniedPaths,
} from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { filePath } from "../../../../packages/runtime/src/tools/managed-files/identity.ts";
import {
  windowsPathRefusal,
  type PathHost,
} from "../../../../packages/runtime/src/tools/windows-paths.ts";

/** A Windows disk: names match in any case or by 8.3 alias, and `link` is a junction to the folder. */
const SHORT: Record<string, string> = {
  "secret folder": "SECRET~1",
  "api key.txt": "APIKEY~1.TXT",
};
const FILES = ["C:\\work\\Secret Folder\\Api Key.txt", "C:\\work\\open\\a.txt"];
const JUNCTIONS: Record<string, string> = { "C:\\work\\link": "C:\\work\\Secret Folder" };
const fail = (code: string) => Object.assign(new Error(code), { code });

const known = new Set<string>(Object.keys(JUNCTIONS));
for (const file of FILES)
  for (let path = file; win32.dirname(path) !== path; path = win32.dirname(path)) known.add(path);

/** One step down from a folder, as the disk would name it. */
function child(folder: string, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return [...known].find((path) => {
    const base = win32.basename(path).toLowerCase();
    return (
      path !== folder &&
      win32.dirname(path) === folder &&
      (base === wanted || SHORT[base]?.toLowerCase() === wanted)
    );
  });
}

function walk(path: string, followLast: boolean): string {
  const names = win32.normalize(path).split("\\").filter(Boolean);
  let current = "C:\\";
  for (const [index, name] of names.slice(1).entries()) {
    const next = child(current, name);
    if (next === undefined) throw fail("ENOENT");
    current = followLast || index < names.length - 2 ? (JUNCTIONS[next] ?? next) : next;
  }
  return current;
}

const host: PathHost = {
  windows: true,
  path: win32,
  realpath: (path) => walk(path, true),
  isLink: (path) => walk(path, false) in JUNCTIONS,
};

/** Every way of writing one file, existing (`Api Key.txt`) and not yet existing (`new.txt`). */
const spellings = (folder: string, name: string) => [
  `C:\\work\\${folder}\\${name}`,
  `c:\\WORK\\${folder.toUpperCase()}\\${name.toUpperCase()}`,
  `C:/work/${folder}/${name}`,
  `C:\\work\\SECRET~1\\${name}`,
  `C:\\work\\link\\${name}`,
  `C:\\work\\open\\..\\${folder}\\${name}`,
  `C:\\work\\${folder}\\${name}::$DATA`,
  `C:\\work\\${folder}\\${name}:hidden`,
  `C:\\work\\${folder}::$INDEX_ALLOCATION\\${name}`,
  `\\\\?\\C:\\work\\${folder}\\${name}`,
  `//?/C:/work/${folder}/${name}`,
  `\\\\.\\C:\\work\\${folder}\\${name}`,
  `\\\\localhost\\C$\\work\\${folder}\\${name}`,
  `C:${folder}\\${name}`,
  `\\work\\${folder}\\${name}`,
  `C:\\work\\${folder}.\\${name}`,
  `C:\\work\\${folder} \\${name}`,
  `C:\\work\\${folder}\\${name}.`,
  `C:\\work\\${folder}\\${name} `,
];

const DEVICES = ["CON", "nul", "COM1", "Lpt9.txt", "aux.tar.gz", "NUL .txt", "COM¹", "CONIN$"];

beforeAll(() => setDeniedPaths(["Secret Folder"], "C:\\work", host));

describe("the deny list on Windows paths", () => {
  it.each(["Api Key.txt", "new.txt"])("refuses every spelling of %s", (name) => {
    const spelled = spellings("Secret Folder", name);
    expect(spelled.length).toBeGreaterThan(0);
    for (const path of spelled) expect(isDeniedPath(path), path).toBe(true);
    for (const device of DEVICES)
      expect(isDeniedPath(`C:\\work\\open\\${device}`), device).toBe(true);
  });

  it("leaves other files alone", () => {
    expect(isDeniedPath("C:\\work\\open\\a.txt")).toBe(false);
    expect(isDeniedPath("C:\\work\\open\\new.txt")).toBe(false);
  });

  it("refuses what it cannot resolve", () => {
    setDeniedPaths(["Secret Folder"], "C:\\work", {
      ...host,
      realpath: () => {
        throw fail("EPERM");
      },
    });
    expect(isDeniedPath("C:\\work\\open\\a.txt")).toBe(true);
    setDeniedPaths(["Secret Folder"], "C:\\work", host);
  });

  it("matches a glob written with backslashes or a short name", () => {
    setDeniedPaths(["C:\\work\\SECRET~1\\*.txt"], "C:\\work", host);
    expect(isDeniedPath("C:\\work\\Secret Folder\\Api Key.txt")).toBe(true);
    expect(isDeniedPath("C:\\work\\Secret Folder\\new.txt")).toBe(true);
    setDeniedPaths(["Secret Folder"], "C:\\work", host);
  });

  it("rejects an entry that could never match a file", () => {
    expect(() => setDeniedPaths(["C:\\work\\x::$DATA"], "C:\\work", host)).toThrow("streams");
  });
});

describe("file tool paths on Windows", () => {
  it("gives every accepted spelling the disk's names", () => {
    for (const written of [
      "secret folder\\API KEY.TXT",
      "SECRET~1/apikey~1.txt",
      "Secret Folder/Api Key.txt",
    ])
      expect(filePath("C:\\work", written, host).relativePath).toBe("Secret Folder/Api Key.txt");
    expect(filePath("C:\\work", "SECRET~1\\new.txt", host).path).toBe(
      "C:\\work\\Secret Folder\\new.txt",
    );
    // A junction is left as written, for the link check to refuse.
    expect(filePath("C:\\work", "LINK\\Api Key.txt", host).relativePath).toBe("LINK/Api Key.txt");
  });

  it.each(["Api Key.txt", "new.txt"])("refuses the other forms of %s", (name) => {
    const absolute = spellings("Secret Folder", name).slice(6);
    const relative = [
      `Secret Folder\\${name}::$DATA`,
      `Secret Folder\\${name}.`,
      `Secret Folder \\${name}`,
      `C:Secret Folder\\${name}`,
      ...DEVICES,
    ];
    const refused = [...absolute, ...relative];
    expect(refused.length).toBeGreaterThan(0);
    for (const written of refused)
      expect(() => filePath("C:\\work", written, host), written).toThrow(TypeError);
  });

  it("refuses a new name that reads as a short name", () => {
    expect(() => filePath("C:\\work", "open\\MISSIN~1.TXT", host)).toThrow("short name");
  });

  it("allows ordinary names", () => {
    for (const path of ["C:\\a\\.env", "src/console.ts", "..\\x", "a~b\\com10.txt"])
      expect(windowsPathRefusal(path), path).toBeUndefined();
  });
});
