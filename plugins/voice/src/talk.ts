import type { Settings } from "./config.ts";
import { Conversation, type Phase } from "./conversation.ts";
import { openMic, speech, transcriber, type Mic, type Voice } from "./engines.ts";
import type { Speaker } from "./speaker.ts";
import { prepare } from "./text.ts";

/** The channel id and sender this package declares; the host routes a turn only for a sender the user listed. */
export const CHANNEL = "voice";
export const SENDER = "voice";

/** What the panel shows of the conversation. */
export interface TalkView {
  readonly phase: Phase;
  readonly muted: boolean;
  /** The last thing heard, or the last failure. */
  readonly line: string | undefined;
}

export interface TalkPorts {
  /** Sends one turn into the session as the voice channel's sender. */
  inbound(conversation: string, text: string): void;
  /** The phase, mute switch or a line changed. */
  changed(): void;
}

const LABEL: Record<Phase, string> = {
  off: "Off",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};
export const talkStatus = (view: TalkView): string =>
  `${view.muted ? "Muted · " : ""}${LABEL[view.phase]}`;

/**
 * Hands-free conversation on local engines: microphone → VAD → speech-to-text → the session (as the
 * voice channel) → the reply, sentence by sentence, through text-to-speech.
 */
export class Talk {
  private conversation: Conversation | undefined;
  private mic: Mic | undefined;
  private voice: Voice | undefined;
  private line: string | undefined;
  private config: Settings | undefined;

  constructor(
    private readonly speaker: Speaker,
    private readonly ports: TalkPorts,
    private readonly open: typeof openMic = openMic,
  ) {}

  get active(): boolean {
    return this.conversation !== undefined;
  }

  get view(): TalkView {
    return {
      phase: this.conversation?.phase ?? "off",
      muted: this.conversation?.muted ?? false,
      line: this.line,
    };
  }

  /** Starts the conversation; the answer is one sentence, a `⚠` one when something is missing. */
  start(config: Settings): string {
    if (this.conversation) return "Already in a conversation.";
    if (!config.conversation)
      return "⚠ Conversation is off. Turn on “Conversation” in the voice settings first.";
    if (!config.voiceSenders.split(/[\s,]+/u).includes(SENDER))
      return `⚠ Add “${SENDER}” to “Voice senders” in the voice settings and approve the package's channel capability, so spoken turns can reach the session.`;
    const stt = transcriber(config);
    if ("problem" in stt) return `⚠ ${stt.problem}`;
    const voice = speech(config, this.speaker);
    if ("problem" in voice) return `⚠ ${voice.problem}`;
    this.config = config;
    this.line = undefined;
    const conversation = new Conversation(
      {
        transcribe: stt,
        submit: (text, turn) => {
          this.line = `Heard: ${text}`;
          this.ports.inbound(`t${turn}`, text);
        },
        say: (sentence) => voice.say(sentence),
        stopSpeech: () => voice.stop(),
        changed: () => this.ports.changed(),
        failed: (reason) => {
          this.line = `⚠ ${reason}`;
        },
      },
      { level: config.talkLevel, pauseMs: config.talkPauseMs, bargeIn: config.talkBargeIn },
    );
    voice.onIdle = () => conversation.spoken();
    const mic = this.open(
      config,
      (frame) => conversation.frame(frame),
      (why) => {
        this.end();
        this.line = `⚠ ${why}`;
        this.ports.changed();
      },
    );
    if ("problem" in mic) return `⚠ ${mic.problem}`;
    this.conversation = conversation;
    this.mic = mic;
    this.voice = voice;
    return `Listening (${voice.label}). Speak when you like; speak over a reply to interrupt it.`;
  }

  /** Ends the conversation: microphone off, speech cut. */
  stop(): string {
    if (!this.conversation) return "No conversation to stop.";
    this.end();
    return "Conversation ended.";
  }

  private end(): void {
    this.mic?.stop();
    this.conversation?.close();
    if (this.voice) this.voice.onIdle = undefined;
    this.conversation = undefined;
    this.mic = undefined;
    this.voice = undefined;
  }

  mute(on: boolean): string {
    if (!this.conversation) return "No conversation is running.";
    this.conversation.mute(on);
    return on ? "Microphone muted." : "Microphone on.";
  }

  /** The Stop control: silence the reply, keep listening. */
  hush(): boolean {
    if (!this.conversation) return false;
    this.conversation.hush();
    return true;
  }

  /** The host's answer to turn `conversation` (`t<turn>`). */
  reply(conversation: string, text: string): void {
    if (!this.conversation || !this.config || !/^t\d+$/u.test(conversation)) return;
    const spoken = prepare(text, this.config).text;
    this.conversation.reply(Number(conversation.slice(1)), spoken);
  }

  /** A run ended: cancelled leaves the conversation (the app's cancel); a failed one returns to listening. */
  settled(outcome: string): void {
    if (outcome === "cancelled") {
      this.end();
      this.line = "Conversation ended by cancel.";
      this.ports.changed();
    } else if (outcome === "failed") this.conversation?.abandoned();
  }
}
