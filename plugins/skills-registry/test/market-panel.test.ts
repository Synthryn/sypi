import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createHarness,
  GET_DESTINATION,
  gitRepository,
  skillFile,
  type FakeIndex,
  type IndexAnswer,
} from "./harness.ts";
import { fixture } from "./market.test.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const ok = (body: string): IndexAnswer => ({ statusCode: 200, body });
const recorded: FakeIndex = (path) => {
  if (path.startsWith("search?q=react")) return ok(fixture("search-react.json"));
  if (path === "skills/all-time/0") return ok(fixture("all-time.json"));
  if (path === "skills/trending/0") return ok(fixture("trending.json"));
  if (path === "download/vercel-labs/skills/find-skills")
    return ok(fixture("download-find-skills.json"));
  return { statusCode: 404, body: "" };
};

/** A panel with the index connected and `vercel-labs/skills` hosted as a local git repository. */
function setup(index: FakeIndex = recorded, connected = true) {
  const h = createHarness(null, index);
  cleanups.push(h.cleanup);
  const skill = JSON.parse(fixture("download-find-skills.json")).files[0].contents as string;
  const repo = gitRepository(
    h.root,
    { "skills/find-skills/SKILL.md": skill, "skills/find-skills/extra.md": "more\n" },
    "hosted/vercel-labs/skills.git",
  );
  h.configure(
    connected
      ? { destinations: [GET_DESTINATION], repositoryBase: `file://${h.root}/hosted/` }
      : { repositoryBase: `file://${h.root}/hosted/` },
  );
  return { h, repo };
}

describe("marketplace browsing", () => {
  it("says how to connect the index and makes no request until it is", async () => {
    const { h } = setup(recorded, false);
    await h.command("market");
    expect(h.panel()).toContain("Connect an HTTP API");
    expect(h.requests).toEqual([]);
  });

  it("refuses a destination that does not cover the index", async () => {
    const { h } = setup();
    h.configure({ destinations: [{ ...GET_DESTINATION, url: "https://example.org/api/" }] });
    await h.command("market");
    expect(h.panel()).toContain("No GET destination covers https://skills.sh/api/");
    expect(h.requests).toEqual([]);
  });

  it("opens on the popular list and searches as the box changes", async () => {
    const { h } = setup();
    await h.command("market");
    expect(h.requests).toEqual(["skills/all-time/0"]);
    expect(h.panel()).toContain("Popular");
    expect(h.panel()).toContain("vercel-labs/skills · 4.6M installs · official");
    expect(h.node("search")?.live).toBe(true);

    await h.type("r");
    expect(h.panel()).toContain("Type at least 2 characters");
    expect(h.requests).toEqual(["skills/all-time/0", "skills/all-time/0"]);

    await h.type("react");
    expect(h.requests.at(-1)).toBe("search?q=react");
    expect(h.panel()).toContain('6 results for "react"');
    expect(h.panel()).toContain("vercel-react-best-practices");
    expect(h.panel()).toContain("944K installs");
  });

  it("browses trending, and Enter in a list searches the whole index", async () => {
    const { h } = setup();
    await h.command("market");
    await h.pick("trending");
    expect(h.requests.at(-1)).toBe("skills/trending/0");
    await h.type("react");
    expect(h.panel()).toContain('results for "react"');
    expect(h.node("mode")).toMatchObject({ selectedId: "market" });
  });

  it("keeps the local search box local and not live", async () => {
    const { h } = setup();
    await h.command("installed");
    expect(h.node("search")?.live).toBeUndefined();
    expect(h.requests).toEqual([]);
  });

  it("reports an index failure and keeps the panel usable", async () => {
    const { h } = setup(() => ({ statusCode: 503, body: "" }));
    await h.command("market");
    expect(h.panel()).toContain("The skills index answered 503.");
    expect(h.node("search")).toBeDefined();
  });

  it("refuses a response the host cut short", async () => {
    const { h } = setup(() => ({ statusCode: 200, body: "{", truncated: true }));
    await h.command("market");
    expect(h.panel()).toContain("larger than the host allows");
  });
});

describe("skill detail and install", () => {
  it("shows publisher, installs, source and a SKILL.md preview", async () => {
    const { h } = setup();
    await h.command("market");
    await h.pressId("market-0-details");
    expect(h.requests.at(-1)).toBe("download/vercel-labs/skills/find-skills");
    const panel = h.panel();
    expect(panel).toContain("name: find-skills\ndescription: Helps");
    expect(panel).toContain("by vercel-labs");
    expect(panel).toContain("4.6M installs  ·  official");
    expect(panel).toContain("skills.sh/vercel-labs/skills/find-skills");
    expect(panel).toContain("name: find-skills");
    expect(panel).toContain("Review and install");
    await h.press("Close details");
    expect(h.panel()).not.toContain("by vercel-labs");
  });

  it("explains a package too large to preview and still offers the review", async () => {
    const { h } = setup((path) =>
      path.startsWith("download/")
        ? { statusCode: 200, body: "{", truncated: true }
        : recorded(path),
    );
    await h.command("market");
    await h.pressId("market-0-details");
    expect(h.panel()).toContain("No preview from the index");
    expect(h.hasButton("Review and install")).toBe(true);
  });

  it("opens the review sheet with files and digest, and writes only after confirmation", async () => {
    const { h } = setup();
    await h.command("market");
    await h.pressId("market-0-details");
    await h.press("Review and install");
    expect(h.panel()).toContain("Review before installing");
    expect(h.panel()).toContain("extra.md");
    expect(h.panel()).toMatch(/sha256:[0-9a-f]{12}/u);
    expect(h.panel()).not.toContain("Close details");
    expect(existsSync(join(h.skills, "find-skills"))).toBe(false);

    await h.press("Install find-skills");
    expect(readFileSync(join(h.skills, "find-skills/extra.md"), "utf8")).toBe("more\n");
    await h.pick("market");
    expect(h.panel()).toContain("✓ installed");
  });

  it("cancelling the review installs nothing", async () => {
    const { h } = setup();
    await h.command("market");
    await h.pressId("market-0-details");
    await h.press("Review and install");
    await h.press("Cancel");
    expect(existsSync(h.skills)).toBe(false);
  });

  it("does not offer install for a source that is not a GitHub repository", async () => {
    const entry = { source: "docs.example.com", skillId: "guide", name: "guide", installs: 5 };
    const { h } = setup((path) =>
      path.startsWith("download/")
        ? { statusCode: 404, body: "" }
        : ok(JSON.stringify({ skills: [entry] })),
    );
    await h.command("market");
    await h.pressId("market-0-details");
    expect(h.panel()).toContain("not a GitHub repository");
    expect(h.hasButton("Review and install")).toBe(false);
    expect(h.requests.some((path) => path.startsWith("download/"))).toBe(false);
  });

  it("never replaces a folder it did not install", async () => {
    const { h } = setup();
    await h.command("market");
    mkdirSync(join(h.skills, "find-skills"), { recursive: true });
    writeFileSync(join(h.skills, "find-skills/SKILL.md"), skillFile("find-skills", "mine"));
    await h.pick("market");
    await h.pressId("market-0-details");
    expect(h.panel()).toContain("a folder with this name exists");
    expect(h.hasButton("Review and install")).toBe(false);
  });
});

describe("what the host's frame contract accepts", () => {
  it("a search with no results", async () => {
    const { h } = setup((path) =>
      path.startsWith("search") ? ok('{"skills":[]}') : recorded(path),
    );
    await h.command("market");
    await h.type("nothing here");
    expect(h.panel()).toContain('0 results for "nothing here"');
  });
});
