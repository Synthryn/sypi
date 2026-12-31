import { randomUUID } from "node:crypto";
import {
  plural,
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import { IDLE, root } from "./declarations.ts";
import {
  hitCard,
  installedCard,
  kindsOf,
  text as textNode,
  type Act,
  type Node,
  type Review,
} from "./cards.ts";
import { reviewNodes } from "./review-view.ts";
import { browseNodes, MODES, marketNodes } from "./market-cards.ts";
import { closeDetail, openDetail, refresh } from "./market-ops.ts";
import { configuration, type Configuration } from "./config.ts";
import { draft } from "./draft.ts";
import { MAX_REVIEWS, Operations, nextReviewId } from "./ops.ts";
import type { Context, Outcome } from "./context.ts";
import { Store, skillsRoot } from "./store.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
/** Time kept back from a tool call's deadline to answer the model after the wait. */
const REVIEW_MARGIN_MS = 3000;
const MAX_HITS = 10;
const MAX_NODES = 30;
const MAX_LISTED = 50;

const SUBCOMMANDS = ["search", "install", "installed", "update", "remove", "market"];
const looksLikeSource = (text: string) => /[/:\\]|^[~.]/u.test(text);

export class SkillsConsumer {
  private readonly contexts = new Map<string, Context>();
  private readonly sessionReviews = new Map<string, Context["reviews"]>();
  private readonly store: Store;
  private readonly ops: Operations;
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly environment: { workspace: string; stateDirectory: string },
  ) {
    this.store = new Store(environment.stateDirectory);
    this.ops = new Operations(this.store, environment);
  }

  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  /** Open reviews belong to the session, so a newer panel still offers a draft the model is waiting on. */
  private reviewsOf(sessionId: string): Context["reviews"] {
    let reviews = this.sessionReviews.get(sessionId);
    if (!reviews) {
      reviews = new Map();
      this.sessionReviews.set(sessionId, reviews);
    }
    return reviews;
  }
  private context(scope: PluginHostScope): Context {
    const key = this.key(scope);
    let context = this.contexts.get(key);
    if (!context) {
      context = {
        queue: Promise.resolve(),
        viewRevision: this.view.revision,
        status: "",
        query: "",
        hits: [],
        mode: "mine",
        market: { query: "", heading: "", listings: [] },
        reviews: this.reviewsOf(scope.sessionId),
        acts: new Map(),
      };
      this.contexts.set(key, context);
    }
    return context;
  }

  private async configure(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  private nodes(context: Context, config: Configuration): Node[] {
    const acts = new Map<string, Act>();
    const status = textNode("status", context.status || IDLE);
    // An open review has the panel to itself: its button approves everything the panel says. The newest
    // is shown, which is the one the status line is about.
    const open = [...context.reviews].at(-1);
    if (open !== undefined) {
      const [id, { review }] = open;
      const more = context.reviews.size - 1;
      const children = [
        status,
        ...(more === 0 ? [] : [textNode("more", `${plural(more, "more review")} after this one.`)]),
        ...reviewNodes(id, review, acts),
      ];
      context.acts = acts;
      return children;
    }
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const installed = this.store.list(directory);
    const children: Node[] = [...browseNodes(context), status];
    if (context.mode !== "mine") {
      const byName = new Map(installed.map((entry) => [entry.name, entry]));
      children.push(
        ...marketNodes(
          context,
          (listing) => {
            const here = byName.get(listing.skillId);
            return !here ? "new" : here.record ? "installed" : "unmanaged";
          },
          acts,
          config.repositoryBase,
        ),
      );
      context.acts = acts;
      return children;
    }

    for (const [index, hit] of context.hits.slice(0, MAX_HITS).entries())
      children.push(hitCard(index, hit, acts));
    const room = MAX_NODES - children.length - 1;
    if (installed.length > 0)
      children.push({
        kind: "text",
        nodeId: "installed-title",
        text: `Installed in ${config.skillsDirectory} (${installed.length})`,
      });
    for (const [index, entry] of installed.slice(0, Math.max(0, room)).entries())
      children.push(installedCard(index, entry, acts));
    if (installed.length > room)
      children.push({
        kind: "text",
        nodeId: "installed-more",
        text: `… and ${installed.length - room} more`,
      });
    context.acts = acts;
    return children;
  }

  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
  ) {
    const run = context.queue.then(() => this.publishNow(occurrenceId, scope, context, config));
    context.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
  ) {
    const children = this.nodes(context, config);
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "skills",
          viewRevision: randomUUID(),
        },
        requiredInteractions: kindsOf({ ...root, children }),
        fallback: { kind: "text", text: context.status || IDLE },
        root: { ...root, children },
      },
    };
    const value = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    const revision = (value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
  }

  /** Runs a tool or the slash command; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.configure(occurrenceId, scope);
    if (
      handlerId === "skill.create" ||
      handlerId === "skill.update" ||
      handlerId === "skill.delete"
    )
      return this.propose(handlerId, occurrenceId, scope, config, input, remainingMs);
    const text = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
    if (text !== undefined && text !== null && (typeof text !== "string" || text.length > 2048))
      throw new Error(
        "Use /skills [search <words> | market [words] | install <source> | installed | update [name] | remove <name>]",
      );
    const context = this.context(scope);
    await this.run(
      occurrenceId,
      scope,
      context,
      config,
      typeof text === "string" ? text.trim() : "",
    );
    return { status: context.status, reviews: context.reviews.size };
  }

  /** One user request, from the command or the search box; failures become the panel's status line. */
  private async run(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
    line: string,
  ) {
    const [first = "", ...rest] = line.split(/\s+/u);
    const sub = SUBCOMMANDS.includes(first)
      ? first
      : line === ""
        ? "installed"
        : looksLikeSource(line)
          ? "install"
          : "search";
    const args = SUBCOMMANDS.includes(first) ? rest : line.split(/\s+/u);
    if (sub === "market") {
      context.mode = "market";
      context.market.query = args.join(" ");
      await this.market(occurrenceId, scope, context, config);
      return;
    }
    context.mode = "mine";
    try {
      if (sub === "search") await this.ops.search(context, config, args.join(" "));
      else if (sub === "install") await this.ops.install(context, config, args[0] ?? "", args[1]);
      else if (sub === "update") await this.ops.update(context, config, args[0]);
      else if (sub === "remove") this.ops.askRemove(context, config, args[0] ?? "");
      else {
        context.hits = [];
        context.status = IDLE;
      }
    } catch (error) {
      context.status = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, context, config);
  }

  /** The hook before a request: with `listSkills` on, one line naming the installed skills (names only). */
  async skillsLine(occurrenceId: string, scope: PluginHostScope): Promise<string> {
    const config = await this.configure(occurrenceId, scope);
    if (!config.listSkills) return "";
    const names = this.store
      .list(skillsRoot(this.environment.workspace, config.skillsDirectory))
      .map((entry) => entry.name)
      .slice(0, MAX_LISTED);
    return names.length === 0 ? "" : `Installed skills: ${names.join(", ")}`;
  }

  /**
   * `skill.create`, `skill.update` and `skill.delete`: the model proposes, the user reads the same review
   * sheet and confirms; the call waits for the answer.
   */
  private async propose(
    handlerId: "skill.create" | "skill.update" | "skill.delete",
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    input: PluginHostJson,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    let review: Review;
    if (handlerId === "skill.delete") {
      const name = (input as { name?: unknown } | null)?.name;
      if (typeof name !== "string") throw new Error("name is required");
      review = this.ops.proposeRemoval(config, name);
    } else {
      const pkg = draft(input);
      if (handlerId === "skill.update")
        review = this.ops.proposeUpdate(
          config,
          pkg,
          Array.isArray((input as { files?: unknown } | null)?.files),
        );
      else {
        const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
        if (this.store.list(directory).some((entry) => entry.name === pkg.name))
          throw new Error(
            `A skill named ${pkg.name} already exists in ${config.skillsDirectory}; choose another name.`,
          );
        review = { kind: "create", name: pkg.name, pkg, source: "drafted by the model" };
      }
    }
    const { name } = review;
    const context = this.context(scope);
    if (context.reviews.size >= MAX_REVIEWS)
      throw new Error("Finish or cancel the open reviews first.");
    const id = nextReviewId();
    const decided = new Promise<Outcome>((resolve) => {
      context.reviews.set(id, { review, decide: resolve });
    });
    context.status = {
      create: `The model drafted ${name}. Read it and choose below.`,
      update: `The model proposes changes to ${name}. Read them and choose below.`,
      remove: `The model asks to delete ${name}. Choose Remove or Cancel.`,
    }[review.kind as "create" | "update" | "remove"];
    await this.publish(occurrenceId, scope, context, config);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<Outcome>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            status: "expired",
            message: "The user did not answer in time; nothing was changed.",
          }),
        Math.max(0, remainingMs - REVIEW_MARGIN_MS),
      );
    });
    const outcome = await Promise.race([decided, expired]);
    clearTimeout(timer);
    if (outcome.status === "expired" && context.reviews.delete(id)) {
      context.status = `Expired: ${name} was not changed.`;
      await this.publish(occurrenceId, scope, context, config).catch(() => undefined);
    }
    const status =
      handlerId === "skill.delete" && outcome.status === "saved" ? "deleted" : outcome.status;
    return { status, name, note: outcome.message.slice(0, 500) };
  }

  /** A button or the search box. Only a confirm button changes the skills folder. */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
  ): Promise<PluginHostJson> {
    const occurrenceId = params.occurrenceId;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /skills first");
    const config = await this.configure(occurrenceId, params.scope);
    const text = params.value.kind === "input" ? params.value.text.trim() : "";
    if (params.value.kind === "input" && params.nodeId === "search") {
      if (context.mode === "mine")
        await this.run(occurrenceId, params.scope, context, config, text);
      else {
        // Enter in Trending searches the whole index.
        context.mode = "market";
        context.market.query = text;
        await this.market(occurrenceId, params.scope, context, config);
      }
      return { status: context.status };
    }
    if (params.value.kind === "choice" && params.nodeId === "mode") {
      const picked = params.value.optionId;
      const mode = MODES.find((option) => option.id === picked)?.id;
      if (!mode) throw new Error("Unknown browse tab");
      context.mode = mode;
      if (mode === "mine") {
        delete context.market.detail;
        await this.publish(occurrenceId, params.scope, context, config);
      } else await this.market(occurrenceId, params.scope, context, config);
      return { status: context.status };
    }
    const act = params.value.kind === "press" ? context.acts.get(params.nodeId) : undefined;
    if (!act) throw new Error("Unsupported skills action");
    const directory = skillsRoot(this.environment.workspace, config.skillsDirectory);
    const effect = (spec: PluginHostEffectSpec, ms?: number) => this.effect(occurrenceId, spec, ms);
    try {
      if (act.kind === "review") {
        const hit = context.hits[act.hit];
        if (!hit) throw new Error("That result is no longer available");
        this.ops.stage(context, config, hit);
      } else if (act.kind === "update") await this.ops.update(context, config, act.name);
      else if (act.kind === "ask-remove") this.ops.askRemove(context, config, act.name);
      else if (act.kind === "details") await openDetail(effect, context, config, act.index);
      else if (act.kind === "close-details") closeDetail(context);
      else if (act.kind === "market-install") await this.ops.installListed(context, config);
      else await this.ops.decide(context, config, directory, act);
    } catch (error) {
      context.status = `Not done: ${error instanceof Error ? error.message : String(error)}`;
    }
    await this.publish(occurrenceId, params.scope, context, config);
    return { status: context.status };
  }

  /** Fills the marketplace tab and publishes; a failure becomes the status line, the old list stays. */
  private async market(
    occurrenceId: string,
    scope: PluginHostScope,
    context: Context,
    config: Configuration,
  ) {
    await refresh((spec, ms) => this.effect(occurrenceId, spec, ms), context, config);
    await this.publish(occurrenceId, scope, context, config);
  }
}
