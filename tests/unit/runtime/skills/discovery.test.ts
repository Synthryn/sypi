import { existsSync, type Mode, type PathLike, realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import type * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expect, it, vi } from "vitest";
import { discoverSkillMetadata } from "../../../../packages/runtime/src/skills/discovery.ts";

const ioProbe = vi.hoisted(() => ({
  openedPaths: [] as string[],
  readFiles: [] as string[],
  ranges: [] as {
    readonly path: string;
    readonly position: number | null;
    readonly length: number;
  }[],
  afterOpen: undefined as ((path: string) => Promise<boolean>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return {
    ...actual,
    open: async (path: PathLike, flags?: string | number, mode?: Mode): Promise<FileHandle> => {
      const openedPath = typeof path === "string" ? path : String(path);
      const handle = await actual.open(path, flags, mode);
      const reading = typeof flags === "number" || flags === "r";
      if (!reading) return handle;
      ioProbe.openedPaths.push(openedPath);
      if (basename(openedPath) === "SKILL.md") {
        const afterOpen = ioProbe.afterOpen;
        if (afterOpen !== undefined && (await afterOpen(openedPath))) ioProbe.afterOpen = undefined;
      }
      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === "read") {
            return (
              buffer: Uint8Array,
              offset: number,
              length: number,
              position: number | null,
            ) => {
              ioProbe.ranges.push({
                path: openedPath,
                length,
                position: typeof position === "number" ? position : null,
              });
              return target.read(buffer, offset, length, position);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const path = args[0];
      ioProbe.readFiles.push(
        typeof path === "string"
          ? path
          : Buffer.isBuffer(path)
            ? path.toString("utf8")
            : path instanceof URL
              ? fileURLToPath(path)
              : `FileHandle(${path.fd})`,
      );
      return actual.readFile(...args);
    },
  };
});

async function makeSkill(root: string, id: string, text: string): Promise<string> {
  const directory = join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "SKILL.md"), text);
  return directory;
}

it("discovers enabled skill metadata without loading resources or following paths outside its root", async () => {
  ioProbe.openedPaths.length = 0;
  ioProbe.readFiles.length = 0;
  ioProbe.ranges.length = 0;
  ioProbe.afterOpen = undefined;

  const temporary = await mkdtemp(join(realpathSync(tmpdir()), "sypi-skill-metadata-"));
  const root = join(temporary, "root");
  const outside = join(temporary, "outside");
  await mkdir(root);
  await mkdir(outside);
  const canonicalRoot = await realpath(root);
  const canonicalOutside = await realpath(outside);

  const body =
    "---\nname: reader\ndescription: Reads frontmatter only\nlicense: MIT\ncompatibility: Node 22\nmetadata:\n  owner: user\nallowed-tools: read-only\n---\nBODY_SENTINEL\nresources/reference.md\nscripts/run.mjs\n";
  const readerDirectory = await makeSkill(canonicalRoot, "reader", body);
  const disabledDirectory = await makeSkill(
    canonicalRoot,
    "disabled",
    "---\nname: disabled\ndescription: Disabled skill\n---\n",
  );
  const undeclaredDirectory = await makeSkill(
    canonicalRoot,
    "undeclared",
    "---\nname: undeclared\ndescription: Unselected skill\n---\n",
  );
  const resource = join(readerDirectory, "resources", "reference.md");
  const script = join(readerDirectory, "scripts", "run.mjs");
  const scriptMarker = join(temporary, "script-ran");
  await mkdir(join(readerDirectory, "resources"));
  await mkdir(join(readerDirectory, "scripts"));
  await writeFile(resource, "RESOURCE_SENTINEL");
  await writeFile(
    script,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(scriptMarker)}, "ran");\n`,
  );

  await makeSkill(
    canonicalRoot,
    "malformed",
    "---\nname: [unterminated\ndescription: invalid\n---\n",
  );
  await makeSkill(
    canonicalRoot,
    "missing-delimiter",
    "---\nname: missing-delimiter\ndescription: never closed\n",
  );
  await makeSkill(canonicalRoot, "oversized", `---\n${"x".repeat(16 * 1024)}`);
  const aliasRows = Array.from({ length: 17 }, (_, index) => `  item-${index}: *base`).join("\n");
  await makeSkill(
    canonicalRoot,
    "aliases",
    `---\nname: aliases\ndescription: alias limit\nmetadata:\n  base: &base value\n${aliasRows}\n---\n`,
  );
  await makeSkill(
    canonicalRoot,
    "tagged",
    "---\nname: tagged\ndescription: custom tag\nextra: !custom value\n---\n",
  );
  await makeSkill(
    canonicalRoot,
    "wrong-name",
    "---\nname: other\ndescription: mismatched directory\n---\n",
  );
  await makeSkill(
    canonicalRoot,
    "bad-metadata",
    "---\nname: bad-metadata\ndescription: numbers become text\nmetadata:\n  count: 1\n  nested: [a]\n---\n",
  );

  const acceptedUnicodeId = `${"中".repeat(63)}𐐨`;
  const rejectedUnicodeId = `${"中".repeat(64)}𐐨`;
  await makeSkill(
    canonicalRoot,
    acceptedUnicodeId,
    `---\nname: ${acceptedUnicodeId}\ndescription: 64 Unicode codepoints\n---\n`,
  );
  await makeSkill(
    canonicalRoot,
    rejectedUnicodeId,
    `---\nname: ${rejectedUnicodeId}\ndescription: 65 Unicode codepoints\n---\n`,
  );

  const outsideDirectory = await makeSkill(
    canonicalOutside,
    "directory-skill",
    "---\nname: directory-link\ndescription: outside\n---\n",
  );
  const directoryLink = join(canonicalRoot, "directory-link");
  await symlink(outsideDirectory, directoryLink, "dir");

  const fileLinkDirectory = join(canonicalRoot, "file-link");
  await mkdir(fileLinkDirectory);
  await symlink(join(outsideDirectory, "SKILL.md"), join(fileLinkDirectory, "SKILL.md"));

  const nonregularDirectory = join(canonicalRoot, "nonregular");
  await mkdir(join(nonregularDirectory, "SKILL.md"), { recursive: true });

  const replacedDirectory = await makeSkill(
    canonicalRoot,
    "replaced",
    "---\nname: replaced\ndescription: original file\n---\n",
  );
  const movedDirectory = join(canonicalRoot, "replaced-moved");
  const replacedFile = join(canonicalRoot, "replaced", "SKILL.md");
  ioProbe.afterOpen = async (path) => {
    if (path !== replacedFile) return false;
    if (process.platform === "win32") {
      // Windows refuses to rename a folder while a file in it is open, but not the file itself.
      await rename(replacedFile, join(canonicalRoot, "replaced-moved.md"));
      await symlink(join(outsideDirectory, "SKILL.md"), replacedFile);
    } else {
      await rename(replacedDirectory, movedDirectory);
      await symlink(outsideDirectory, replacedDirectory, "dir");
    }
    return true;
  };

  try {
    const result = await discoverSkillMetadata({
      declaredRoots: [root],
      effectiveEnabledSkillIds: [
        "reader",
        "malformed",
        "missing-delimiter",
        "oversized",
        "aliases",
        "tagged",
        "wrong-name",
        "bad-metadata",
        acceptedUnicodeId,
        rejectedUnicodeId,
        "directory-link",
        "file-link",
        "nonregular",
        "replaced",
      ],
    });

    expect(result.skills.map(({ metadata }) => metadata.name)).toEqual([
      "reader",
      "bad-metadata",
      acceptedUnicodeId,
    ]);
    expect(result.skills[0]).toEqual({
      metadata: {
        name: "reader",
        description: "Reads frontmatter only",
        license: "MIT",
        compatibility: "Node 22",
        metadata: { owner: "user" },
        allowedTools: "read-only",
      },
      source: {
        rootDirectory: canonicalRoot,
        skillDirectory: readerDirectory,
        skillFile: join(readerDirectory, "SKILL.md"),
      },
    });

    const diagnostics = new Map(result.diagnostics.map(({ skillId, reason }) => [skillId, reason]));
    expect(diagnostics.get("malformed")).toBe("invalid-metadata");
    expect(diagnostics.get("missing-delimiter")).toBe("missing-frontmatter");
    expect(diagnostics.get("oversized")).toBe("frontmatter-limit");
    expect(diagnostics.get("aliases")).toBe("invalid-metadata");
    expect(diagnostics.get("tagged")).toBe("invalid-metadata");
    expect(diagnostics.get("wrong-name")).toBe("invalid-metadata");
    expect(result.skills[1]?.metadata.metadata).toEqual({ count: "1" });
    expect(diagnostics.get("directory-link")).toBe("unsafe-path");
    expect(diagnostics.get("file-link")).toBe("unsafe-path");
    expect(diagnostics.get("nonregular")).toBe("unsafe-path");
    expect(diagnostics.get("replaced")).toBe("unsafe-path");
    expect(result.diagnostics.filter(({ reason }) => reason === "invalid-name")).toHaveLength(1);

    const readerPath = join(canonicalRoot, "reader", "SKILL.md");
    const readerRanges = ioProbe.ranges.filter(({ path }) => path === readerPath);
    const headerLength = Buffer.byteLength(body.slice(0, body.indexOf("BODY_SENTINEL")), "utf8");
    expect(readerRanges).toHaveLength(headerLength);
    expect(readerRanges.length).toBeGreaterThan(0);
    expect(
      readerRanges.every(({ length, position }, index) => length === 1 && position === index),
    ).toBe(true);
    expect(Math.max(...readerRanges.map(({ position, length }) => (position ?? 0) + length))).toBe(
      headerLength,
    );
    expect(ioProbe.openedPaths).not.toContain(join(disabledDirectory, "SKILL.md"));
    expect(ioProbe.openedPaths).not.toContain(join(undeclaredDirectory, "SKILL.md"));
    expect(ioProbe.openedPaths).not.toContain(join(canonicalRoot, rejectedUnicodeId, "SKILL.md"));
    expect(ioProbe.readFiles).toEqual([]);
    expect(ioProbe.openedPaths).not.toContain(resource);
    expect(ioProbe.openedPaths).not.toContain(script);
    expect(ioProbe.ranges.some(({ path }) => path === replacedFile)).toBe(false);
    expect(
      ioProbe.ranges.some(
        ({ path }) => path.includes("directory-link") || path.includes("file-link"),
      ),
    ).toBe(false);
    expect(ioProbe.ranges.some(({ path }) => path.includes("nonregular"))).toBe(false);
    expect(ioProbe.ranges.some(({ path }) => path.includes("oversized"))).toBe(true);
    expect(existsSync(scriptMarker)).toBe(false);

    ioProbe.openedPaths.length = 0;
    const disabledOnly = await discoverSkillMetadata({
      declaredRoots: [root],
      effectiveEnabledSkillIds: [],
    });
    expect(disabledOnly).toEqual({ skills: [], diagnostics: [] });
    expect(ioProbe.openedPaths).toEqual([]);
  } finally {
    ioProbe.afterOpen = undefined;
    await rm(temporary, { recursive: true, force: true });
  }
});
