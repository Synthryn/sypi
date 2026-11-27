import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, gitRepository, skillFile, write } from "./harness.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function setup(settings: unknown = null) {
  const harness = createHarness(settings);
  cleanups.push(harness.cleanup);
  return harness;
}
const repoFiles = {
  "skills/review/SKILL.md": skillFile("review", "Review a change before merging", "Read the diff."),
  "skills/review/checklist.md": "- tests\n- naming\n",
  "skills/deploy/SKILL.md": skillFile("deploy", "Ship a release to production"),
  "README.md": "not a skill",
};

describe("install from a git repository", () => {
  it("lists what the repo offers, reviews files and digest, and writes only after confirmation", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    await h.command(`install ${repo.url}`);
    expect(h.panel()).toContain("offers 2 skills");
    expect(h.panel()).toContain("Review and install");
    expect(existsSync(h.skills)).toBe(false);

    await h.command(`install ${repo.url} review`);
    expect(h.panel()).toContain("Review before installing");
    expect(h.panel()).toContain("checklist.md");
    expect(h.panel()).toMatch(/sha256:[0-9a-f]{12}/u);
    expect(h.panel()).toContain("Read the diff.");
    expect(existsSync(join(h.skills, "review"))).toBe(false);

    await h.press("Install review");
    expect(readFileSync(join(h.skills, "review/checklist.md"), "utf8")).toContain("naming");
    expect(existsSync(join(h.skills, "deploy"))).toBe(false);
    expect(h.panel()).toContain("Installed review");
    expect(h.panel()).toContain("Installed in .agents/skills (1)");
    expect(h.hasButton("Remove")).toBe(true);
  });

  it("cancelling a review leaves the folder alone", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    await h.command(`install ${repo.url} deploy`);
    await h.press("Cancel");
    expect(existsSync(h.skills)).toBe(false);
    expect(h.panel()).toContain("Cancelled: deploy");
  });

  it("shows a diff for an update and applies it only on confirmation", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    await h.command(`install ${repo.url} review`);
    await h.press("Install review");
    await h.command("update");
    expect(h.panel()).toContain("0 updates to review, 1 up to date");

    repo.commit({
      "skills/review/SKILL.md": skillFile("review", "Review a change", "Read the diff twice."),
    });
    await h.command("update review");
    expect(h.panel()).toContain("Update review");
    expect(h.panel()).toContain("changed SKILL.md");
    expect(h.panel()).toContain("+Read the diff twice.");
    expect(h.panel()).toContain("-Read the diff.");
    expect(readFileSync(join(h.skills, "review/SKILL.md"), "utf8")).toContain("Read the diff.\n");

    await h.press("Update review");
    expect(readFileSync(join(h.skills, "review/SKILL.md"), "utf8")).toContain("twice");
    expect(h.panel()).toContain("Updated review");
  });

  it("refuses an update when the installed copy was edited after the review", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    await h.command(`install ${repo.url} review`);
    await h.press("Install review");
    repo.commit({ "skills/review/SKILL.md": skillFile("review", "Review a change", "New text.") });
    await h.command("update");
    write(h.skills, { "review/SKILL.md": skillFile("review", "Mine", "Local edit.") });
    await h.press("Update review");
    expect(h.panel()).toContain("changed on disk after the review");
    expect(readFileSync(join(h.skills, "review/SKILL.md"), "utf8")).toContain("Local edit.");
  });

  it("removes only skills it installed, after a review", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    write(h.skills, { "mine/SKILL.md": skillFile("mine", "Hand written") });
    await h.command(`install ${repo.url} deploy`);
    await h.press("Install deploy");
    await h.command("remove mine");
    expect(h.panel()).toContain("was not installed by the skills registry");
    expect(h.panel()).toContain("Added by hand");

    await h.press("Remove");
    expect(h.panel()).toContain("Deletes this skill folder");
    expect(existsSync(join(h.skills, "deploy"))).toBe(true);
    await h.press("Remove deploy");
    expect(existsSync(join(h.skills, "deploy"))).toBe(false);
    expect(existsSync(join(h.skills, "mine/SKILL.md"))).toBe(true);
  });

  it("will not replace a folder it did not install", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    write(h.skills, { "deploy/SKILL.md": skillFile("deploy", "Mine") });
    await h.command(`install ${repo.url} deploy`);
    expect(h.panel()).toContain("was not installed by the skills registry");
    expect(readFileSync(join(h.skills, "deploy/SKILL.md"), "utf8")).toContain("Mine");
  });
});

describe("sources and searching", () => {
  it("installs from a plain folder and searches the configured sources", async () => {
    const h = setup();
    const repo = gitRepository(h.root, repoFiles);
    const local = join(h.root, "local");
    write(local, { "notes/SKILL.md": skillFile("notes", "Take meeting notes") });
    h.configure({
      sources: [repo.url, local, join(h.root, "missing")],
      skillsDirectory: "custom/skills",
    });
    await h.command("search release");
    expect(h.panel()).toContain("Ship a release");
    expect(h.panel()).not.toContain("Take meeting notes");
    expect(h.panel()).toContain("Could not read");

    await h.type("meeting");
    expect(h.panel()).toContain("Take meeting notes");
    await h.press("Review and install");
    await h.press("Install notes");
    expect(existsSync(join(h.workspace, "custom/skills/notes/SKILL.md"))).toBe(true);
    expect(h.panel()).toContain("Installed in custom/skills (1)");
  });

  it("explains how to set sources when none are configured", async () => {
    const h = setup();
    await h.command("search anything");
    expect(h.panel()).toContain("No search sources are set");
  });

  it.each([
    ["git://example.org/a.git", "https://"],
    ["https://user:secret@example.org/a.git", "password"],
    ["http://example.org/a.git", "https://"],
    ["ext::sh -c id", "https://"],
    ["https://example.org/a.git#--upload-pack=x", "plain branch"],
  ])("rejects the source %s before running git", async (source, reason) => {
    const h = setup();
    await h.command(`install ${source}`);
    expect(h.panel()).toContain(reason);
  });

  it("skips a skill with a symbolic link or a bad header and says why", async () => {
    const h = setup();
    const repo = gitRepository(h.root, {
      "good/SKILL.md": skillFile("good", "Fine"),
      "bad/SKILL.md": "no header",
      "linked/SKILL.md": skillFile("linked", "Has a link"),
    });
    symlinkSync("/etc/passwd", join(repo.path, "linked/passwd"));
    await h.command(`install ${repo.path}`);
    expect(h.panel()).toContain("bad: SKILL.md needs a lowercase hyphenated");
    expect(h.panel()).toContain("linked: passwd is a symbolic link");
    expect(h.panel()).toContain("Fine");
  });
});

describe("skill.create", () => {
  const draft = {
    name: "release-notes",
    description: "Write release notes from commits",
    body: "List user-visible changes.",
    files: [{ path: "templates/notes.md", content: "# Notes\n" }],
  };

  it("holds the draft for review and saves it only when the user confirms", async () => {
    const h = setup();
    const result = h.create(draft, 30000);
    await new Promise((done) => setTimeout(done, 50));
    expect(h.panel()).toContain("Save skill release-notes");
    expect(h.panel()).toContain("templates/notes.md");
    expect(existsSync(join(h.skills, "release-notes"))).toBe(false);
    await h.press("Save skill release-notes");
    await expect(result).resolves.toMatchObject({ status: "saved", name: "release-notes" });
    const text = readFileSync(join(h.skills, "release-notes/SKILL.md"), "utf8");
    expect(text).toContain("name: release-notes");
    expect(text).toContain("List user-visible changes.");
    expect(readFileSync(join(h.skills, "release-notes/templates/notes.md"), "utf8")).toBe(
      "# Notes\n",
    );
  });

  it("tells the model when the user cancels or does not answer", async () => {
    const h = setup();
    const cancelled = h.create(draft, 30000);
    await new Promise((done) => setTimeout(done, 50));
    await h.press("Cancel");
    await expect(cancelled).resolves.toMatchObject({ status: "discarded" });
    expect(existsSync(join(h.skills, "release-notes"))).toBe(false);
    await expect(h.create(draft, 3050)).resolves.toMatchObject({ status: "expired" });
    expect(existsSync(join(h.skills, "release-notes"))).toBe(false);
  });

  it.each([
    [{ ...draft, name: "Bad Name" }, "name must be"],
    [{ ...draft, files: [{ path: "../escape.md", content: "x" }] }, "safe relative path"],
    [{ ...draft, files: [{ path: "SKILL.md", content: "x" }] }, "safe relative path"],
    [{ ...draft, files: [{ path: "a\\b", content: "x" }] }, "safe relative path"],
  ])("refuses an unsafe draft", async (input, reason) => {
    const h = setup();
    await expect(h.create(input)).rejects.toThrow(reason);
  });

  it("will not draft over an existing skill", async () => {
    const h = setup();
    write(h.skills, { "release-notes/SKILL.md": skillFile("release-notes", "Existing") });
    await expect(h.create(draft)).rejects.toThrow("already exists");
  });
});
