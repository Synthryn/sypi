import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { configuration } from "../src/config.ts";
import { Refusal, VaultConsumer, type Request } from "../src/consumer.ts";

const base = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-vault-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, "notes");
const outside = join(base, "outside");

const NOTES: Record<string, string> = {
  "Home.md": "# Home\n\nSee [[Projects/Alpha]] and [[Beta|the beta]] and [[Ghost]].\n#top\n",
  "Projects/Alpha.md": [
    "---",
    "tags: [project, work/alpha]",
    "status: active",
    "aliases:",
    "  - A",
    "---",
    "# Alpha",
    "## Tasks",
    "- [ ] ship it",
    "- [x] plan it",
    "Links [Beta](../Beta.md) and `[[NotALink]]` here.",
    "```",
    "[[Fenced]] #notatag",
    "```",
    "",
  ].join("\n"),
  "Beta.md": "Back to [[Home#Home]]. #idea #2024\n",
  "Lonely.md": "nobody links here #idea\n",
  "2024-05-01.md": "Daily entry\n",
  ".obsidian/app.json": "{}",
};
for (const [path, text] of Object.entries(NOTES)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
mkdirSync(outside);
writeFileSync(join(outside, "secret.md"), "outside secret\n");
symlinkSync(outside, join(root, "escape"));
utimesSync(join(root, "Lonely.md"), new Date("2020-01-01"), new Date("2020-01-01"));

const scope = { profileId: "profile", configRevision: "rev" } as PluginHostScope;
const instance = { instanceId: "instance", profileId: "profile" } as unknown as PluginHostInstance;
let settings: unknown = { vaults: [root] };
const request = (async (method: string) => {
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  throw new Error(`Unexpected host call ${method}`);
}) as Request;
const consumer = new VaultConsumer(instance, request, () => new Date(2024, 4, 1));

const text = async (path: string, query = "") =>
  ((await consumer.invoke("occ", scope, "address", { path, query })) as { text: string }).text;
const write = async (path: string, content: string) =>
  (
    (await consumer.invoke("occ", scope, "address-write", {
      path,
      query: "",
      content,
    })) as {
      text: string;
    }
  ).text;

describe("reading", () => {
  it("lists the vaults named by the settings, then the notes and folders of one", async () => {
    expect(await text("")).toContain("Vaults: notes");
    const list = await text("notes");
    expect(list).toContain("Projects/");
    expect(list).toContain("Home.md");
    expect(list).not.toContain(".obsidian");
    expect(await text("notes/Projects")).toContain("Projects/Alpha.md");
  });

  it("reads a note with or without .md, and refuses a missing vault or note", async () => {
    expect(await text("notes/Home")).toContain("See [[Projects/Alpha]]");
    expect(await text("notes/Home.md")).toContain("See [[Projects/Alpha]]");
    await expect(text("other/Home")).rejects.toThrow(/No vault other/u);
    await expect(text("notes/Nothing")).rejects.toThrow(/No note Nothing/u);
  });

  it("finds backlinks from wikilinks, aliases, headings and relative Markdown links", async () => {
    expect(await text("notes/Beta", "op=backlinks")).toBe("Home.md:3\nProjects/Alpha.md:11");
    expect(await text("notes/Projects/Alpha", "op=backlinks")).toBe("Home.md:3");
    expect(await text("notes/Lonely", "op=backlinks")).toMatch(
      /No notes in notes link to Lonely.md/u,
    );
    const links = await text("notes/Home", "op=links");
    expect(links).toContain("Projects/Alpha -> Projects/Alpha.md");
    expect(links).toContain("Ghost -> (unresolved)");
  });

  it("collects tags from text and front matter, not from code or numbers, and finds nested ones", async () => {
    expect(await text("notes/Projects/Alpha", "op=tags")).toBe("#project\n#work/alpha");
    expect(await text("notes/Beta", "op=tags")).toBe("#idea");
    const tags = await text("notes", "op=tags");
    expect(tags).toContain("#idea  2");
    expect(tags).not.toContain("notatag");
    expect(tags).not.toContain("2024");
    expect(await text("notes", "op=tag&name=work")).toContain("Projects/Alpha.md");
    expect(await text("notes", "op=tag&name=%23idea")).toMatch(
      /Beta.md\nLonely.md|Lonely.md\nBeta.md/u,
    );
  });

  it("lists tasks of a note and open or done tasks of the vault", async () => {
    expect(await text("notes/Projects/Alpha", "op=tasks")).toBe(
      "line 9: [ ] ship it\nline 10: [x] plan it",
    );
    expect(await text("notes", "op=tasks")).toContain("Projects/Alpha.md:9  [ ] ship it");
    expect(await text("notes", "op=tasks")).not.toContain("plan it");
    expect(await text("notes", "op=tasks&status=done")).toContain("plan it");
  });

  it("finds orphans and unresolved links, ignoring links inside code", async () => {
    const orphans = await text("notes", "op=orphans");
    expect(orphans).toContain("Lonely.md");
    expect(orphans).toContain("2024-05-01.md");
    expect(orphans).not.toContain("Beta.md");
    const unresolved = await text("notes", "op=unresolved");
    expect(unresolved).toContain("Ghost  <- Home.md:3");
    expect(unresolved).not.toContain("Fenced");
    expect(unresolved).not.toContain("NotALink");
  });

  it("answers outline, properties, wordcount, search, recents, vault properties and the daily note", async () => {
    expect(await text("notes/Projects/Alpha", "op=outline")).toBe(
      "Alpha (line 7)\n  Tasks (line 8)",
    );
    expect(await text("notes/Projects/Alpha", "op=properties")).toBe(
      "tags: project, work/alpha\nstatus: active\naliases: A",
    );
    expect(await text("notes/Lonely", "op=wordcount")).toMatch(/^4 words/u);
    expect(await text("notes", "op=search&q=ship")).toContain("Projects/Alpha.md:9  - [ ] ship it");
    expect(await text("notes", "op=search&q=ship nobody")).toMatch(/^0 results/u);
    const recents = (await text("notes", "op=recents&limit=2")).split("\n");
    expect(recents.at(-1)).toMatch(/more/u);
    expect(await text("notes", "op=recents")).toMatch(/2020-01-01.*Lonely.md$/mu);
    expect(await text("notes", "op=properties")).toContain("status  1");
    expect(await text("notes", "op=properties&key=status")).toContain("Projects/Alpha.md  active");
    expect(await text("notes", "op=daily")).toContain("Daily entry");
    expect(await text("notes", "op=daily&date=2024-05-02")).toMatch(
      /No daily note for 2024-05-02/u,
    );
  });

  it("refuses an op that does not fit, and a path that leaves the vault", async () => {
    await expect(text("notes", "op=backlinks")).rejects.toThrow(/op for a vault/u);
    await expect(text("notes/Home", "op=orphans")).rejects.toThrow(/op for a note/u);
    await expect(text("notes/../outside/secret")).rejects.toThrow(/not a path inside/u);
    await expect(text("notes/escape/secret")).rejects.toThrow(/outside the notes vault/u);
    expect(await text("notes/Home", "op=wordcount")).toMatch(/words/u);
  });
});

describe("writing", () => {
  it("creates and replaces a note inside the vault", async () => {
    expect(await write("notes/Projects/New", "# New\n")).toBe(
      "Created notes/Projects/New.md (6 bytes)",
    );
    expect(readFileSync(join(root, "Projects/New.md"), "utf8")).toBe("# New\n");
    expect(await write("notes/Projects/New.md", "# Newer\n")).toMatch(
      /^Replaced notes\/Projects\/New.md/u,
    );
    expect(readFileSync(join(root, "Projects/New.md"), "utf8")).toBe("# Newer\n");
    expect(await write("notes/Deep/er/Note", "x")).toMatch(/^Created/u);
    expect(await text("notes/Projects/New")).toBe("# Newer\n");
  });

  it("refuses ../ escapes, absolute paths, symlinks out, hidden folders and unknown vaults, writing nothing", async () => {
    const attempts = [
      "notes/../escaped",
      "notes/Projects/../../escaped",
      "notes/escape/planted",
      "notes/.obsidian/plugin",
    ];
    for (const path of attempts)
      await expect(write(path, "planted")).rejects.toBeInstanceOf(Refusal);
    await expect(write("elsewhere/Note", "x")).rejects.toThrow(/No vault elsewhere/u);
    await expect(write("notes", "x")).rejects.toThrow(/Name a note/u);
    expect(existsSync(join(base, "escaped.md"))).toBe(false);
    expect(existsSync(join(outside, "planted.md"))).toBe(false);
    expect(existsSync(join(root, ".obsidian/plugin.md"))).toBe(false);
    expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("outside secret\n");
    // The control: a note in a real folder of the same vault is still written.
    expect(await write("notes/Projects/Control", "ok")).toMatch(/^Created/u);
  });

  it("never writes through a link already at its temporary name", async () => {
    symlinkSync(join(outside, "secret.md"), join(root, `.Trap.md.${process.pid}.tmp`));
    await expect(write("notes/Trap", "planted")).rejects.toThrow(/EEXIST/u);
    expect(readFileSync(join(outside, "secret.md"), "utf8")).toBe("outside secret\n");
  });

  it("refuses to replace a folder with a note", async () => {
    await expect(write("notes/Projects.md", "x")).resolves.toMatch(/^Created/u);
    mkdirSync(join(root, "Dir.md"));
    await expect(write("notes/Dir.md", "x")).rejects.toThrow(/is a folder/u);
  });
});

describe("settings", () => {
  it("expects absolute folders and a daily folder inside the vault", () => {
    expect(configuration({ vaults: ["/a/b"], dailyFolder: "Daily/" })).toMatchObject({
      dailyFolder: "Daily",
    });
    expect(() => configuration({ vaults: ["relative/path"] })).toThrow(/absolute/u);
    expect(() => configuration({ dailyFolder: "../x" })).toThrow(/inside the vault/u);
    expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/u);
  });

  it("says when no vault is set and lists a folder that is missing", async () => {
    settings = { vaults: [] };
    expect(await text("")).toMatch(/No vaults are set/u);
    settings = { vaults: [join(base, "gone"), root] };
    const listing = await text("");
    expect(listing).toContain("(missing folder");
    expect(listing).toContain("Vaults: notes");
    settings = { vaults: [root] };
  });
});

describe("listing and size", () => {
  const list = async () =>
    (
      (await consumer.invoke("occ", scope, "address-list", { path: "", query: "" })) as {
        entries: { path: string; detail: string }[];
      }
    ).entries.map((entry) => entry.path);

  it("lists notes as readable addresses, without hidden folders or non-notes", async () => {
    const paths = await list();
    expect(paths).toContain("notes/Home");
    expect(paths).toContain("notes/Projects/Alpha");
    expect(paths.some((path) => path.includes(".obsidian"))).toBe(false);
    expect(await text(paths[0] as string)).not.toBe("");
  });

  it("refuses to read a note over the size limit and still reads a small one", async () => {
    writeFileSync(join(root, "Huge.md"), `# Huge\n${"x".repeat(2000)}\n`);
    settings = { vaults: [root], maxNoteBytes: 1024 };
    try {
      await expect(text("notes/Huge")).rejects.toThrow(/byte note limit/u);
      expect(await text("notes/Beta")).toContain("Back to");
    } finally {
      settings = { vaults: [root] };
    }
    expect(await text("notes/Huge")).toContain("# Huge");
  });
});

describe("paging", () => {
  it("cuts a note larger than one host string with a continuation, and reassembles it exactly", async () => {
    const big = Array.from({ length: 2500 }, (_, i) => `line ${i} é€`).join("\n");
    writeFileSync(join(root, "Paged.md"), big);
    let rebuilt = "";
    let query = "";
    let pages = 0;
    for (; ; pages++) {
      const page = await text("notes/Paged", query);
      expect(Buffer.byteLength(page)).toBeLessThanOrEqual(16_384);
      const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(page);
      rebuilt += cut ? page.slice(0, cut.index) : page;
      if (!cut) break;
      query = `offset=${cut[1]}`;
    }
    expect(pages).toBeGreaterThan(1);
    expect(rebuilt).toBe(big);
    await expect(text("notes/Paged", "offset=9999999")).rejects.toThrow(/past the end/u);
    rmSync(join(root, "Paged.md"));
  });
});
