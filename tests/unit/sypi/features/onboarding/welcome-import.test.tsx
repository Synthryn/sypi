import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inMemoryTransfer } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { freshRoot, gate, mountOnboarding, onboardingAdmin, type Mounted } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";
import { SPINNER } from "../testing.tsx";

const scratch: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const until = (m: Mounted, text: string): Promise<void> =>
  eventually(async () => {
    await m.settle();
    expect(m.frame()).toContain(text);
  });

/** The footer row of the import step once Next has turned into Preview import. */
const previewFooter = (m: Mounted): string =>
  m
    .frame()
    .split("\n")
    .find((row) => row.includes("Preview import")) ?? "";
/** SyTUI draws this mark on a button whose action is still running. */
const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

/** A 5 s welcome, started: this terminal never answers the graphics probe, so the intro waits out its 2.5 s grace first. */
async function playing(): Promise<Mounted> {
  // Only the test moves the clock: the art stays where this leaves it, however slow the machine is.
  vi.useFakeTimers();
  const m = await mountOnboarding(freshRoot("[onboarding]\nintroMs = 5000\n", true));
  await vi.advanceTimersByTimeAsync(2600);
  await m.settle();
  return m;
}

describe("onboarding welcome", () => {
  it.each(["{Enter}", "{ArrowRight}"])(
    "%s while the art is still moving ends it and acts at once",
    async (key) => {
      const m = await playing();
      await m.keys(key);
      expect(m.frame()).toContain("Choose a starter");
    },
  );

  it("Escape while the art is still moving leaves at once", async () => {
    const m = await playing();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("Welcome");
  });

  it("nothing moves while the art plays: the title and words sit on the rows the finished welcome uses", async () => {
    const moving = (await playing()).frame();
    const still = (await mountOnboarding(freshRoot())).frame();
    expect(rowOf(still, "Welcome to SyPi")).toBeGreaterThan(0);
    expect(rowOf(moving, "Welcome to SyPi")).toBe(rowOf(still, "Welcome to SyPi"));
  });

  it("reduced motion shows the finished welcome and the first key moves on", async () => {
    const m = await mountOnboarding(freshRoot());
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });

  it("a zero-length intro is the same as none", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\nintroMs = 0\n", true));
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });
});

describe("onboarding starter choice", () => {
  it("the blank choice is an import on a first run and keeps the profile when run again", async () => {
    const first = await mountOnboarding(freshRoot());
    await first.keys("{ArrowRight}");
    expect(first.frame()).toContain("Import a profile");
    expect(first.frame()).not.toContain("Keep my current profile");
    const again = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await again.actions.run("onboarding.run");
    await again.settle();
    await again.view.user.press(again.view.getByText(/Get started/u));
    expect(again.frame()).toContain("Keep my current profile");
    expect(again.frame()).not.toContain("Import a profile");
  });

  it("each card says how much it asks for and who it is for", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}");
    const frame = m.frame();
    for (const line of ["Edits files", "Read only", "Notes only", "Nothing allowed"])
      expect(frame).toContain(line);
    expect(frame).toContain("The safest way to try SyPi");
    expect(frame.toLowerCase()).not.toContain("grant");
  });
});

describe("onboarding import: a tree of what other tools left", () => {
  const found: { home: string; project: string }[] = [];
  const machine = (skills = 1) => {
    const root = mkdtempSync(join(tmpdir(), "sypi-found-"));
    scratch.push(root);
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(home, ".codex", "AGENTS.md"), "Prefer small commits.");
    writeFileSync(join(home, ".claude", "CLAUDE.md"), "Be kind.");
    for (let i = 0; i < skills; i += 1) {
      const name = i === 0 ? "review" : `skill-${i}`;
      mkdirSync(join(home, ".claude", "skills", name), { recursive: true });
      writeFileSync(
        join(home, ".claude", "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Helps\n---\nRead it twice.`,
      );
    }
    writeFileSync(join(project, "AGENTS.md"), "Run the tests.");
    found.push({ home, project });
    return { home, project };
  };
  const mount = async (rows = 50, toml = "", skills = 1, columns = 100, noColor = false) => {
    const transfer = inMemoryTransfer({}, undefined, machine(skills));
    const admin = { ...onboardingAdmin(), transfer };
    const m = await mountOnboarding(freshRoot(toml), undefined, admin, undefined, {
      columns,
      rows,
      style: { noColor },
    });
    await m.keys("{ArrowRight}{ArrowRight}");
    await until(m, "Import everything from .codex and .claude");
    return m;
  };

  it("shows the found files under their folders, with no path field", async () => {
    const m = await mount();
    const frame = m.frame();
    for (const shown of ["~/.codex", "~/.claude", "skills", "CLAUDE.md"])
      expect(frame).toContain(shown);
    expect(frame).not.toContain("path of the file");
  });

  it("the first row picks everything from .codex and .claude but not the project's files", async () => {
    const m = await mount();
    await m.keys(" ");
    expect(m.frame()).toContain("3 picked");
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).toContain("Confirm import");
    await m.keys("{Escape}");
    await m.keys(" ");
    expect(m.frame()).not.toContain("picked");
  });

  it("Left goes up to the folder and closes it, Right opens it; Space on a folder picks what it holds", async () => {
    const m = await mount();
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown}");
    await m.keys("{ArrowLeft}{ArrowLeft}");
    expect(m.frame()).toContain("Bring your settings");
    expect(m.frame()).not.toContain("CLAUDE.md");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("CLAUDE.md");
    await m.keys(" ");
    expect(m.frame()).toContain("2 picked");
  });

  it("a long folder ends in Load more, which shows the next page", async () => {
    const m = await mount(50, "[onboarding]\nfoundRows = 3\n", 5);
    await m.keys("{ArrowDown}{ArrowDown}{ArrowRight}");
    expect(m.frame()).toContain("Load more (2)");
    expect(m.frame()).not.toContain("skill-3");
    await m.view.user.press(m.view.getByText(/Load more \(2\)/u));
    expect(m.frame()).toContain("skill-4");
    expect(m.frame()).not.toContain("Load more");
  });

  it("the highlighted row stays on screen in a short terminal", async () => {
    const m = await mount(24, "[onboarding]\nfoundRows = 40\n", 12);
    await m.keys("{ArrowDown}{ArrowDown}{ArrowRight}");
    expect(m.frame()).not.toContain("This project");
    for (let i = 0; i < 20; i += 1) await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("This project");
    expect(m.frame()).toContain("Continue");
  });

  it("previews a picked file, Escape cancels, then confirm makes an independent copy", async () => {
    const m = await mount();
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Import cancelled");
    expect(m.frame()).toContain("1 picked");
    expect(m.admin.transfer.imported).toEqual([]);
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    await m.keys("{Enter}");
    await until(m, "Imported into the profile “Imported”, which is now active.");
    expect(m.admin.transfer.imported[0]?.view.document.instructions.text).toBe("Be kind.");
  });

  it("a long preview in a short window still shows how to confirm it", async () => {
    const m = await mount(20, "", 12);
    await m.keys(" ");
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).toContain("Show rest");
    expect(m.frame()).toContain("Cancel import");
    await eventually(async () => {
      if (!m.frame().includes("Confirm import")) await m.keys("{Enter}");
      expect(m.frame()).toContain("Confirm import");
    });
    expect(m.admin.transfer.imported).toEqual([]);
  });

  it("an open preview offers only Confirm and Cancel, and Tab stops only on buttons you can see", async () => {
    const m = await mount();
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).not.toContain("Continue");
    const stops: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      await m.keys("{Tab}");
      const at = m.focused();
      const middle = at === null ? "" : (m.frame().split("\n")[at.row + (at.height >> 1)] ?? "");
      stops.push(
        at === null
          ? ""
          : middle
              .slice(at.column, at.column + at.width)
              .replaceAll(/[\u2590\u258c\u2502\s]+/gu, " ")
              .trim(),
      );
    }
    expect(stops).toEqual(["Cancel import", "Confirm import", "Cancel import", "Confirm import"]);
  });

  it("Tab goes round only the buttons, each one showing its ring, with or without picks", async () => {
    for (const pick of [false, true]) {
      const m = await mount(40, "", 1, 120);
      if (pick) await m.keys(" ");
      const stops: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        await m.keys("{Tab}");
        const at = m.focused();
        const middle = at === null ? "" : (m.frame().split("\n")[at.row + (at.height >> 1)] ?? "");
        // A focused quiet button wears a ring frame; a one-row filled one shows its focus as a deeper
        // tint, since a ring around it on cells would be two lone bars.
        stops.push(
          at === null
            ? ""
            : middle
                .slice(Math.max(0, at.column - 1), at.column + at.width + 1)
                .trim()
                .replace(/\s+/gu, " "),
        );
      }
      const next = pick ? "Preview import Enter " : "Continue Enter ";
      expect(stops).toEqual([
        "\u2502 \u2039 Back \u2502",
        "\u2502 Skip \u2502",
        `\u2502 ${next}\u2502`,
        "\u2590 Skip setup \u258c",
        "\u2502 \u2039 Back \u2502",
      ]);
    }
  });

  it("says it is looking while the scan is out, then shows what it found", async () => {
    const transfer = inMemoryTransfer({}, undefined, machine());
    const scan = gate();
    const read = transfer.scanSources.bind(transfer);
    transfer.scanSources = async () => {
      await scan.promise;
      return read();
    };
    const m = await mountOnboarding(freshRoot(), undefined, {
      ...onboardingAdmin(),
      transfer,
    });
    await m.keys("{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Looking for settings on this computer…");
    scan.resolve();
    await until(m, "Import everything from .codex and .claude");
    expect(m.frame()).not.toContain("Looking for settings");
  });

  it("Preview import shows it is working at once, and a second Enter sends nothing more", async () => {
    const m = await mount();
    const preview = gate();
    const read = m.admin.transfer.previewItems.bind(m.admin.transfer);
    let calls = 0;
    m.admin.transfer.previewItems = async (items) => {
      calls += 1;
      await preview.promise;
      return read(items);
    };
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    expect(previewFooter(m)).not.toMatch(SPINNER);
    await m.keys("{Enter}");
    expect(previewFooter(m)).toMatch(SPINNER);
    await m.keys("{Enter}");
    expect(calls).toBe(1);
    preview.resolve();
    await until(m, "Nothing committed");
    expect(m.frame()).not.toMatch(SPINNER);
  });

  it("confirming an import shows it is working at once, and a second Enter imports nothing more", async () => {
    const m = await mount();
    const imported = gate();
    const write = m.admin.transfer.confirmImport.bind(m.admin.transfer);
    let calls = 0;
    m.admin.transfer.confirmImport = async (preview, name) => {
      calls += 1;
      await imported.promise;
      return write(preview, name);
    };
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).not.toMatch(SPINNER);
    await m.keys("{Enter}");
    expect(m.frame()).toMatch(SPINNER);
    await m.keys("{Enter}");
    expect(calls).toBe(1);
    imported.resolve();
    await until(m, "Imported into the profile “Imported”, which is now active.");
    expect(calls).toBe(1);
    expect(m.admin.transfer.imported).toHaveLength(1);
  });

  it("a refused preview keeps its reason on screen, writes nothing, and keeps the picks", async () => {
    const m = await mount();
    m.admin.transfer.previewItems = () =>
      Promise.resolve({
        ok: false,
        reason: "CLAUDE.md: the file is no longer readable",
      });
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    await m.keys("{Enter}");
    await until(m, "the file is no longer readable");
    expect(m.frame()).not.toContain("Nothing committed");
    expect(m.frame()).toContain("1 picked");
    expect(m.admin.transfer.imported).toEqual([]);
  });

  it("with nothing picked Enter goes on, and the profile name an import makes is a setting", async () => {
    const m = await mount(50, '[onboarding]\nimportName = "From elsewhere"\n');
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Sign in to providers");
    await m.keys("{ArrowLeft}");
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    await m.keys("{Enter}");
    await until(m, "Imported into the profile “From elsewhere”, which is now active.");
    expect(m.admin.transfer.imported[0]?.name).toBe("From elsewhere");
  });

  it("clicking a found file picks it and Next turns into Preview", async () => {
    const m = await mount();
    await m.view.user.press(m.view.getByText(/CLAUDE\.md/u));
    expect(m.frame()).toContain("1 picked");
    expect(m.frame()).toContain("Preview import");
  });
});
