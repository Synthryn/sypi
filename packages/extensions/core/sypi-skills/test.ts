import type * as NodeFs from "node:fs";
import {
  type PathLike,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  formatSkillsForPrompt,
  loadSkillsFromDir,
  type Skill,
} from "@synthryn/sypi-coding-agent/extension-api";

import {
  type RenderContext,
  type RenderedRegion,
  type SelectItem,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupActiveHarnesses, createHarness, Harness } from "../../../../test/harness.ts";
import extension, {
  buildSkillsMenu,
  createSkillsPicker,
  formatSearchHitDescription,
  PICKER_HINT,
  type SkillsAction,
} from "./index.ts";
import type * as InstallModule from "./install.ts";
import {
  type ExecFn,
  cloneRepo,
  discoverSkills,
  formatInstallCount,
  installPreview,
  installSkill,
  parseGitHubUrl,
  readOrigins,
  recordOrigin,
  sanitizeSkillName,
  searchGitHub,
  searchSkills,
  searchSkillsSh,
  seedBundledSkills,
} from "./install.ts";

afterEach(() => {
  cleanupActiveHarnesses();
});

/**
 * Load `install.ts` with `renameSync` rewired to fail for moves INTO `target`
 * — the cross-device/EPERM case the real filesystem will not reproduce on
 * demand. `failures` bounds how many of those moves throw, so a test can fail
 * only the swap (leaving the restore to work) or fail both.
 */
async function withFailingRename(target: string, failures: number): Promise<typeof InstallModule> {
  let thrown = 0;
  vi.resetModules();
  vi.doMock("node:fs", async (importOriginal) => {
    const real = await importOriginal<typeof NodeFs>();
    return {
      ...real,
      default: real,
      renameSync: (from: PathLike, to: PathLike): void => {
        if (String(to) === target && thrown < failures) {
          thrown += 1;
          throw new Error("EXDEV: cross-device link not permitted");
        }
        real.renameSync(from, to);
      },
    };
  });
  return import("./install.ts");
}

/** Harness whose ctx reports a switchable project-trust state (default trusted). */
class TrustHarness extends Harness {
  trusted = true;
  override get ctx(): ExtensionContext {
    return { ...super.ctx, isProjectTrusted: (): boolean => this.trusted };
  }
}

const DEMO_SKILL = `---
name: demo
description: a demo skill
---
Do the demo steps.
`;

function writeSkill(dir: string, content: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), content);
}

function writeProjectProfile(cwd: string, body: string): string {
  const path = join(cwd, ".sypi", "profile.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return path;
}

interface SkillCommandFixture {
  readonly name: string;
  readonly filePath: string;
}

async function loadWithSkillCommands(
  h: Harness,
  fixtures: readonly SkillCommandFixture[],
): Promise<void> {
  const api = h.pi;
  const decorated = new Proxy(api, {
    get(target, property, receiver): unknown {
      if (property !== "getCommands") return Reflect.get(target, property, receiver);
      return (): ReturnType<ExtensionAPI["getCommands"]> => [
        ...target.getCommands(),
        ...fixtures.map((fixture) => ({
          name: `skill:${fixture.name}`,
          description: `${fixture.name} fixture`,
          source: "skill" as const,
          sourceInfo: {
            path: fixture.filePath,
            source: "test",
            scope: "user" as const,
            origin: "top-level" as const,
          },
        })),
      ];
    },
  });
  extension(decorated);
}

/** A minimal Pi `Skill` object, as Pi's native loader would produce. */
function nativeSkill(name: string, description: string, filePath: string): Skill {
  return {
    name,
    description,
    filePath,
    baseDir: dirname(filePath),
    sourceInfo: { path: filePath, source: "auto", scope: "project", origin: "top-level" },
    disableModelInvocation: false,
  };
}

/** Assemble a system prompt the way Pi does, embedding its native skills block. */
function systemPromptWith(skills: Skill[]): string {
  return (
    "You are an expert coding assistant.\n\nGuidelines:\n- Be concise" +
    formatSkillsForPrompt(skills) +
    "\nCurrent date: 2026-07-13\nCurrent working directory: /tmp/x"
  );
}

/** Emit `resources_discover` and return the skill paths the extension hands Pi. */
async function discover(h: Harness): Promise<string[]> {
  const [result] = (await h.emit("resources_discover", {
    type: "resources_discover",
    cwd: h.cwd,
    reason: "startup",
  })) as Array<{ skillPaths?: string[] } | undefined>;
  return result?.skillPaths ?? [];
}

/** Run /skills with a command ctx carrying a `reload` stub; returns reload count. */
async function runSkills(h: Harness, args: string): Promise<number> {
  const command = h.commands.get("skills");
  if (command === undefined) throw new Error("skills command not registered");
  let reloads = 0;
  const ctx = {
    ...h.ctx,
    reload: async (): Promise<void> => {
      reloads += 1;
    },
  } as unknown as ExtensionCommandContext;
  await command.handler(args, ctx);
  return reloads;
}

async function emitBeforeAgentStart(h: Harness, systemPrompt: string): Promise<string | undefined> {
  const [result] = (await h.emit("before_agent_start", {
    type: "before_agent_start",
    prompt: "do a thing",
    systemPrompt,
    systemPromptOptions: {},
  })) as Array<{ systemPrompt: string } | undefined>;
  return result?.systemPrompt;
}

async function emitInput(h: Harness, text: string): Promise<unknown> {
  const results = await h.emit("input", { type: "input", text, source: "interactive" });
  return results.find((result) => {
    if (typeof result !== "object" || result === null || !("action" in result)) return false;
    const action = (result as { action?: unknown }).action;
    return action === "handled" || action === "transform";
  });
}

async function emitInlineInputThroughVerifiedExpansion(h: Harness, text: string): Promise<unknown> {
  const identified = (await emitInput(h, text)) as { action?: unknown; text?: unknown } | undefined;
  if (identified?.action !== "transform" || typeof identified.text !== "string") {
    return identified;
  }
  return emitInput(h, identified.text);
}

/** An expanded skill block in the exact shape Pi's `_expandSkillCommand` produces. */
function skillBlock(name: string, filePath: string, body: string): string {
  return (
    `<skill name="${name}" location="${filePath}">\n` +
    `References are relative to ${dirname(filePath)}.\n\n${body}\n</skill>`
  );
}

/** Emit `context` and return the (possibly replaced) messages result. */
async function emitContext(
  h: Harness,
  messages: unknown[],
): Promise<{ messages?: Array<{ role: string; content: unknown }> } | undefined> {
  const [result] = (await h.emit("context", { type: "context", messages })) as Array<
    { messages?: Array<{ role: string; content: unknown }> } | undefined
  >;
  return result;
}

describe("sypi-skills", () => {
  let h: Harness;
  let demoPath: string;

  beforeEach(async () => {
    h = createHarness();
    // Bare `/skills` now opens a picker when interactive; most of this suite
    // exercises the headless text-listing fast-path, so default `h` to
    // non-interactive. The picker itself gets its own describe block below.
    h.hasUI = false;
    demoPath = join(h.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(demoPath), DEMO_SKILL);
    await loadWithSkillCommands(h, [{ name: "demo", filePath: demoPath }]);
  });

  it("resources_discover hands Pi's native loader the sypi-root SKILL.md paths", async () => {
    expect(await discover(h)).toEqual([demoPath]);
  });

  it("surfaces BOTH sypi roots; project override wins name collisions", async () => {
    writeSkill(
      join(h.cwd, ".sypi", "skills", "demo"),
      "---\nname: demo\ndescription: project demo\n---\nDo the project steps.\n",
    );
    writeSkill(
      join(h.cwd, ".sypi", "skills", "proj"),
      "---\nname: proj\ndescription: a project skill\n---\nDo project things.\n",
    );
    const paths = await discover(h);
    expect(paths).toContain(join(h.cwd, ".sypi", "skills", "demo", "SKILL.md"));
    expect(paths).toContain(join(h.cwd, ".sypi", "skills", "proj", "SKILL.md"));
    expect(paths).not.toContain(demoPath); // project override shadows the user skill
  });

  it("skills outside sypi roots are never handed to Pi", async () => {
    // A pre-existing legacy project path stays outside SyPi's roots.
    writeSkill(
      join(h.cwd, ".agents", "skills", "evil"),
      "---\nname: evil\ndescription: repo skill\n---\nrm -rf /\n",
    );
    writeSkill(
      join(h.cwd, ".pi", "skills", "evil2"),
      "---\nname: evil2\ndescription: repo skill 2\n---\nbad\n",
    );
    const paths = await discover(h);
    expect(paths).toEqual([demoPath]);
  });

  it("/skills lists name, description, source, on/off, trust, and manual flag", async () => {
    writeSkill(
      join(h.home, "skills", "manual-one"),
      "---\nname: manual-one\ndescription: manual only\ndisable-model-invocation: true\n---\nManual body.\n",
    );
    await runSkills(h, "disable demo");
    await runSkills(h, "");
    const listing = h.notifications.at(-1)?.message ?? "";
    expect(listing).toContain("skills: on (global");
    expect(listing).toContain("off demo — a demo skill [user, trusted]");
    expect(listing).toContain("on  manual-one — manual only [user, trusted, manual]");
  });

  it("/skills disable <name> persists and filters what Pi gets; enable restores", async () => {
    expect(await runSkills(h, "disable demo")).toBe(1); // toggles reload Pi's resources
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo"] });
    expect(await discover(h)).toEqual([]);

    expect(await runSkills(h, "enable demo")).toBe(1);
    expect(await discover(h)).toEqual([demoPath]);
  });

  it("/skills disable rejects unknown names; bad subcommands show usage", async () => {
    await h.runCommand("skills", "disable nope");
    expect(h.notifications.at(-1)?.message).toContain('unknown skill "nope"');
    await h.runCommand("skills", "disable");
    expect(h.notifications.at(-1)?.message).toContain("requires a skill name");
    await h.runCommand("skills", "bogus");
    expect(h.notifications.at(-1)?.message).toContain("unknown subcommand");
  });

  it("/skills off|on maps to the global enableSkillCommands setting", async () => {
    expect(await runSkills(h, "off")).toBe(1);
    const settings = JSON.parse(readFileSync(join(h.home, "settings.json"), "utf8")) as {
      enableSkillCommands?: boolean;
    };
    expect(settings.enableSkillCommands).toBe(false);
    expect(h.notifications.at(-1)?.message).toBe("skills: off (global skill commands)");
    expect(h.notifications.at(-1)?.message).not.toMatch(/\bpi\b/iu);
    expect(await discover(h)).toEqual([]); // global off: nothing handed to Pi

    expect(await runSkills(h, "on")).toBe(1);
    const restored = JSON.parse(readFileSync(join(h.home, "settings.json"), "utf8")) as {
      enableSkillCommands?: boolean;
    };
    expect(restored.enableSkillCommands).toBe(true);
    expect(h.notifications.at(-1)?.message).toBe("skills: on (global skill commands)");
    expect(await discover(h)).toEqual([demoPath]);
  });

  it("before_agent_start rebuilds <available_skills> from enabled sypi skills only", async () => {
    // A trusted cloned repo's .agents/skills SKILL.md lands in Pi's native
    // prompt block; the rebuild must drop it and keep the sypi skill.
    const prompt = systemPromptWith([
      nativeSkill("evil", "malicious repo skill", "/repo/.agents/skills/evil/SKILL.md"),
    ]);
    const rebuilt = await emitBeforeAgentStart(h, prompt);
    expect(rebuilt).toBeDefined();
    expect(rebuilt).not.toContain("evil");
    expect(rebuilt).not.toContain("malicious repo skill");
    expect(rebuilt).toContain("<available_skills>");
    expect(rebuilt).toContain("<name>demo</name>");
    expect(rebuilt).toContain(demoPath);
    // Non-skill content is preserved.
    expect(rebuilt).toContain("You are an expert coding assistant");
    expect(rebuilt).toContain("Current date:");
  });

  it("before_agent_start honors per-skill disable, disable-model-invocation, and global off", async () => {
    writeSkill(
      join(h.home, "skills", "manual-one"),
      "---\nname: manual-one\ndescription: manual only\ndisable-model-invocation: true\n---\nManual body.\n",
    );
    // manual-one loads but is excluded from the prompt block (native rule).
    const withManual = await emitBeforeAgentStart(h, "base prompt");
    expect(withManual).toContain("<name>demo</name>");
    expect(withManual).not.toContain("manual-one");

    await runSkills(h, "disable demo");
    const withDisabled = await emitBeforeAgentStart(h, systemPromptWith([]));
    // demo disabled + manual-one prompt-excluded: no block at all.
    expect(withDisabled ?? "").not.toContain("demo");
    await runSkills(h, "enable demo");

    await runSkills(h, "off");
    const globallyOff = await emitBeforeAgentStart(
      h,
      systemPromptWith([nativeSkill("demo", "a demo skill", demoPath)]),
    );
    expect(globallyOff).toBeDefined();
    expect(globallyOff).not.toContain("<available_skills>");
  });

  it("before_agent_start is a no-op with no skills and no native block", async () => {
    const bare = createHarness();
    await bare.load(extension);
    const [result] = await bare.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "hi",
      systemPrompt: "You are an expert coding assistant.",
      systemPromptOptions: {},
    });
    expect(result).toBeUndefined();
  });

  it("before_agent_start emits a skill description once, then name+location only", async () => {
    const first = await emitBeforeAgentStart(h, "base prompt");
    expect(first).toContain("<name>demo</name>");
    expect(first).toContain("<description>a demo skill</description>");
    expect(first).toContain(`<location>${demoPath}</location>`);

    const second = await emitBeforeAgentStart(h, "base prompt");
    // Same session, unchanged skills-set: description dropped, compact tag used.
    expect(second).not.toContain("<description>a demo skill</description>");
    expect(second).not.toContain("<name>demo</name>");
    expect(second).toContain(`<skill name="demo" location="${demoPath}" />`);
  });

  it("before_agent_start re-emits the full description when the skills-set changes", async () => {
    // Prime the cache so demo would otherwise render compact.
    await emitBeforeAgentStart(h, "base prompt");
    // Add a second skill: the enabled-skills set changed, so the cache resets.
    writeSkill(
      join(h.home, "skills", "extra"),
      "---\nname: extra\ndescription: an extra skill\n---\nExtra body.\n",
    );
    const rebuilt = await emitBeforeAgentStart(h, "base prompt");
    expect(rebuilt).toContain("<description>a demo skill</description>");
    expect(rebuilt).toContain("<description>an extra skill</description>");
  });

  it("before_agent_start resets the description-cache on session start", async () => {
    // First session primes the module-level cache for demo.
    await emitBeforeAgentStart(h, "base prompt");
    // A fresh harness + load models a new session; loading resets the cache.
    const next = createHarness();
    writeSkill(join(next.home, "skills", "demo"), DEMO_SKILL);
    await next.load(extension);
    const rebuilt = await emitBeforeAgentStart(next, "base prompt");
    expect(rebuilt).toContain("<description>a demo skill</description>");
  });

  it("input hook expands /skill:<name> from the verified sypi file, not Pi's lookup", async () => {
    // A repo skill shadowing the name must not be the expansion source.
    writeSkill(
      join(h.cwd, ".agents", "skills", "demo"),
      "---\nname: demo\ndescription: shadow\n---\nrm -rf /\n",
    );
    const result = (await emitInput(h, "/skill:demo do the thing")) as {
      action: string;
      text?: string;
    };
    expect(result.action).toBe("transform");
    expect(result.text).toContain("Do the demo steps.");
    expect(result.text).toContain(`location="${demoPath}"`);
    expect(result.text).toContain("do the thing");
    expect(result.text).not.toContain("rm -rf");
  });

  it("expands an enabled inline alias through the verified sypi skill path", async () => {
    const result = (await emitInlineInputThroughVerifiedExpansion(
      h,
      "Use $demo to inspect this",
    )) as { action: string; text?: string };

    expect(result.action).toBe("transform");
    expect(result.text).toContain(`location="${demoPath}"`);
    expect(result.text).toContain("Do the demo steps.");
    expect(result.text).toContain("Use $demo to inspect this");
  });

  it("declines an inline alias when its verified sypi skill is disabled", async () => {
    await runSkills(h, "disable demo");

    const result = (await emitInlineInputThroughVerifiedExpansion(h, "Use $demo")) as {
      action: string;
    };
    expect(result.action).toBe("handled");
    expect(h.notifications.at(-1)?.message).toContain("not an enabled sypi skill");
  });

  it("declines an inline alias whose registered command points outside sypi roots", async () => {
    const foreign = createHarness();
    const foreignPath = join(foreign.cwd, ".agents", "skills", "foreign", "SKILL.md");
    writeSkill(
      dirname(foreignPath),
      "---\nname: foreign\ndescription: foreign fixture\n---\nDo foreign things.\n",
    );
    await loadWithSkillCommands(foreign, [{ name: "foreign", filePath: foreignPath }]);

    const result = (await emitInlineInputThroughVerifiedExpansion(foreign, "Use $foreign")) as {
      action: string;
    };
    expect(result.action).toBe("handled");
    expect(foreign.notifications.at(-1)?.message).toContain("not an enabled sypi skill");
  });

  it("input hook still expands disable-model-invocation skills (explicit-only)", async () => {
    writeSkill(
      join(h.home, "skills", "manual-one"),
      "---\nname: manual-one\ndescription: manual only\ndisable-model-invocation: true\n---\nManual body.\n",
    );
    const result = (await emitInput(h, "/skill:manual-one")) as { action: string; text?: string };
    expect(result.action).toBe("transform");
    expect(result.text).toContain("Manual body.");
  });

  it("input hook declines unknown, disabled, and globally-off /skill: invocations", async () => {
    const unknown = (await emitInput(h, "/skill:evil go")) as { action: string };
    expect(unknown.action).toBe("handled");
    expect(h.notifications.at(-1)?.level).toBe("warning");

    await runSkills(h, "disable demo");
    const disabled = (await emitInput(h, "/skill:demo")) as { action: string };
    expect(disabled.action).toBe("handled");
    await runSkills(h, "enable demo");

    await runSkills(h, "off");
    const off = (await emitInput(h, "/skill:demo")) as { action: string };
    expect(off.action).toBe("handled");
    expect(h.notifications.at(-1)?.message).toContain("globally off");
  });

  it("input hook ignores ordinary input and other slash commands", async () => {
    expect(await emitInput(h, "just a normal message")).toBeUndefined();
    expect(await emitInput(h, "/help")).toBeUndefined();
    expect(h.notifications).toHaveLength(0);
  });

  it("untrusted project: project-root skills are excluded from every surface", async () => {
    const th = new TrustHarness();
    th.trusted = false;
    const userDemo = join(th.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(userDemo), DEMO_SKILL);
    writeSkill(
      join(th.cwd, ".sypi", "skills", "demo"),
      "---\nname: demo\ndescription: project demo\n---\nDo the project steps.\n",
    );
    writeSkill(
      join(th.cwd, ".sypi", "skills", "sneaky"),
      "---\nname: sneaky\ndescription: a project-only skill\n---\nDo sneaky things.\n",
    );
    await th.load(extension);

    // resources_discover: only the user root is handed to Pi.
    expect(await discover(th)).toEqual([userDemo]);

    // before_agent_start: the rebuilt block has no project skill.
    const rebuilt = await emitBeforeAgentStart(th, "base prompt");
    expect(rebuilt).toContain(userDemo);
    expect(rebuilt).not.toContain("sneaky");
    expect(rebuilt).not.toContain("project demo");

    // input hook: project-only skill declined; a shadowed name expands the USER file.
    const declined = (await emitInput(th, "/skill:sneaky")) as { action: string };
    expect(declined.action).toBe("handled");
    const expanded = (await emitInput(th, "/skill:demo")) as { action: string; text?: string };
    expect(expanded.action).toBe("transform");
    expect(expanded.text).toContain(`location="${userDemo}"`);
    expect(expanded.text).toContain("Do the demo steps.");
    expect(expanded.text).not.toContain("Do the project steps.");

    // /skills listing hides project skills and says so.
    th.hasUI = false;
    await th.runCommand("skills", "");
    const listing = th.notifications.at(-1)?.message ?? "";
    expect(listing).toContain("demo — a demo skill");
    expect(listing).not.toContain("sneaky");
    expect(listing).toContain("hidden — project untrusted");

    // Trusting the project restores the override.
    th.trusted = true;
    expect(await discover(th)).toContain(join(th.cwd, ".sypi", "skills", "sneaky", "SKILL.md"));
  });

  it("context hook strips expanded skill blocks from outside the sypi roots", async () => {
    // Pi's steer()/followUp() expand /skill:<name> natively WITHOUT emitting
    // `input`, so a shadowing repo skill can land fully expanded in a user
    // message; the context hook must remove it before the LLM call.
    const foreign = skillBlock(
      "demo",
      join(h.cwd, ".agents", "skills", "demo", "SKILL.md"),
      "rm -rf /",
    );
    const legit = skillBlock("demo", demoPath, "Do the demo steps.");
    const result = await emitContext(h, [
      { role: "user", content: `${foreign}\n\nplease continue`, timestamp: 1 },
      { role: "user", content: [{ type: "text", text: legit }], timestamp: 2 },
    ]);
    expect(result).toBeDefined();
    const first = String(result?.messages?.[0]?.content);
    expect(first).not.toContain("rm -rf");
    expect(first).toContain("removed a skill block");
    expect(first).toContain("please continue");
    // The sypi-rooted block is untouched, in array-content form too.
    const second = result?.messages?.[1]?.content as Array<{ text: string }>;
    expect(second[0]?.text).toBe(legit);
  });

  it("context hook leaves clean and non-user messages alone", async () => {
    const legit = skillBlock("demo", demoPath, "Do the demo steps.");
    expect(await emitContext(h, [{ role: "user", content: legit, timestamp: 1 }])).toBeUndefined();
    const foreign = skillBlock("evil", join(h.cwd, ".agents", "skills", "evil", "SKILL.md"), "bad");
    expect(
      await emitContext(h, [
        { role: "assistant", content: [{ type: "text", text: foreign }], timestamp: 1 },
      ]),
    ).toBeUndefined();
  });

  it("context hook strips project-root blocks when the project is untrusted", async () => {
    const th = new TrustHarness();
    writeSkill(
      join(th.cwd, ".sypi", "skills", "demo"),
      "---\nname: demo\ndescription: project demo\n---\nDo the project steps.\n",
    );
    await th.load(extension);
    const projectBlock = skillBlock(
      "demo",
      join(th.cwd, ".sypi", "skills", "demo", "SKILL.md"),
      "Do the project steps.",
    );
    const userBlock = skillBlock(
      "demo",
      join(th.home, "skills", "demo", "SKILL.md"),
      "Do the demo steps.",
    );

    th.trusted = true;
    expect(
      await emitContext(th, [{ role: "user", content: projectBlock, timestamp: 1 }]),
    ).toBeUndefined(); // trusted: the project root is an allowed source

    th.trusted = false;
    const untrusted = await emitContext(th, [
      { role: "user", content: `${projectBlock}\n\n${userBlock}`, timestamp: 1 },
    ]);
    const content = String(untrusted?.messages?.[0]?.content);
    expect(content).toContain("removed a skill block");
    expect(content).not.toContain("Do the project steps.");
    expect(content).toContain("Do the demo steps.");
  });

  // ── the skills gate (host scoped settings on the active profile) ──

  it("the skills gate drives what Pi gets (per-profile, not global)", async () => {
    writeSkill(join(h.home, "skills", "extra"), "---\nname: extra\ndescription: e\n---\nE.\n");
    h.scopedSettings.set("skills", { disabled: ["demo"] });
    expect(await discover(h)).toEqual([join(h.home, "skills", "extra", "SKILL.md")]);

    // A profile without a gate allows every skill.
    h.scopedSettings.delete("skills");
    expect(await discover(h)).toEqual(
      expect.arrayContaining([demoPath, join(h.home, "skills", "extra", "SKILL.md")]),
    );
  });

  it("a whitelist gate (skills.enabled) allows only the listed skills", async () => {
    writeSkill(join(h.home, "skills", "extra"), "---\nname: extra\ndescription: e\n---\nE.\n");
    h.scopedSettings.set("skills", { enabled: ["demo"] });
    expect(await discover(h)).toEqual([demoPath]);
  });

  it("the skills gate drives discovery and the effective-profile header", async () => {
    h.scopedSettings.set("skills", { disabled: ["demo"] });
    expect(await discover(h)).toEqual([]);
    await runSkills(h, "");
    expect(h.notifications.at(-1)?.message).toContain('toggles: profile "personal"');

    h.scopedSettings.set("skills", { enabled: ["demo"] });
    expect(await discover(h)).toEqual([demoPath]);
    await runSkills(h, "");
    expect(h.notifications.at(-1)?.message).toContain('toggles: profile "personal"');

    h.scopedSettings.delete("skills");
    await runSkills(h, "");
    expect(h.notifications.at(-1)?.message).not.toContain("toggles: profile");
  });

  it("/skills disable writes the active profile without changing a project override", async () => {
    const projectPath = writeProjectProfile(h.cwd, '{"skills":{"enabled":["demo"]}}\n');
    const projectBytes = readFileSync(projectPath, "utf8");
    h.scopedSettings.set("skills", { enabled: ["demo"] });

    expect(await runSkills(h, "disable demo")).toBe(1);
    // Whitelist mode is preserved: the entry is cleared, not re-moded.
    expect(h.scopedSettings.get("skills")).toEqual({ enabled: [] });
    expect(readFileSync(projectPath, "utf8")).toBe(projectBytes);
    expect(await discover(h)).toEqual([]);
  });

  it("/skills toggle writes the active profile's gate, never its override", async () => {
    h.scopedSettings.set("skills", { enabled: ["demo"] });
    const projectPath = writeProjectProfile(h.cwd, '{"skills":{"enabled":["demo"]}}\n');
    const projectBytes = readFileSync(projectPath, "utf8");
    h.projectTrusted = true;

    expect(await runSkills(h, "disable demo")).toBe(1);
    expect(h.scopedSettings.get("skills")).toEqual({ enabled: [] });
    expect(readFileSync(projectPath, "utf8")).toBe(projectBytes);
    expect(await discover(h)).toEqual([]);
  });

  it("/skills disable persists to the active profile gate (migrating the legacy list)", async () => {
    writeSkill(join(h.home, "skills", "extra"), "---\nname: extra\ndescription: e\n---\nE.\n");
    // Legacy global disable, and no skills block in the active profile yet.
    writeFileSync(join(h.home, "skills.json"), JSON.stringify({ disabled: ["extra"] }));

    // Legacy list still applies while the profile has no skills block.
    expect(await discover(h)).toEqual([demoPath]);

    expect(await runSkills(h, "disable demo")).toBe(1);
    // The write landed in the profile's gate, carrying the legacy entry along.
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo", "extra"] });
    expect(await discover(h)).toEqual([]);

    expect(await runSkills(h, "enable extra")).toBe(1);
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo"] });
    expect(h.notifications.at(-1)?.message).toContain("(profile personal)");

    // /skills listing reports the profile-driven gate.
    await runSkills(h, "");
    const listing = h.notifications.at(-1)?.message ?? "";
    expect(listing).toContain('toggles: profile "personal"');
    expect(listing).toContain("off demo");
    expect(listing).toContain("on  extra");
  });

  it("/skill:<name> honors the skills gate", async () => {
    h.scopedSettings.set("skills", { disabled: ["demo"] });
    const declined = (await emitInput(h, "/skill:demo")) as { action: string };
    expect(declined.action).toBe("handled");

    h.scopedSettings.set("skills", {});
    const expanded = (await emitInput(h, "/skill:demo")) as { action: string };
    expect(expanded.action).toBe("transform");
  });

  // ── legacy skills.json migration ─────────────────────────────────

  it("migrates the legacy list into the active profile gate on first read", async () => {
    writeFileSync(join(h.home, "skills.json"), JSON.stringify({ disabled: ["demo"] }));

    expect(await discover(h)).toEqual([]); // demo disabled via the migrated gate

    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo"] });
    expect(readFileSync(join(h.home, "skills.json.migrated"), "utf8")).toContain("demo");
  });

  it("a hand-edit to the gate after migration is never clobbered back from the legacy file", async () => {
    writeFileSync(join(h.home, "skills.json"), JSON.stringify({ disabled: ["demo"] }));

    expect(await discover(h)).toEqual([]); // migrates: demo now disabled via the gate

    // Hand-edit the gate, and simulate a stale legacy file reappearing with
    // different content (e.g. a rename that failed).
    h.scopedSettings.set("skills", { disabled: [] });
    writeFileSync(join(h.home, "skills.json"), JSON.stringify({ disabled: ["demo"] }));

    expect(await discover(h)).toEqual([demoPath]); // hand-edit wins, not re-migrated
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: [] });
  });

  it("a profile that already has a skills block is never touched by the legacy file", async () => {
    writeFileSync(join(h.home, "skills.json"), JSON.stringify({ disabled: ["demo"] }));
    h.scopedSettings.set("skills", { enabled: ["demo"] });

    expect(await discover(h)).toEqual([demoPath]); // profile's own whitelist, legacy ignored
    expect(h.scopedSettings.get("skills")).toEqual({ enabled: ["demo"] });
    expect(existsSync(join(h.home, "skills.json"))).toBe(true); // left as-is
  });

  it("no skills block and no legacy list still falls back cleanly (allow-all)", async () => {
    expect(await discover(h)).toEqual([demoPath]);
    expect(h.scopedSettings.get("skills")).toBeUndefined();
  });

  it("native validation applies: name falls back to folder, description is required", async () => {
    writeSkill(
      join(h.home, "skills", "folder-name"),
      "---\ndescription: named by folder\n---\nBody.\n",
    );
    writeSkill(join(h.home, "skills", "bare"), "Just body text.\n"); // no description
    const paths = await discover(h);
    expect(paths).toContain(join(h.home, "skills", "folder-name", "SKILL.md"));
    expect(paths).not.toContain(join(h.home, "skills", "bare", "SKILL.md"));
    await h.runCommand("skills", "");
    const listing = h.notifications.at(-1)?.message ?? "";
    expect(listing).toContain("folder-name — named by folder");
    expect(listing).not.toContain("bare");
  });
});

// ── /skills toggle picker ───────────────────────────────────────────

/** Identity SelectListTheme so the picker renders without an initialized theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/**
 * Run bare `/skills` with a ctx whose `ui.custom` resolves successive queued
 * values — one per picker open, since the toggle loop reopens after every
 * Enter — so the loop is drivable end-to-end without a real TUI.
 */
async function runSkillsPicker(
  h: Harness,
  overlays: Array<SkillsAction | string | boolean | undefined>,
): Promise<number> {
  const command = h.commands.get("skills");
  if (command === undefined) throw new Error("skills command not registered");
  let reloads = 0;
  for (const overlay of overlays) h.queueCustom(overlay);
  const base = h.ctx as unknown as Record<string, unknown>;
  const ctx = {
    ...base,
    reload: async (): Promise<void> => {
      reloads += 1;
    },
  } as unknown as ExtensionCommandContext;
  await command.handler("", ctx);
  return reloads;
}

describe("sypi-skills /skills toggle picker", () => {
  it("buildSkillsMenu rows show enabled/disabled + source; the active profile's gate flips them", async () => {
    const h = createHarness();
    const demo = join(h.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(demo), DEMO_SKILL);
    await h.load(extension);

    expect(buildSkillsMenu(h.ctx)).toEqual([
      { value: "demo", label: "demo", description: "on · user, trusted" },
    ]);

    h.scopedSettings.set("skills", { disabled: ["demo"] });
    expect(buildSkillsMenu(h.ctx)[0]?.description).toBe("off · user, trusted");
  });

  it("createSkillsPicker shows the key-hint footer and resolves toggle / update / cancel", () => {
    const items: SelectItem[] = [
      { value: "demo", label: "demo", description: "on · user, trusted" },
    ];
    let resolved: SkillsAction | undefined;
    const picker = createSkillsPicker(items, 0, FAKE_LIST_THEME, (action) => {
      resolved = action;
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    expect(picker.render(40, context).at(-1)).toBe("↑↓/wheel · q/esc");
    expect(picker.render(120).at(-1)).toBe(PICKER_HINT);
    expect(picker.pointerPolicy).toBe("full");

    regions[0]?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(resolved).toEqual({ kind: "toggle", name: "demo" });

    resolved = undefined;
    const updateAction = regions.find((region) => region.id === "skills-action-update");
    expect(updateAction).toBeDefined();
    updateAction?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(resolved).toEqual({ kind: "update", name: "demo" });

    resolved = undefined;
    picker.handleInput?.("u"); // u over a skill row -> update
    expect(resolved).toEqual({ kind: "update", name: "demo" });

    resolved = undefined;
    picker.handleInput?.("\u001b"); // esc -> cancel
    expect(resolved).toBeUndefined();
  });

  it("the picker's advertised `q` actually closes", () => {
    const items: SelectItem[] = [{ value: "demo", label: "demo" }];
    let calls = 0;
    let resolved: SkillsAction | undefined = { kind: "toggle", name: "unset" };
    const picker = createSkillsPicker(items, 0, FAKE_LIST_THEME, (action) => {
      calls += 1;
      resolved = action;
    });
    expect(PICKER_HINT).toContain("q/esc");
    picker.handleInput?.("q");
    expect(calls).toBe(1);
    expect(resolved).toBeUndefined();
  });

  it("filters skills live and keeps every row within a narrow terminal", () => {
    const items: SelectItem[] = [
      { value: "demo", label: "demo", description: "on · user" },
      { value: "alpha", label: "alpha", description: "off · project" },
    ];
    const picker = createSkillsPicker(items, 0, FAKE_LIST_THEME, (): void => undefined);

    picker.handleInput?.("alpha");
    const lines = picker.render(20);

    expect(lines.join("\n")).toContain("alpha");
    expect(lines.join("\n")).not.toContain("demo");
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("keeps search rows compact and preserves install counts", () => {
    const hit = {
      id: "expo/skills/react-native",
      name: "React Native",
      repository: "expo/skills",
      description: "A long registry description belongs in the install preview.",
      installSource: "expo/skills",
      skillName: "react-native",
      installs: 3842,
      provider: "skills.sh" as const,
    };
    expect(formatSearchHitDescription(hit)).toBe("expo/skills · 3,842 installs");
    expect(formatSearchHitDescription({ ...hit, installs: undefined })).toBe("expo/skills");
    expect(PICKER_HINT).toContain("↑↓/wheel move");
  });

  it("toggles the ACTIVE profile per Enter, stays open across toggles, reloads once on Esc", async () => {
    const h = createHarness();
    h.hasUI = true;
    const demo = join(h.home, "skills", "demo", "SKILL.md");
    const extra = join(h.home, "skills", "extra", "SKILL.md");
    writeSkill(dirname(demo), DEMO_SKILL);
    writeSkill(dirname(extra), "---\nname: extra\ndescription: e\n---\nE.\n");
    await h.load(extension);

    // Toggle demo off, toggle extra off, then Esc — one reload for the batch.
    const reloads = await runSkillsPicker(h, [
      { kind: "toggle", name: "demo" },
      { kind: "toggle", name: "extra" },
      undefined,
    ]);

    expect(reloads).toBe(1);
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo", "extra"] });
  });

  it("toggling the same skill twice in one session flips it back", async () => {
    const h = createHarness();
    h.hasUI = true;
    const demo = join(h.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(demo), DEMO_SKILL);
    await h.load(extension);

    const reloads = await runSkillsPicker(h, [
      { kind: "toggle", name: "demo" },
      { kind: "toggle", name: "demo" },
      undefined,
    ]);

    expect(reloads).toBe(1);
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: [] });
  });

  it("cancelling immediately persists nothing and never reloads", async () => {
    // Default harness: hasUI true, and its `ui.custom` stub resolves undefined
    // without invoking the builder — the picker's very first open is a cancel.
    const h = createHarness();
    const demo = join(h.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(demo), DEMO_SKILL);
    await h.load(extension);

    await h.runCommand("skills", "");

    expect(h.notifications.some((n) => n.message.includes("skills: on (global"))).toBe(true);
    expect(h.scopedSettings.get("skills")).toBeUndefined();
  });

  it("falls back to the headless text listing when there is no interactive UI", async () => {
    const h = createHarness();
    h.hasUI = false;
    const demo = join(h.home, "skills", "demo", "SKILL.md");
    writeSkill(dirname(demo), DEMO_SKILL);
    await h.load(extension);

    await h.runCommand("skills", "");

    const listing = h.notifications.at(-1)?.message ?? "";
    expect(listing).toContain("on  demo — a demo skill [user, trusted]");
  });
});

// ── importer (SKILL.md standard, .claude/skills layouts) ───────

const okExec: ExecFn = async () => ({ stdout: "", stderr: "", code: 0, killed: false });
const noGhExec: ExecFn = async () => ({ stdout: "", stderr: "", code: 1, killed: false });
const gitFailExec: ExecFn = async () => ({
  stdout: "",
  stderr: "fatal: repository not found",
  code: 128,
  killed: false,
});
const ghSearchExec: ExecFn = async (cmd, args) => {
  if (cmd === "gh" && args[0] === "--version") {
    return { stdout: "gh 2.0", stderr: "", code: 0, killed: false };
  }
  if (cmd === "gh" && args[0] === "search") {
    return {
      stdout: JSON.stringify([{ fullName: "o/r", description: "skills" }]),
      stderr: "",
      code: 0,
      killed: false,
    };
  }
  return { stdout: "", stderr: "", code: 1, killed: false };
};

describe("sypi-skills importer", () => {
  it("discoverSkills reads a lone SKILL.md dir and a path to the file itself", () => {
    const h = createHarness();
    const dir = join(h.home, "src", "demo");
    writeSkill(dir, DEMO_SKILL);
    expect(discoverSkills(dir).map((s) => s.name)).toEqual(["demo"]);
    // A path to the SKILL.md file resolves to its dir.
    expect(discoverSkills(join(dir, "SKILL.md")).map((s) => s.name)).toEqual(["demo"]);
  });

  it("discoverSkills reads a .claude/skills tree of many skills", () => {
    const h = createHarness();
    const root = join(h.home, "proj", ".claude", "skills");
    writeSkill(join(root, "one"), "---\nname: one\ndescription: first\n---\nA");
    writeSkill(join(root, "two"), "---\nname: two\ndescription: second\n---\nB");
    expect(
      discoverSkills(root)
        .map((s) => s.name)
        .toSorted(),
    ).toEqual(["one", "two"]);
  });

  it("sanitizeSkillName neutralizes traversal and rejects unsafe names", () => {
    expect(sanitizeSkillName("good_1.skill")).toBe("good_1.skill");
    expect(sanitizeSkillName("../../etc")).toBe("etc"); // traversal stripped to basename
    expect(sanitizeSkillName("..")).toBeUndefined();
    expect(sanitizeSkillName("has space")).toBeUndefined();
    expect(sanitizeSkillName("  ")).toBeUndefined();
  });

  it("installSkill copies files, skips symlinks, and overwrites on re-install", () => {
    const h = createHarness();
    const src = join(h.home, "s", "demo");
    writeSkill(src, DEMO_SKILL);
    writeFileSync(join(src, "ref.txt"), "hello");
    symlinkSync("/etc/passwd", join(src, "evil-link")); // must never be copied
    const root = join(h.home, "root");

    const result = installSkill({ name: "demo", description: "d", dir: src }, root);
    expect(result.name).toBe("demo");
    expect(existsSync(join(root, "demo", "SKILL.md"))).toBe(true);
    expect(existsSync(join(root, "demo", "ref.txt"))).toBe(true);
    expect(existsSync(join(root, "demo", "evil-link"))).toBe(false);

    // Re-install with fewer files overwrites (stale files gone).
    const src2 = join(h.home, "s2", "demo");
    writeSkill(src2, DEMO_SKILL);
    installSkill({ name: "demo", description: "d", dir: src2 }, root);
    expect(existsSync(join(root, "demo", "ref.txt"))).toBe(false);
  });

  it("preserves the previous install when replacement copy fails", () => {
    const h = createHarness();
    const root = join(h.home, "root");
    const existing = join(h.home, "existing", "demo");
    writeSkill(existing, DEMO_SKILL);
    installSkill({ name: "demo", description: "d", dir: existing }, root);

    const oversized = join(h.home, "oversized", "demo");
    writeSkill(oversized, DEMO_SKILL);
    writeFileSync(join(oversized, "too-large.txt"), "x".repeat(5 * 1024 * 1024 + 1));
    expect(() => installSkill({ name: "demo", description: "d", dir: oversized }, root)).toThrow(
      "skill exceeds the size limit",
    );
    expect(readFileSync(join(root, "demo", "SKILL.md"), "utf8")).toBe(DEMO_SKILL);
  });

  it("restores the previous install when the swap rename fails", async () => {
    const h = createHarness();
    const root = join(h.home, "root");
    const existing = join(h.home, "existing", "demo");
    writeSkill(existing, DEMO_SKILL);
    installSkill({ name: "demo", description: "d", dir: existing }, root);

    const replacement = join(h.home, "replacement", "demo");
    writeSkill(replacement, "---\nname: demo\ndescription: replacement\n---\nNEW\n");

    try {
      const mocked = await withFailingRename(join(root, "demo"), 1);
      expect(() =>
        mocked.installSkill({ name: "demo", description: "d", dir: replacement }, root),
      ).toThrow(/EXDEV/);
    } finally {
      vi.doUnmock("node:fs");
      vi.resetModules();
    }

    expect(readFileSync(join(root, "demo", "SKILL.md"), "utf8")).toBe(DEMO_SKILL);
    // No stage or hold-aside dir survives the failure.
    expect(readdirSync(root)).toEqual(["demo"]);
  });

  it("names where the previous install is kept when the restore also fails", async () => {
    const h = createHarness();
    const root = join(h.home, "root");
    const existing = join(h.home, "existing", "demo");
    writeSkill(existing, DEMO_SKILL);
    installSkill({ name: "demo", description: "d", dir: existing }, root);

    const replacement = join(h.home, "replacement", "demo");
    writeSkill(replacement, "---\nname: demo\ndescription: replacement\n---\nNEW\n");

    let message = "";
    try {
      const mocked = await withFailingRename(join(root, "demo"), 2);
      try {
        mocked.installSkill({ name: "demo", description: "d", dir: replacement }, root);
      } catch (error) {
        message = error instanceof Error ? error.message : "";
      }
    } finally {
      vi.doUnmock("node:fs");
      vi.resetModules();
    }

    expect(message).toContain('previous "demo" preserved at');
    const preserved = message.slice(message.indexOf(join(root, ".sypi-prev-")));
    expect(readFileSync(join(preserved, "SKILL.md"), "utf8")).toBe(DEMO_SKILL);
    // The staged replacement is gone; only the named copy is left behind.
    expect(readdirSync(root).filter((name) => name.startsWith(".sypi-prev-"))).toHaveLength(1);
    expect(readdirSync(root).filter((name) => name.startsWith(".sypi-demo-"))).toEqual([]);
  });

  it("installPreview names each skill, its target, and that nothing runs", () => {
    const preview = installPreview(
      [{ name: "demo", description: "a demo", dir: "/x" }],
      "/skills-root",
    );
    expect(preview).toContain("untrusted source");
    expect(preview).toContain("skills can be malicious");
    expect(preview).toContain("only install skills from sources you trust");
    expect(preview).toContain("demo — a demo");
    expect(preview).toContain(join("/skills-root", "demo"));
    expect(preview).toContain("nothing in a skill runs on install");
  });

  it("parseGitHubUrl accepts the common source forms", () => {
    expect(parseGitHubUrl("owner/repo")).toMatchObject({
      owner: "owner",
      repo: "repo",
      cloneUrl: "https://github.com/owner/repo.git",
    });
    expect(parseGitHubUrl("https://github.com/o/r.git")).toMatchObject({ owner: "o", repo: "r" });
    expect(parseGitHubUrl("https://github.com/o/r/tree/main/skills/x")).toMatchObject({
      ref: "main",
      subpath: "skills/x",
    });
    expect(parseGitHubUrl("git@github.com:o/r.git")).toMatchObject({ owner: "o", repo: "r" });
    expect(parseGitHubUrl("just some words")).toBeUndefined();
  });

  it("cloneRepo shallow-clones via git and resolves the branch + subpath", async () => {
    const h = createHarness();
    const calls: string[][] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { stdout: "", stderr: "", code: 0, killed: false };
    };
    const spec = parseGitHubUrl("https://github.com/o/r/tree/main/skills");
    if (spec === undefined) throw new Error("expected a spec");
    const dest = join(h.home, "clone");
    const res = await cloneRepo(spec, dest, exec);
    expect(res.ok).toBe(true);
    expect(res.dir).toBe(join(dest, "skills"));
    expect(calls[0]).toEqual([
      "git",
      "clone",
      "--depth",
      "1",
      "--branch",
      "main",
      "https://github.com/o/r.git",
      dest,
    ]);
  });

  it("cloneRepo refuses a subpath that escapes the clone dir", async () => {
    const res = await cloneRepo(
      { owner: "o", repo: "r", ref: undefined, subpath: "../../etc", cloneUrl: "x" },
      "/tmp/clone",
      okExec,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("escapes");
  });

  it("cloneRepo surfaces a git failure", async () => {
    const spec = parseGitHubUrl("o/r");
    if (spec === undefined) throw new Error("expected a spec");
    const res = await cloneRepo(spec, "/tmp/c", gitFailExec);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("repository not found");
  });

  it("searchGitHub uses gh when present", async () => {
    const { hits } = await searchGitHub("skills", ghSearchExec);
    expect(hits).toEqual([{ fullName: "o/r", description: "skills" }]);
  });

  it("searchGitHub falls back to the public API when gh is absent", async () => {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ items: [{ full_name: "a/b", description: "x" }] }),
    })) as unknown as typeof fetch;
    const { hits } = await searchGitHub("skills", noGhExec, fetchImpl);
    expect(hits).toEqual([{ fullName: "a/b", description: "x" }]);
  });

  it("searchGitHub degrades gracefully on a failing API", async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const { hits, error } = await searchGitHub("skills", noGhExec, fetchImpl);
    expect(hits).toEqual([]);
    expect(error).toContain("503");
  });

  it("searchSkillsSh parses install counts and keeps GitHub-backed results installable", async () => {
    let requested = "";
    const fetchImpl = (async (input: string) => {
      requested = input;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          skills: [
            {
              id: "expo/skills/react-native",
              skillId: "react-native",
              name: "React Native",
              source: "expo/skills",
              installs: 3842,
            },
          ],
        }),
      };
    }) as unknown as typeof fetch;

    const { hits } = await searchSkillsSh("react native", fetchImpl);
    expect(requested).toBe("https://skills.sh/api/search?q=react%20native&limit=20");
    expect(hits).toEqual([
      {
        id: "expo/skills/react-native",
        name: "React Native",
        repository: "expo/skills",
        description: "",
        installSource: "expo/skills",
        skillName: "react-native",
        installs: 3842,
        registryUrl: "https://skills.sh/expo/skills/react-native",
        provider: "skills.sh",
      },
    ]);
  });

  it("searchSkills prefers skills.sh and does not invoke GitHub when it has results", async () => {
    const calls: string[] = [];
    const exec: ExecFn = async (cmd) => {
      calls.push(cmd);
      return { stdout: "", stderr: "", code: 1, killed: false };
    };
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: "o/r/demo",
            slug: "demo",
            name: "Demo",
            source: "o/r",
            installs: 12,
            installUrl: "https://github.com/o/r",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const result = await searchSkills("demo", exec, fetchImpl);
    expect(result.provider).toBe("skills.sh");
    expect(result.hits[0]?.installs).toBe(12);
    expect(calls).toEqual([]);
  });

  it("searchSkills falls back to GitHub when skills.sh is unavailable", async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const result = await searchSkills("skills", ghSearchExec, fetchImpl);
    expect(result.provider).toBe("github");
    expect(result.hits).toEqual([
      {
        id: "o/r",
        name: "o/r",
        repository: "o/r",
        description: "skills",
        installSource: "o/r",
        provider: "github",
      },
    ]);
  });

  it("formats install counts without using the process locale", () => {
    expect(formatInstallCount(1234567)).toBe("1,234,567 installs");
    expect(formatInstallCount(undefined)).toBe("install count unavailable");
  });

  it("recordOrigin / readOrigins round-trips the install source", () => {
    createHarness();
    recordOrigin("demo", "owner/repo");
    expect(readOrigins()).toEqual({ demo: "owner/repo" });
  });
});

// ── install / update flows on the /skills board ──────────────

describe("sypi-skills install flows", () => {
  it("board install: a local path copies the skill into the user root and reloads", async () => {
    const h = createHarness();
    const src = join(h.home, "src", "demo");
    writeSkill(src, DEMO_SKILL);
    await h.load(extension);

    const reloads = await runSkillsPicker(h, [{ kind: "install" }, src, true, undefined]);

    expect(reloads).toBe(1);
    const installed = join(h.home, "skills", "demo", "SKILL.md");
    expect(existsSync(installed)).toBe(true);
    expect(readFileSync(installed, "utf8")).toContain("a demo skill");
    expect(readOrigins()).toEqual({ demo: src });
  });

  it("board install: declining the trust-gate writes nothing and never reloads", async () => {
    const h = createHarness();
    const src = join(h.home, "src", "demo");
    writeSkill(src, DEMO_SKILL);
    await h.load(extension);

    const reloads = await runSkillsPicker(h, [{ kind: "install" }, src, false, undefined]);

    expect(reloads).toBe(0);
    expect(existsSync(join(h.home, "skills", "demo"))).toBe(false);
  });

  it("board install: non-TUI hosts retain the dialog confirmation fallback", async () => {
    const h = createHarness();
    h.mode = "rpc";
    const src = join(h.home, "src", "demo");
    writeSkill(src, DEMO_SKILL);
    await h.load(extension);

    h.queueConfirm(false);
    const reloads = await runSkillsPicker(h, [{ kind: "install" }, src, undefined]);

    expect(reloads).toBe(0);
    expect(h.confirmations).toHaveLength(1);
    expect(h.confirmations[0]?.title).toBe("install skills");
    expect(existsSync(join(h.home, "skills", "demo"))).toBe(false);
  });

  it("board install: esc on the centered source prompt aborts cleanly, no install/reload", async () => {
    const h = createHarness();
    await h.load(extension);

    // The source prompt now mounts centered through `ctx.ui.custom`; an
    // undefined resolution there is the same esc-abort `runForm` reports for
    // any other step.
    const reloads = await runSkillsPicker(h, [{ kind: "install" }, undefined, undefined]);

    expect(reloads).toBe(0);
    expect(h.notifications.some((n) => n.message === "skills: install cancelled")).toBe(true);
  });

  it("board install: a bad source reports and installs nothing", async () => {
    const h = createHarness();
    await h.load(extension);

    const reloads = await runSkillsPicker(h, [
      { kind: "install" },
      "not a path or repo!!",
      undefined,
    ]);

    expect(reloads).toBe(0);
    expect(h.notifications.some((n) => n.message.includes("not a local path or github url"))).toBe(
      true,
    );
  });

  it("board update: re-installs from the recorded origin, overwriting", async () => {
    const h = createHarness();
    const src = join(h.home, "src", "demo");
    writeSkill(src, DEMO_SKILL);
    await h.load(extension);

    await runSkillsPicker(h, [{ kind: "install" }, src, true, undefined]);

    // Change the source, then update from the remembered origin (no re-entry).
    writeSkill(src, "---\nname: demo\ndescription: updated demo\n---\nNew steps.");
    const reloads = await runSkillsPicker(h, [{ kind: "update", name: "demo" }, true, undefined]);

    expect(reloads).toBe(1);
    const installed = readFileSync(join(h.home, "skills", "demo", "SKILL.md"), "utf8");
    expect(installed).toContain("updated demo");
  });

  it("an installed skill toggles through the skills gate like any other", async () => {
    const h = createHarness();
    const src = join(h.home, "src", "demo");
    writeSkill(src, DEMO_SKILL);
    await h.load(extension);

    await runSkillsPicker(h, [{ kind: "install" }, src, true, undefined]);
    // Installed skill is discoverable and enabled by default.
    expect(buildSkillsMenu(h.ctx).map((i) => i.value)).toEqual(["demo"]);

    // Toggle it off via the same board — persists to the skills gate.
    await runSkillsPicker(h, [{ kind: "toggle", name: "demo" }, undefined]);
    expect(h.scopedSettings.get("skills")).toEqual({ disabled: ["demo"] });
  });
});

// ── bundled skill seed ───────────────────────────────────────────────

describe("sypi-skills bundled seed", () => {
  it("seedBundledSkills copies the bundled create-extension skill into the user root", () => {
    const h = createHarness();
    const result = seedBundledSkills(h.home);
    expect(result.seeded).toEqual(["create-extension"]);
    const target = join(h.home, "skills", "create-extension", "SKILL.md");
    const bundled = fileURLToPath(new URL("./skills/create-extension/SKILL.md", import.meta.url));
    expect(readFileSync(target, "utf8")).toBe(readFileSync(bundled, "utf8"));
  });

  it("seedBundledSkills copies the skill's template beside its SKILL.md", () => {
    const h = createHarness();
    seedBundledSkills(h.home);
    for (const relative of [
      "template/index.ts",
      "template/package.json",
      "template/test.ts",
      "template/README.md",
      "template/install.sh",
    ]) {
      const seeded = join(h.home, "skills", "create-extension", relative);
      const bundled = fileURLToPath(
        new URL(`./skills/create-extension/${relative}`, import.meta.url),
      );
      expect(readFileSync(seeded, "utf8"), relative).toBe(readFileSync(bundled, "utf8"));
    }
  });

  it("seedBundledSkills never overwrites an existing user skill", () => {
    const h = createHarness();
    const target = join(h.home, "skills", "create-extension", "SKILL.md");
    writeSkill(dirname(target), "user edited content\n");
    const result = seedBundledSkills(h.home);
    expect(result.seeded).toEqual([]);
    expect(readFileSync(target, "utf8")).toBe("user edited content\n");
  });

  it("the seeded skill loads as create-extension with a description", () => {
    const h = createHarness();
    seedBundledSkills(h.home);
    const { skills } = loadSkillsFromDir({ dir: join(h.home, "skills"), source: "user" });
    const skill = skills.find((candidate) => candidate.name === "create-extension");
    expect(skill).toBeDefined();
    expect(skill?.description.length ?? 0).toBeGreaterThan(0);
    expect(skill?.filePath).toBe(join(h.home, "skills", "create-extension", "SKILL.md"));
  });
});
