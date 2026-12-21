import type {
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostObserveParams,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { Settings } from "./config.ts";
import { dictate, dictationView } from "./dictate.ts";
import type { Dictation } from "./dictation.ts";
import { detect, listVoices, type Engine } from "./engine.ts";
import { AUTOS, effective, parseSession, type Auto, type Host, type SessionState } from "./host.ts";
import type { Panel, View } from "./panel.ts";
import type { Recorder } from "./recorder.ts";
import type { Speaker } from "./speaker.ts";
import { SENDER, Talk } from "./talk.ts";
import { expandHome } from "./models.ts";
import { WHISPER_MODELS, type PinnedModel } from "./whisper-models.ts";
import { prepare } from "./text.ts";

export interface Invocation {
  readonly occurrenceId: string;
  readonly scope: PluginHostScope;
}

const USAGE =
  "Use /dictate to speak a message, /speak to read the last reply, /speak <text> to read something, /speak stop (or /hush) to stop, /voice for the panel, /voice replies|approvals|finished on|off.";
const onOff = (on: boolean) => (on ? "on" : "off");
const TEST_TEXT = "This is how SyPi sounds.";
const MAX_SPEAK = 8000;

const headWithEllipsis = (value: string, max = 300): string =>
  value.length > max ? `${value.slice(0, max)}…` : value;

/** The session's resolved settings and switches; cached until the configuration revision changes. */
interface Resolved {
  readonly config: Settings;
  readonly state: SessionState;
}
/** `loaded` is false when the switches could not be read (a request hook may not read state). */
type Cached = Resolved & { readonly configRevision: string; readonly loaded: boolean };

export class Voice {
  private readonly cache = new Map<string, Cached>();
  private readonly announced = new Set<string>();

  constructor(
    private readonly host: Host,
    private readonly panel: Panel,
    readonly recorder: Recorder,
    private readonly speaker: Speaker,
    private readonly dictation: Dictation,
    inbound: (conversation: string, text: string) => void,
    private readonly models: readonly PinnedModel[] = WHISPER_MODELS,
  ) {
    this.talk = new Talk(speaker, { inbound, changed: () => this.refresh() });
    // Sending a dictation starts a turn, so it needs the consent the conversation needs.
    dictation.onTranscript = (text, config) => {
      if (
        !config.dictationAutoSend ||
        !config.conversation ||
        !config.voiceSenders.split(/[\s,]+/u).includes(SENDER)
      )
        return false;
      inbound(`d${++this.dictated}`, text);
      return true;
    };
  }

  private dictated = 0;
  /** The model download in progress, if any; its last outcome stays until the next press. */
  private fetching = false;
  private fetched: string | undefined;

  private readonly talk: Talk;
  /** The newest call seen: the panel of a running conversation is redrawn with it. */
  private current: Invocation | undefined;

  /** shortcut: redraws with the last occurrence seen, which lapses after about a minute; a later event or command redraws once more. */
  private refresh(): void {
    if (this.current) void this.show(this.current, "").catch(() => undefined);
  }

  /** The host's answer to a spoken turn. */
  channelReply(conversation: string, text: string): void {
    this.talk.reply(conversation, text);
  }

  /** Settings and switches for a session; commands, tools and observers may read the saved switches. */
  async resolve({ occurrenceId, scope }: Invocation, fresh = false): Promise<Resolved> {
    this.current = { occurrenceId, scope };
    const cached = this.cache.get(scope.sessionId);
    if (!fresh && cached?.loaded && cached.configRevision === scope.configRevision) return cached;
    const config = await this.host.settings(occurrenceId, scope.configRevision);
    const { state } = await this.host.load(occurrenceId, scope.sessionId);
    const resolved = { config, state, configRevision: scope.configRevision, loaded: true };
    this.cache.set(scope.sessionId, resolved);
    return resolved;
  }

  /**
   * What the request hooks see. Hooks have no state access, so they use the switches the last
   * command, tool call or run end loaded (else the package settings); a failure means no instruction.
   */
  async control(occurrenceId: string, scope: PluginHostScope) {
    let cached = this.cache.get(scope.sessionId);
    if (cached?.configRevision !== scope.configRevision) {
      const config = await this.host.settings(occurrenceId, scope.configRevision);
      cached = {
        config,
        state: cached?.state ?? parseSession(null),
        configRevision: scope.configRevision,
        loaded: false,
      };
      this.cache.set(scope.sessionId, cached);
    }
    return { config: cached.config, auto: effective(cached.config, cached.state) };
  }

  /** The last assistant message of each session's running turn, spoken when the run settles in `yield` mode. */
  private readonly unspoken = new Map<string, string>();

  private say(
    config: Settings,
    source: string,
  ): { text: string; engine: Engine; truncated: boolean; status: string } | { problem: string } {
    const engine = detect(config);
    if ("problem" in engine) return engine;
    const spoken = prepare(source, config);
    if (spoken.text === "") return { problem: "There is nothing to say in that text." };
    const status = this.speaker.speak(
      {
        engine,
        voice: config.voice,
        rate: config.rate,
        text: spoken.text,
        model: config.speechModel,
      },
      config.interrupt,
    );
    return { ...spoken, engine, status };
  }

  private async view(
    config: Settings,
    state: SessionState,
    scope: PluginHostScope,
    notice: string,
  ): Promise<View> {
    const engine = detect(config);
    const now = this.speaker.status;
    const auto = effective(config, state);
    return {
      notice,
      speaking: now.speaking,
      queued: now.queued,
      talkEnabled: config.conversation,
      talk: this.talk.view,
      ready: !("problem" in engine),
      engine:
        "problem" in engine
          ? engine.problem
          : `Read aloud with ${engine.kind} (${engine.path})${config.speechModel === undefined ? "" : ` · model: ${config.speechModel}`} · voice: ${config.voice ?? "default"} · ${config.rate} words per minute`,
      auto: `Auto-speak (this session): replies ${onOff(auto.replies)} · approvals ${onOff(auto.approvals)} · finished ${onOff(auto.finished)}`,
      spoken: now.text,
      error: now.error,
      lastReply: this.recorder.lastReply(scope.sessionId),
      voices: "problem" in engine ? [] : await listVoices(engine),
      maxVoices: config.panelVoices,
      dictation: dictationView(config, this.dictation.status),
      download: this.downloadView(config),
    };
  }

  private downloadView(config: Settings): View["download"] {
    const pinned = this.models.find(({ id }) => id === config.downloadModel);
    if (!pinned || config.dictationEngine !== "local") return undefined;
    return {
      label: `Download model ${pinned.id} (${Math.round(pinned.bytes / 1e6)} MB)`,
      busy: this.fetching,
      line: this.fetched,
    };
  }

  /** Fetches the chosen model when the person presses the button; never otherwise. */
  private async download(config: Settings): Promise<string> {
    if (this.fetching) return "A model is already downloading.";
    const pinned = this.models.find(({ id }) => id === config.downloadModel);
    if (!pinned) return "⚠ That model is not on the list.";
    if (config.modelFolder === undefined)
      return "⚠ Set “Extra model folder” in the voice settings first; the model is saved there.";
    const folder = expandHome(config.modelFolder);
    const { downloadModel } = await import("./download.ts");
    this.fetching = true;
    let shown = -1;
    this.fetched = `Downloading ${pinned.file}… 0%`;
    void downloadModel(pinned, folder, ({ done, total }) => {
      const percent = Math.floor((done / total) * 100);
      if (percent === shown) return;
      shown = percent;
      this.fetched = `Downloading ${pinned.file}… ${percent}%`;
      this.refresh();
    })
      .then(
        (path) =>
          (this.fetched = `Downloaded ${pinned.file} to ${path}. It is picked up on the next dictation.`),
        (cause: unknown) =>
          (this.fetched = `⚠ ${pinned.file}: ${cause instanceof Error ? cause.message : String(cause)}`),
      )
      .finally(() => {
        this.fetching = false;
        this.refresh();
      });
    return this.fetched;
  }

  private async show(call: Invocation, notice: string, fresh = false) {
    const { config, state } = await this.resolve(call, fresh);
    await this.panel.show(
      call.occurrenceId,
      call.scope,
      await this.view(config, state, call.scope, notice),
    );
    return { text: notice === "" ? "Voice panel shown." : notice };
  }

  /** Starts speech and describes the outcome in one sentence. */
  private speakNow(config: Settings, source: string): string {
    const done = this.say(config, source);
    if ("problem" in done) return `⚠ ${done.problem}`;
    const words = done.text.split(/\s+/u).length;
    return `${done.status === "queued" ? "Queued" : "Speaking"} ${words} words with ${done.engine.kind}${done.truncated ? " (cut at the length limit)" : ""}.`;
  }

  /** `/speak`, `/hush`, `/dictate` and `/voice`. */
  async command(handler: string, input: PluginHostJson, call: Invocation): Promise<PluginHostJson> {
    const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
    const line = typeof said === "string" ? said.trim() : "";
    const [word = ""] = line.split(/\s+/u);
    const rest = line.slice(word.length).trim();
    const { config } = await this.resolve(call);
    if (handler === "dictate") {
      const text = await dictate(this.dictation, this.speaker, config, word);
      return this.show(call, text, true);
    }
    // The runtime shows a command's answer only through a panel, so every outcome is the panel's notice.
    if (
      handler === "hush" ||
      (word === "stop" && (handler === "voice" || (handler === "speak" && rest === "")))
    ) {
      return this.show(
        call,
        this.speaker.stop() ? "Stopped speaking." : "Nothing was being spoken.",
      );
    }
    if (handler === "speak") {
      const last = this.recorder.lastReply(call.scope.sessionId);
      const source = line !== "" ? line : last;
      return this.show(
        call,
        source === undefined
          ? "No reply seen yet. Ask the model something first, or give /speak the text to read."
          : this.speakNow(config, source),
      );
    }
    if (word === "talk") {
      const notice =
        rest === "stop"
          ? this.talk.stop()
          : rest === "mute" || rest === "unmute"
            ? this.talk.mute(rest === "mute")
            : rest === "hush"
              ? this.hushTalk()
              : this.talk.start(config);
      return this.show(call, notice);
    }
    if (word === "test") return this.show(call, this.speakNow(config, TEST_TEXT));
    if ((AUTOS as readonly string[]).includes(word) && (rest === "on" || rest === "off")) {
      const auto = word as Auto;
      await this.host.update(call.occurrenceId, call.scope, (state) => {
        state[auto] = rest === "on";
      });
      return this.show(call, `Auto-speak for ${auto} is ${rest} for this session.`, true);
    }
    if (word === "" || word === "status") return this.show(call, "");
    return this.show(call, USAGE);
  }

  /** `voice.speak`: the model chooses what is read aloud. */
  async tool(input: PluginHostJson, call: Invocation): Promise<PluginHostJson> {
    const given = (input as { text?: unknown } | null)?.text;
    if (typeof given !== "string" || given.trim() === "" || given.length > MAX_SPEAK)
      throw new Error(`text must be 1 to ${MAX_SPEAK} characters`);
    const { config } = await this.resolve(call);
    const done = this.say(config, given);
    if ("problem" in done)
      return {
        type: "speech",
        summary: "Not spoken",
        text: done.problem,
        truncated: false,
        meta: [],
      };
    return {
      type: "speech",
      summary: done.status === "queued" ? "Queued to speak" : "Speaking",
      text: headWithEllipsis(done.text, 2000),
      truncated: done.truncated,
      meta: [
        { key: "engine", value: done.engine.kind },
        { key: "voice", value: config.voice ?? "default" },
        { key: "rate", value: `${config.rate} wpm` },
      ],
    };
  }

  /** A reply committed (remembered for /speak); approval waiting and run ended: short spoken phrases, if switched on. */
  async observe(params: PluginHostObserveParams) {
    const { event } = params;
    if (event.context.kind !== "operation") return;
    const scope = event.context.scope;
    const call = { occurrenceId: params.occurrenceId, scope };
    if (event.phase === "message.committed") {
      if (event.message?.role !== "assistant") return;
      const { text } = event.message;
      this.recorder.reply(scope.sessionId, text);
      const { config, state } = await this.resolve(call);
      // speakMode replaces the package switches, so only a session switched off silences it.
      // The conversation speaks the reply itself.
      if (state.replies !== false && !this.talk.active) {
        if (config.speakMode === "assistant") this.say(config, text);
        else if (config.speakMode === "yield" && state.finished !== false && text.trim() !== "")
          this.unspoken.set(scope.sessionId, text);
      }
      if (this.unspoken.size > 64)
        this.unspoken.delete(this.unspoken.keys().next().value as string);
    } else if (event.phase === "approval.waiting") {
      const key = event.relatedId ?? event.eventId;
      if (this.announced.has(key)) return;
      const { config, state } = await this.resolve(call);
      if (!effective(config, state).approvals) return;
      this.announced.add(key);
      if (this.announced.size > 256)
        this.announced.delete(this.announced.values().next().value as string);
      this.say(config, config.approvalPhrase);
    } else if (event.phase === "run.settled") {
      this.talk.settled(event.outcome);
      const { config, state } = await this.resolve(call);
      if (this.talk.active) return;
      const reply = this.unspoken.get(scope.sessionId);
      this.unspoken.delete(scope.sessionId);
      const readsReply = state.replies !== false && state.finished !== false;
      if (
        config.speakMode === "yield" &&
        readsReply &&
        reply !== undefined &&
        event.outcome === "completed"
      ) {
        this.say(config, reply);
        return;
      }
      if (!effective(config, state).finished) return;
      if (event.outcome === "completed") this.say(config, config.finishedPhrase);
      else if (event.outcome === "failed") this.say(config, config.failedPhrase);
    }
  }

  /** Panel buttons. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const call = { occurrenceId: params.occurrenceId, scope: params.scope };
    const { config } = await this.resolve(call);
    const pressed = params.value.kind === "press" ? params.nodeId : "";
    const notice =
      pressed === "dictate-start" || pressed === "dictate-stop"
        ? await dictate(
            this.dictation,
            this.speaker,
            config,
            pressed === "dictate-stop" ? "stop" : "",
          )
        : pressed === "model-download"
          ? await this.download(config)
          : pressed === "talk-start"
            ? this.talk.start(config)
            : pressed === "talk-end"
              ? this.talk.stop()
              : pressed === "talk-mute"
                ? this.talk.mute(!this.talk.view.muted)
                : pressed === "talk-hush"
                  ? this.hushTalk()
                  : pressed === "stop"
                    ? this.speaker.stop()
                      ? "Stopped speaking."
                      : "Nothing was being spoken."
                    : pressed === "test"
                      ? this.speakNow(config, TEST_TEXT)
                      : pressed === "speak-last"
                        ? this.speakLast(call, config)
                        : "Not changed: that action is not supported.";
    await this.show(call, notice);
    return { status: notice };
  }

  private hushTalk(): string {
    return this.talk.hush() ? "Stopped speaking." : "No conversation is running.";
  }

  private speakLast(call: Invocation, config: Settings): string {
    const last = this.recorder.lastReply(call.scope.sessionId);
    return last === undefined ? "No reply seen yet." : this.speakNow(config, last);
  }
}
