import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  ConfirmDialog,
  Form,
  getAgentDir,
  getSelectListTheme,
  legend,
  mountBoard,
  resolveModalGeometry,
  SearchablePicker,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SelectItem, TuiInputLayer } from "@synthryn/sypi-tui";

import {
  type DiscoveredSkill,
  cloneRepo,
  discoverSkills,
  expandHome,
  formatInstallCount,
  installPreview,
  installSkill,
  parseGitHubUrl,
  readOrigins,
  recordOrigin,
  sanitizeSkillName,
  searchSkills,
  type SkillSearchHit,
} from "./install.ts";

async function promptText(
  ctx: ExtensionContext,
  title: string,
  label: string,
  placeholder: string,
): Promise<string | undefined> {
  const fields = [
    {
      kind: "text",
      key: "value",
      label,
      initialValue: "",
      placeholder,
    },
  ] as const;
  return mountBoard<string | undefined>(
    ctx,
    (done, host) =>
      new Form({
        fields,
        requestRender: host.requestRender,
        onSubmit: (values): void => done(values.value),
        onCancel: (): void => done(undefined),
      }),
    {
      height: "centered",
      title,
      legend: (): string[] => [],
      cancelValue: (): string | undefined => undefined,
      dialog: (): Promise<string | undefined> => ctx.ui.input(title, placeholder),
      headless: (): undefined => undefined,
    },
  );
}

async function confirmSkillInstall(ctx: ExtensionContext, message: string): Promise<boolean> {
  if (ctx.mode !== "tui") return ctx.ui.confirm("install skills", message);
  return ctx.ui.custom<boolean>(
    (_tui, theme, _keybindings, done) =>
      new ConfirmDialog({
        title: "install skills",
        message,
        severity: "permission",
        theme,
        confirmLabel: "install",
        cancelLabel: "cancel",
        confirmValue: true,
        onResult: (result): void => done(result.action === "confirm"),
      }),
    {
      overlay: true,
      overlayOptions: (): ReturnType<typeof resolveModalGeometry> =>
        resolveModalGeometry("large", {
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
    },
  );
}

async function installFromSource(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  source: string,
  only?: string,
): Promise<boolean> {
  const skillsRoot = join(getAgentDir(), "skills");
  const local = expandHome(source);
  let discovered: DiscoveredSkill[];
  let cleanup: (() => void) | undefined;
  if (existsSync(local)) {
    discovered = discoverSkills(local);
  } else {
    const spec = parseGitHubUrl(source);
    if (spec === undefined) {
      ctx.ui.notify(
        "skills: not a local path or github url — try owner/repo or a full path",
        "warning",
      );
      return false;
    }
    const tmp = mkdtempSync(join(tmpdir(), "sypi-skill-"));
    cleanup = (): void => rmSync(tmp, { recursive: true, force: true });
    const cloned = await cloneRepo(spec, tmp, api.exec.bind(api));
    if (!cloned.ok) {
      cleanup();
      ctx.ui.notify(`skills: clone failed — ${cloned.error ?? "unknown error"}`, "warning");
      return false;
    }
    discovered = discoverSkills(cloned.dir);
  }
  if (only !== undefined) {
    discovered = discovered.filter(
      (skill) => sanitizeSkillName(skill.name) === only || basename(skill.dir) === only,
    );
  }
  if (discovered.length === 0) {
    cleanup?.();
    ctx.ui.notify("skills: no SKILL.md skill found at that source", "warning");
    return false;
  }
  const ok = await confirmSkillInstall(ctx, installPreview(discovered, skillsRoot));
  if (!ok) {
    cleanup?.();
    ctx.ui.notify("skills: install cancelled", "info");
    return false;
  }
  let installed = 0;
  for (const skill of discovered) {
    try {
      const result = installSkill(skill, skillsRoot);
      recordOrigin(result.name, source);
      installed += 1;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "install failed";
      ctx.ui.notify(`skills: ${skill.name} skipped — ${detail}`, "warning");
    }
  }
  cleanup?.();
  if (installed === 0) return false;
  ctx.ui.notify(`skills: installed ${installed} skill(s) — reloading on close`, "info");
  return true;
}

export async function runInstallFlow(api: ExtensionAPI, ctx: ExtensionContext): Promise<boolean> {
  const source = await promptText(
    ctx,
    "install skill — github url or local path",
    "source",
    "owner/repo or ~/path/to/skill",
  );
  if (source === undefined || source.trim() === "") {
    ctx.ui.notify("skills: install cancelled", "info");
    return false;
  }
  return installFromSource(api, ctx, source.trim());
}

export function formatSearchHitDescription(hit: SkillSearchHit): string {
  if (hit.installs === undefined) return hit.repository;
  return `${hit.repository} · ${formatInstallCount(hit.installs)}`;
}

const SEARCH_PICKER_LEGEND = legend({
  bindings: [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\u001b[A", -1],
        ["\u001b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel"],
      pointerHint: "wheel",
      action: "move",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      keyHint: "enter",
      pointers: ["click"],
      pointerHint: "click",
      action: "install",
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [
        ["q", 0],
        ["\u001b", 0],
      ],
      keyHint: "q/esc",
      pointers: [],
      pointerHint: "",
      action: "close",
    },
  ],
});

function selectSearchHit(
  ctx: ExtensionContext,
  items: readonly SelectItem[],
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) => {
      const picker = new SearchablePicker<string>({
        items,
        maxVisibleRows: 12,
        theme: getSelectListTheme(),
        legend: false,
        noMatches: "no matching skills",
        onSelect: ({ value }): void => done(value),
        onCancel: (): void => done(undefined),
      });
      const handleKey = (data: string): void => {
        if (data === "q") done(undefined);
        else picker.handleInput(data);
      };
      const inputLayer: TuiInputLayer = {
        pointerPolicy: "full",
        handleInput: (event): void => {
          if (event.type === "key") handleKey(event.data);
          else picker.inputLayer.handleInput(event);
        },
      };
      return {
        cancelClaim: picker.cancelClaim,
        inputLayer,
        pointerPolicy: "full",
        render: (width, context): string[] => picker.render(width, context),
        renderViewport: (width, rows, context): string[] =>
          picker.renderViewport(width, rows, context),
        handleInput: handleKey,
        invalidate: (): void => picker.invalidate(),
        dispose: (): void => picker.dispose(),
      };
    },
    {
      height: "centered",
      title: "skill search",
      legend: SEARCH_PICKER_LEGEND,
      cancelValue: (): string | undefined => undefined,
      dialog: async (): Promise<string | undefined> => {
        const label = await ctx.ui.select(
          "skill search",
          items.map((item) => item.label),
        );
        return items.find((item) => item.label === label)?.value;
      },
      headless: (): undefined => undefined,
    },
  );
}

export async function runSearchFlow(api: ExtensionAPI, ctx: ExtensionContext): Promise<boolean> {
  const query = await promptText(
    ctx,
    "search skills.sh for skills",
    "query",
    "e.g. claude agent skills",
  );
  if (query === undefined || query.trim() === "") {
    ctx.ui.notify("skills: search cancelled", "info");
    return false;
  }
  const { hits, error } = await searchSkills(query.trim(), api.exec.bind(api));
  if (error !== undefined) {
    ctx.ui.notify(`skills: search failed — ${error}`, "warning");
    return false;
  }
  if (hits.length === 0) {
    ctx.ui.notify("skills: no repos found — try a different query", "info");
    return false;
  }
  const items: SelectItem[] = hits.map((hit) => ({
    value: hit.id,
    label: hit.name,
    description: formatSearchHitDescription(hit),
  }));
  const chosen = await selectSearchHit(ctx, items);
  if (chosen === undefined) return false;
  const hit = hits.find((candidate) => candidate.id === chosen);
  if (hit === undefined) {
    ctx.ui.notify("skills: selected search result is no longer available", "warning");
    return false;
  }
  return installFromSource(api, ctx, hit.installSource, hit.skillName);
}

export async function runUpdateFlow(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  name: string,
): Promise<boolean> {
  const stored = readOrigins()[name];
  if (stored !== undefined) return installFromSource(api, ctx, stored, name);
  const source = await promptText(
    ctx,
    `update ${name} — source`,
    "source",
    "owner/repo or ~/path/to/skill",
  );
  if (source === undefined || source.trim() === "") {
    ctx.ui.notify("skills: update cancelled", "info");
    return false;
  }
  return installFromSource(api, ctx, source.trim(), name);
}
