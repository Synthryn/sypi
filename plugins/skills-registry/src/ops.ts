import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { plural } from "@synthryn/sypi/sdk/host";
import type { Act, Hit, Review } from "./cards.ts";
import type { Configuration } from "./config.ts";
import type { Context, Outcome } from "./context.ts";
import { cloneUrl } from "./market.ts";
import { build, type SkillPackage } from "./skill.ts";
import { describe, fetchSkills, locate } from "./source.ts";
import { skillsRoot, type Entry, type Store } from "./store.ts";

export const MAX_REVIEWS = 6;
let serial = 0;
export const nextReviewId = () => `review-${++serial}`;

/** What each user request does to a panel's context; only `decide` touches the skills folder. */
export class Operations {
  constructor(
    private readonly store: Store,
    private readonly environment: { workspace: string; stateDirectory: string },
  ) {}

  hitsOf(
    config: Configuration,
    found: Awaited<ReturnType<typeof fetchSkills>>,
    origin: string,
  ): Hit[] {
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const installed = new Map(this.store.list(directory).map((entry) => [entry.name, entry]));
    return found.skills.map((pkg) => {
      const here = installed.get(pkg.name);
      const state: Hit["state"] = !here
        ? "new"
        : !here.record
          ? "unmanaged"
          : here.digest === pkg.digest
            ? "installed"
            : "update";
      return {
        pkg,
        state,
        source: found.label,
        origin,
        ...(found.commit ? { commit: found.commit } : {}),
      };
    });
  }

  private scratch(): string {
    const path = join(this.environment.stateDirectory, "scratch");
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  }

  async search(context: Context, config: Configuration, query: string) {
    context.query = query;
    if (config.sources.length === 0)
      throw new Error(
        'No search sources are set. Add {"sources":["<git URL or folder>"]} in the package settings, or use /skills install <source>.',
      );
    const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
    const hits: Hit[] = [];
    const failures: string[] = [];
    for (const source of config.sources) {
      try {
        const location = locate(source, this.environment.workspace);
        const found = await fetchSkills(location, this.scratch(), config.sshCommand);
        hits.push(...this.hitsOf(config, found, source));
      } catch (error) {
        failures.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    context.hits = hits.filter((hit) =>
      words.every((word) => `${hit.pkg.name} ${hit.pkg.description}`.toLowerCase().includes(word)),
    );
    context.status = `${context.hits.length} skills match${query ? ` "${query}"` : ""}${failures.length ? `. Could not read ${failures.join("; ")}` : ""}`;
  }

  async install(context: Context, config: Configuration, source: string, name?: string) {
    const location = locate(source, this.environment.workspace);
    const found = await fetchSkills(location, this.scratch(), config.sshCommand);
    const origin = location.kind === "folder" ? location.path : source;
    const hits = this.hitsOf(config, found, origin);
    const problems = found.problems.map((problem) => `${problem.where}: ${problem.reason}`);
    const note = problems.length ? ` Skipped: ${problems.join("; ")}` : "";
    if (hits.length === 0) throw new Error(`${describe(location)} offers no skills.${note}`);
    const chosen = name
      ? hits.filter((hit) => hit.pkg.name === name)
      : hits.length === 1
        ? hits
        : [];
    if (name && chosen.length === 0)
      throw new Error(`${describe(location)} has no skill named ${name}.${note}`);
    context.hits = hits;
    context.query = "";
    context.status = `${describe(location)} offers ${plural(hits.length, "skill")}. Nothing is installed until you review and confirm.${note}`;
    const [only] = chosen;
    if (only) {
      this.stage(context, config, only);
      if (note) context.status += note;
    }
  }

  /** Stages the review for the open marketplace detail: clones its repository, finds the skill, shows files and digest. */
  async installListed(context: Context, config: Configuration) {
    const listing = context.market.detail?.listing;
    const url = listing && cloneUrl(config.repositoryBase, listing.source);
    if (!listing || !url) throw new Error("This skill cannot be installed from here");
    await this.install(context, config, url, listing.skillId);
    delete context.market.detail;
  }

  /** Opens the review sheet for one hit; the skill folder is untouched until the user confirms. */
  stage(context: Context, config: Configuration, hit: Hit): void {
    if (hit.state === "unmanaged")
      throw new Error(
        `${hit.pkg.name} already exists in ${config.skillsDirectory} and was not installed by the skills registry; rename or remove that folder first.`,
      );
    if (hit.state === "installed") {
      context.status = `${hit.pkg.name} is already installed and up to date.`;
      return;
    }
    if (context.reviews.size >= MAX_REVIEWS)
      throw new Error("Finish or cancel the open reviews first.");
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const before = hit.state === "update" ? this.store.files(directory, hit.pkg.name) : undefined;
    const beforeDigest =
      hit.state === "update"
        ? this.store.list(directory).find((entry) => entry.name === hit.pkg.name)?.digest
        : undefined;
    context.reviews.set(nextReviewId(), {
      review: {
        kind: hit.state === "update" ? "update" : "install",
        name: hit.pkg.name,
        pkg: hit.pkg,
        source: hit.source,
        origin: hit.origin,
        ...(hit.commit ? { commit: hit.commit } : {}),
        ...(before && beforeDigest ? { before, beforeDigest } : {}),
      },
    });
    context.status = `Review ${hit.pkg.name}: the files and digest are below. Nothing is written until you confirm.`;
  }

  async update(context: Context, config: Configuration, name?: string) {
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const targets = this.store
      .list(directory)
      .filter((entry) => entry.record?.origin && (!name || entry.name === name));
    if (targets.length === 0)
      throw new Error(
        name
          ? `${name} was not installed by the skills registry.`
          : "No installed skill can be updated.",
      );
    const fetched = new Map<string, Awaited<ReturnType<typeof fetchSkills>>>();
    let current = 0;
    const failures: string[] = [];
    context.hits = [];
    for (const entry of targets) {
      const origin = entry.record?.origin as string;
      try {
        if (!fetched.has(origin))
          fetched.set(
            origin,
            await fetchSkills(
              locate(origin, this.environment.workspace),
              this.scratch(),
              config.sshCommand,
            ),
          );
        const found = fetched.get(origin) as Awaited<ReturnType<typeof fetchSkills>>;
        const hit = this.hitsOf(config, found, origin).find(
          (candidate) => candidate.pkg.name === entry.name,
        );
        if (!hit) failures.push(`${entry.name} is no longer offered by ${origin}`);
        else if (hit.state === "installed") current++;
        else this.stage(context, config, hit);
      } catch (error) {
        failures.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    context.status = `${plural(context.reviews.size, "update")} to review, ${current} up to date${failures.length ? `. ${failures.join("; ")}` : ""}`;
  }

  /** A skill this plugin installed: the only kind it may change or delete. */
  managed(config: Configuration, name: string): Entry {
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const entry = this.store.list(directory).find((item) => item.name === name);
    if (!entry?.record)
      throw new Error(`${name || "That skill"} was not installed by the skills registry.`);
    return entry;
  }
  /** The review of a model-proposed replacement for an installed skill; resource files not listed are kept. */
  proposeUpdate(config: Configuration, pkg: SkillPackage, listed: boolean): Review {
    const entry = this.managed(config, pkg.name);
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const before = this.store.files(directory, pkg.name);
    let next = pkg;
    if (!listed) {
      const kept = before.filter((file) => file.path !== "SKILL.md");
      const built = build([...pkg.files, ...kept]);
      if (!built.ok) throw new Error(built.reason);
      next = built.pkg;
    }
    return {
      kind: "update",
      name: pkg.name,
      pkg: next,
      source: "updated by the model",
      before,
      beforeDigest: entry.digest,
    };
  }
  proposeRemoval(config: Configuration, name: string): Review {
    const entry = this.managed(config, name);
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    return {
      kind: "remove",
      name,
      source: entry.record?.source ?? directory,
      before: this.store.files(directory, name),
    };
  }
  askRemove(context: Context, config: Configuration, name: string) {
    if (context.reviews.size >= MAX_REVIEWS)
      throw new Error("Finish or cancel the open reviews first.");
    const review = this.proposeRemoval(config, name);
    context.reviews.set(nextReviewId(), { review });
    context.status = `Remove ${name}? The folder and its files are deleted when you confirm.`;
  }

  async decide(
    context: Context,
    config: Configuration,
    directory: string,
    act: Extract<Act, { review: string }>,
  ) {
    const entry = context.reviews.get(act.review);
    if (!entry) throw new Error("That review is already closed");
    context.reviews.delete(act.review);
    const { review } = entry;
    if (act.kind === "cancel") {
      context.status = `Cancelled: ${review.name}. Nothing was changed.`;
      entry.decide?.({ status: "discarded", message: "The user cancelled; nothing was saved." });
      return;
    }
    let outcome: Outcome;
    try {
      const current = this.store.list(directory).find((item) => item.name === review.name);
      if (review.kind === "install" && current)
        throw new Error(`${review.name} was added to ${config.skillsDirectory} after the review`);
      if (review.kind === "update" && current?.digest !== review.beforeDigest)
        throw new Error(
          `${review.name} changed on disk after the review; run /skills update again`,
        );
      if (review.kind === "remove") this.store.remove(directory, review.name);
      else if (review.pkg)
        this.store.install(directory, review.pkg, {
          source: review.source,
          ...(review.origin ? { origin: review.origin } : {}),
          ...(review.commit ? { commit: review.commit } : {}),
        });
      const done = { install: "Installed", update: "Updated", remove: "Removed", create: "Saved" }[
        review.kind
      ];
      context.status =
        review.kind === "remove"
          ? `Removed ${review.name}.`
          : `${done} ${review.name}. Enable it on the Skills page to use it in a session.`;
      outcome = { status: "saved", message: `${done} ${review.name} in ${config.skillsDirectory}` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      context.status = `Not done: ${message}`;
      outcome = { status: "failed", message };
    }
    context.hits = context.hits.map((hit) =>
      hit.pkg.name === review.name
        ? { ...hit, state: review.kind === "remove" ? "new" : "installed" }
        : hit,
    );
    entry.decide?.(outcome);
  }
}
