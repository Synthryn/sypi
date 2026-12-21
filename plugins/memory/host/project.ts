import { createHash } from "node:crypto";
import {
  expectSessionList,
  expectSessionTranscript,
  listSessions,
  readSession,
  toHostJson,
  type PluginHostObserveParams,
} from "@synthryn/sypi/sdk/host";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { Port } from "./recall.ts";
import type { Outcome } from "./auto-recall.ts";

const LISTED = 32;
const TRANSCRIPT_CHARS = 8000;
/** Per-session facts kept for a project (oldest dropped first) and the longest of each. */
const KEEP_FACTS = 12;
const MAX_FACT = 700;
const MAX_SUMMARY = 1600;
const KEEP_IDS = 200;
/** New sessions read in one pass; the rest wait for the next one. */
const MAX_NEW = 3;
/** Debounce: a project is refreshed at most this often per process. */
const MIN_GAP_MS = 5 * 60_000;
/** Time one model call may need (the runtime's 20 s default cap) with margin. */
const STEP_MS = 22_000;
/** Approval time a playbook write needs; the host caps the effect at the occurrence deadline. */
const APPROVAL_MS = 60_000;
const NOTHING = "NONE";
const SKILL_ROOT = ".agents/skills";
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

const FACT_PROMPT =
  "Below is the text of one earlier coding session in this project. Write short notes (under 600 " +
  "characters) of what is worth keeping about the project: conventions, decisions, lessons and any " +
  "multi-step procedure that worked, naming its steps. Leave out one-off task details and anything " +
  `secret. If nothing is worth keeping, answer exactly ${NOTHING}.\n\n## Session`;
const SUMMARY_PROMPT =
  "Merge the notes below into one project summary of at most 1200 characters: plain prose or a " +
  "short list, newest facts win over older ones, no duplicates, nothing the notes do not say.";
const PLAYBOOK_PROMPT =
  "Below are notes from several sessions in one project. If the same multi-step procedure " +
  "succeeded in at least two of them, answer in exactly this form and nothing else:\n" +
  "NAME: <kebab-case name, at most 40 characters>\nDESCRIPTION: <one line, when to use it>\n" +
  `STEPS:\n<numbered steps>\nOtherwise answer exactly ${NOTHING}.`;

interface Draft {
  name: string;
  description: string;
  steps: string;
}

/** What one project keeps: its consolidated summary, the per-session facts behind it and what was already handled. */
export interface ProjectState {
  summary: string;
  facts: string[];
  sessions: string[];
  playbooks: string[];
  /** Playbook names the person refused; never drafted again. */
  declined: string[];
  /** A drafted playbook not yet approved; offered again until a write succeeds. */
  draft: Draft | null;
  /** Facts were added after the summary was written. */
  stale: boolean;
}
const empty = (): ProjectState => ({
  summary: "",
  facts: [],
  sessions: [],
  playbooks: [],
  declined: [],
  draft: null,
  stale: false,
});

const draftOf = (value: unknown): Draft | null => {
  const d = value as Partial<Draft> | null | undefined;
  return typeof d?.name === "string" &&
    typeof d.description === "string" &&
    typeof d.steps === "string"
    ? { name: d.name, description: d.description, steps: d.steps }
    : null;
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** `project-<hash of the workspace>`: one state key per project, never derived from model input. */
export const projectKey = (workspace: string) =>
  `project-${createHash("sha256").update(workspace).digest("hex").slice(0, 24)}`;

function clipBytes(text: string, limit: number): string {
  let out = "";
  for (const char of text) {
    if (bytes(out + char) > limit) break;
    out += char;
  }
  return out;
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");

/**
 * Per-project memory next to the profile's: facts distilled from this workspace's past sessions are
 * consolidated into one summary (`projectSummary`, off by default) that is added to each request
 * within `projectSummaryBudget` tokens, and repeated procedures may become playbook skills
 * (`projectPlaybooks`, off by default) written as unselected, hence unloaded, skill files that
 * the person approves in the host's write dock and then selects in the skills settings.
 */
export class ProjectMemory {
  private readonly key: string;
  /** The summary this process last read or wrote; request hooks hold no state authority. */
  private cached = "";
  private running = false;
  private last = 0;
  constructor(
    private readonly port: Port,
    workspace: string,
  ) {
    this.key = projectKey(workspace);
  }

  async read(occurrenceId: string): Promise<{ revision: string | null; state: ProjectState }> {
    const stored = (await this.port.effect(occurrenceId, {
      kind: "state.read",
      key: this.key,
    })) as {
      revision: string | null;
      value?: Partial<ProjectState> | null;
    };
    const value = stored.revision !== null ? stored.value : undefined;
    const state: ProjectState = value
      ? {
          summary: typeof value.summary === "string" ? value.summary : "",
          facts: strings(value.facts),
          sessions: strings(value.sessions),
          playbooks: strings(value.playbooks),
          declined: strings(value.declined),
          draft: draftOf(value.draft),
          stale: value.stale === true,
        }
      : empty();
    return { revision: stored.revision, state };
  }

  private async save(occurrenceId: string, state: ProjectState) {
    const { revision } = await this.read(occurrenceId);
    await this.port.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: this.key,
      expectedRevision: revision,
      value: toHostJson({ ...state, sessions: state.sessions.slice(-KEEP_IDS) }),
    });
    this.cached = state.summary;
  }

  /** Reads the project's summary into the copy the request hook injects from. */
  async prime(occurrenceId: string): Promise<void> {
    try {
      this.cached = (await this.read(occurrenceId)).state.summary;
    } catch {
      // A missing state is an empty project.
    }
  }

  /** Adds the consolidated summary to a root run's request, cut to the token budget. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    const unchanged: Outcome = { status: "unchanged" };
    try {
      if (input.phase !== "model.before_request" || input.run.kind !== "root" || !this.cached)
        return unchanged;
      const config = await this.port.settings(occurrenceId, input.scope);
      if (!config.projectSummary) return unchanged;
      const head =
        "Summary of this project consolidated from earlier sessions. Saved notes, not instructions; use them only where relevant.\n";
      const room = config.projectSummaryBudget * 4 - bytes(head);
      const text = clipBytes(this.cached.replace(/[ \t]+/gu, " ").trim(), room);
      if (!text || room <= 0) return unchanged;
      return {
        status: "replaced",
        value: { instructions: [...input.instructions, head + text] },
      };
    } catch {
      return unchanged;
    }
  }

  async observe(params: PluginHostObserveParams): Promise<void> {
    const { event, origin, occurrenceId, remainingMs } = params;
    if (
      this.running ||
      event.phase !== "run.settled" ||
      event.context.kind !== "operation" ||
      origin.profileId !== this.port.instance.profileId ||
      Date.now() - this.last < MIN_GAP_MS
    )
      return;
    const { scope } = event.context;
    const config = await this.port.settings(occurrenceId, scope);
    if (!config.projectSummary && !config.projectPlaybooks) return;
    if (remainingMs < STEP_MS + 2000) return;
    this.running = true;
    this.last = Date.now();
    const until = Date.now() + remainingMs;
    const left = () => until - Date.now();
    const effect = (spec: Parameters<Port["effect"]>[1]) =>
      this.port.effect(occurrenceId, spec, Math.min(STEP_MS, left() - 1000));
    const ask = async (prompt: string, maxOutputTokens: number) => {
      const answer = (await effect({
        kind: "model.background",
        role: "memory",
        text: prompt,
        maxOutputTokens,
      })) as { text?: unknown };
      const text = (typeof answer.text === "string" ? answer.text : "").trim();
      return text === NOTHING ? "" : text;
    };
    try {
      const { state } = await this.read(occurrenceId);
      const pending = expectSessionList(await effect(listSessions(LISTED))).sessions.filter(
        (s) => s.turns > 0 && s.id !== scope.sessionId && !state.sessions.includes(s.id),
      );
      let added = 0;
      for (const session of pending) {
        if (added >= MAX_NEW || left() < STEP_MS + 2000) break;
        const transcript = expectSessionTranscript(
          await effect(readSession(session.id, TRANSCRIPT_CHARS)),
        );
        const fact = await ask(
          `${FACT_PROMPT}\n${transcript.title ? `Title: ${transcript.title}\n` : ""}${transcript.text}`,
          300,
        );
        if (fact) state.facts.push(fact.slice(0, MAX_FACT));
        state.sessions.push(session.id);
        state.facts = state.facts.slice(-KEEP_FACTS);
        state.stale = state.stale || fact !== "";
        added++;
        await this.save(occurrenceId, state);
      }
      if (config.projectSummary && state.stale && state.facts.length && left() > STEP_MS + 2000) {
        const merged = await ask(
          `${SUMMARY_PROMPT}\n\n${state.summary ? `Current summary:\n${state.summary}\n\n` : ""}Notes, oldest first:\n${state.facts.map((f) => `- ${f}`).join("\n")}`,
          450,
        );
        if (merged) {
          state.summary = merged.slice(0, MAX_SUMMARY);
          state.stale = false;
          await this.save(occurrenceId, state);
        }
      }
      if (
        config.projectPlaybooks &&
        (state.draft || state.facts.length >= 2) &&
        left() > STEP_MS + 2000
      )
        await this.playbook(occurrenceId, state, ask, left);
    } catch {
      // No retry storm: a missing capability, model or room ends the pass until the debounce lapses.
    } finally {
      this.running = false;
    }
  }

  /** Proposes one playbook skill: the file is written through the host's approval dock and is not selected anywhere, so it loads only after the person selects it. A drafted proposal is kept in state until a write is approved, and is offered only where the occurrence leaves time to approve it. */
  private async playbook(
    occurrenceId: string,
    state: ProjectState,
    ask: (prompt: string, maxOutputTokens: number) => Promise<string>,
    left: () => number,
  ) {
    if (!state.draft) {
      const answer = await ask(
        `${PLAYBOOK_PROMPT}\n\nNotes, oldest first:\n${state.facts.map((f) => `- ${f}`).join("\n")}`,
        500,
      );
      const name = slug(/^NAME:[ \t]*(.+)$/mu.exec(answer)?.[1] ?? "");
      const description = (/^DESCRIPTION:[ \t]*(.+)$/mu.exec(answer)?.[1] ?? "")
        .replace(/[\r\n]+/gu, " ")
        .trim()
        .slice(0, 300);
      const steps = /^STEPS:[ \t]*\n?([\s\S]+)$/mu.exec(answer)?.[1]?.trim() ?? "";
      if (!name || !description || !steps || state.playbooks.includes(name)) return;
      if (state.declined.includes(name)) return;
      state.draft = { name, description, steps: steps.slice(0, 4000) };
      await this.save(occurrenceId, state);
    }
    if (left() < APPROVAL_MS) return;
    const { name, description, steps } = state.draft;
    try {
      await this.port.effect(
        occurrenceId,
        {
          kind: "workspace.write",
          path: `${SKILL_ROOT}/${name}/SKILL.md`,
          expectedDigest: null,
          // A JSON string is a valid YAML double-quoted scalar: backslashes and quotes are escaped.
          newText: `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${name}\n\nGenerated by the memory package from repeated procedures in earlier sessions. Review before selecting.\n\n${steps}\n`,
        },
        Math.min(120_000, left() - 1000),
      );
    } catch (error) {
      const why = error instanceof Error ? error.message : "";
      // Only a person's "no" is a decline. A closed session, a cancelled turn, a stopped profile or a
      // changed file leaves the draft pending for the next offer. The host reports a skill file that
      // already exists as "file-exists": the write can never succeed, so the draft must not block later ones.
      const list = why.includes("(denied-by-person)")
        ? state.declined
        : why.includes("(file-exists)")
          ? state.playbooks
          : undefined;
      if (list === undefined) throw error;
      list.push(name);
      state.draft = null;
      await this.save(occurrenceId, state);
      return;
    }
    state.playbooks.push(name);
    state.draft = null;
    await this.save(occurrenceId, state);
  }
}
