import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { findChecker, type Checker } from "./checker.ts";
import { STATUS_VIEW, WORDS_VIEW } from "./declarations.ts";
import { textDelivery } from "./ghost.ts";
import type { Host } from "./host.ts";
import { Publisher, type Registration } from "./publisher.ts";
import { settingsOf } from "./settings.ts";
import { proseWords, typoLine, Vocabulary } from "./words.ts";

const NO_CHECKER = "Spelling: no checker (install aspell)";

/**
 * Checks the words of each message you send with the machine's spell checker and, on the surfaces a
 * package has, names the typos in the status line and offers your correctly spelt words (and, with
 * autocorrect, the right spelling of your typos) to finish the word being typed. It never sees the
 * draft, so it cannot underline or rewrite what is being typed.
 */
export class Spelling {
  private readonly publisher: Publisher;
  private readonly vocabulary = new Vocabulary();
  /** What each session was last offered, so an unchanged text is not published again. */
  private readonly offered = new Map<string, string>();
  /** Checks run one at a time, off the event path, so a slow checker never holds up anything else. */
  private queue: Promise<unknown> = Promise.resolve();
  private checker: Promise<Checker | undefined> | undefined;
  constructor(
    private readonly host: Host,
    private readonly wordsRegistration: Registration,
    private readonly statusRegistration: Registration,
    private readonly configuration: (occurrenceId: string) => Promise<unknown>,
    private readonly find: () => Promise<Checker | undefined> = findChecker,
  ) {
    this.publisher = new Publisher(host);
  }

  private async offer(
    occ: string,
    scope: PluginHostScope,
    registration: Registration,
    viewId: string,
    text: string,
  ): Promise<void> {
    const key = `${viewId}/${scope.sessionId}`;
    if ((this.offered.get(key) ?? "") === text) return;
    await this.publisher.publish(
      occ,
      scope,
      registration,
      textDelivery(this.host.instance, scope, text, viewId),
    );
    this.offered.set(key, text);
  }

  observe(occ: string, event: PluginObserverInput): Promise<void> {
    if (event.context.kind !== "operation" || event.phase !== "message.committed") {
      return Promise.resolve();
    }
    const message = event.message;
    if (message?.role !== "user") return Promise.resolve();
    const { scope } = event.context;
    const run = this.queue.then(() => this.check(occ, scope, message.text));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async check(occ: string, scope: PluginHostScope, text: string): Promise<void> {
    const settings = settingsOf(await this.configuration(occ));
    const on = settings.typoDetection || settings.autocomplete || settings.autocorrect;
    let line = "";
    let words = "";
    if (on) {
      this.checker ??= this.find();
      const checker = await this.checker;
      const found = proseWords(text);
      let misspelt: Awaited<ReturnType<Checker["check"]>> | undefined;
      if (checker && found.length > 0) {
        try {
          misspelt = await checker.check(found);
        } catch {
          misspelt = undefined; // a checker that fails is as good as none: stay quiet
        }
      }
      if (!checker) line = NO_CHECKER;
      else if (misspelt) {
        const fixes = new Map<string, string>();
        for (const [typo, guesses] of misspelt) fixes.set(typo, guesses[0] ?? "");
        this.vocabulary.learn(
          found.filter((word) => !misspelt.has(word)),
          [...fixes.values()].filter(Boolean),
        );
        if (settings.typoDetection) line = typoLine(fixes);
      }
      words = this.vocabulary.published(settings.autocorrect, settings.autocomplete);
    }
    await this.offer(occ, scope, this.statusRegistration, STATUS_VIEW, line);
    await this.offer(occ, scope, this.wordsRegistration, WORDS_VIEW, words);
  }
}
