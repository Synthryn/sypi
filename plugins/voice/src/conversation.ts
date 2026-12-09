/** Samples per frame: 30 ms of 16 kHz mono. */
export const FRAME = 480;
export const FRAME_MS = 30;

export type Phase = "off" | "listening" | "thinking" | "speaking";

export interface Tuning {
  /** RMS (0 to 32767) a frame must exceed to count as speech. */
  readonly level: number;
  /** Quiet that ends a turn. */
  readonly pauseMs: number;
  /** Whether speech while the reply is being read cuts it off. */
  readonly bargeIn: boolean;
}

export interface Ports {
  /** Text of one utterance (16 kHz mono PCM); "" when nothing was understood. */
  transcribe(pcm: Int16Array): Promise<string>;
  /** Hands a finished turn to the session. */
  submit(text: string, turn: number): void;
  /** Queues one sentence for speech. */
  say(sentence: string): void;
  /** Cuts speech off at once and drops what is queued. */
  stopSpeech(): void;
  /** The phase or mute switch changed. */
  changed(): void;
  /** Speech-to-text failed. */
  failed(reason: string): void;
}

const START_FRAMES = 3;
const PREROLL_FRAMES = 8;
/** Speech over the reply must last this long to count as barge-in, so a cough or a click does not cut it. */
const BARGE_FRAMES = 8;
/** A speaker's own voice reaches the microphone: during playback the bar is this much higher. */
const ECHO_FACTOR = 2.5;
/** Less speech than this in an utterance is noise. */
const MIN_VOICED = 6;
const MAX_FRAMES = Math.floor(30_000 / FRAME_MS);

export const rms = (frame: Int16Array): number => {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, frame.length));
};

/** Sentences of `text`, none longer than `max` characters (cut at a space). */
export function sentences(text: string, max = 280): string[] {
  const out: string[] = [];
  for (const piece of text.split(/(?<=[.!?…])\s+|\n+/u)) {
    let rest = piece.trim();
    while (rest.length > max) {
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > 0 ? cut : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest !== "") out.push(rest);
  }
  return out;
}

/**
 * The turn-taking machine: microphone frames in; VAD end of turn → speech-to-text → submit; the
 * reply goes out sentence by sentence; speech over the reply stops it and starts the next turn.
 * It owns no audio device: everything outside is a port, so it runs on fake frames.
 */
export class Conversation {
  phase: Phase = "listening";
  muted = false;
  /** The text of the last turn handed to the session. */
  heard: string | undefined;
  /** The turn a reply is still wanted for; speech starting a turn replaces it. */
  turn = 0;
  private utterance: Int16Array[] | undefined;
  private preroll: Int16Array[] = [];
  private voiced = 0;
  private quiet = 0;
  private spoke = 0;

  constructor(
    private readonly ports: Ports,
    private readonly tuning: Tuning,
  ) {}

  private set(phase: Phase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.ports.changed();
  }

  frame(frame: Int16Array): void {
    if (this.muted || this.phase === "off") return;
    const speaking = this.phase === "speaking";
    // Without barge-in the microphone is deaf while the reply plays (its echo is not the user).
    if (speaking && !this.tuning.bargeIn) return;
    const loud = rms(frame) > this.tuning.level * (speaking ? ECHO_FACTOR : 1);
    if (this.utterance === undefined) {
      this.preroll.push(frame);
      if (this.preroll.length > PREROLL_FRAMES + START_FRAMES) this.preroll.shift();
      this.voiced = loud ? this.voiced + 1 : 0;
      if (this.voiced < (speaking ? BARGE_FRAMES : START_FRAMES)) return;
      if (speaking) this.ports.stopSpeech();
      this.utterance = this.preroll;
      this.preroll = [];
      this.voiced = 0;
      this.quiet = 0;
      this.spoke = this.utterance.length;
      this.turn++;
      this.set("listening");
      return;
    }
    this.utterance.push(frame);
    this.quiet = loud ? 0 : this.quiet + 1;
    if (loud) this.spoke++;
    if (
      this.quiet >= Math.ceil(this.tuning.pauseMs / FRAME_MS) ||
      this.utterance.length >= MAX_FRAMES
    )
      this.end();
  }

  private end(): void {
    const frames = this.utterance ?? [];
    const spoke = this.spoke;
    this.utterance = undefined;
    if (spoke < MIN_VOICED) return;
    const pcm = new Int16Array(frames.length * FRAME);
    frames.forEach((frame, at) => pcm.set(frame, at * FRAME));
    const turn = this.turn;
    this.set("thinking");
    void this.transcribed(pcm, turn);
  }

  private async transcribed(pcm: Int16Array, turn: number): Promise<void> {
    let text: string;
    try {
      text = await this.ports.transcribe(pcm);
    } catch (cause) {
      if (turn !== this.turn || this.phase === "off") return;
      this.ports.failed(String(cause instanceof Error ? cause.message : cause));
      this.set("listening");
      return;
    }
    if (turn !== this.turn || this.phase === "off") return;
    if (text.trim() === "") return this.set("listening");
    this.heard = text.trim();
    this.ports.submit(this.heard, turn);
    this.ports.changed();
  }

  /** The session's answer to `turn`; false when newer speech replaced it or the mode ended. */
  reply(turn: number, text: string): boolean {
    if (
      turn !== this.turn ||
      (this.phase !== "thinking" && this.phase !== "speaking") ||
      this.heard === undefined
    )
      return false;
    const parts = sentences(text);
    if (parts.length === 0) {
      this.set("listening");
      return true;
    }
    this.set("speaking");
    for (const part of parts) this.ports.say(part);
    return true;
  }

  /** The session ended the turn without an answer (failed run): back to listening. */
  abandoned(): void {
    if (this.phase === "thinking") this.set("listening");
  }

  /** The speaker finished everything queued. */
  spoken(): void {
    if (this.phase === "speaking") this.set("listening");
  }

  /** The Stop control: silence now, keep listening. */
  hush(): void {
    this.ports.stopSpeech();
    this.spoken();
  }

  mute(on: boolean): void {
    if (this.muted === on) return;
    this.muted = on;
    this.utterance = undefined;
    this.preroll = [];
    this.voiced = 0;
    this.ports.changed();
  }

  close(): void {
    this.utterance = undefined;
    this.ports.stopSpeech();
    this.turn++;
    this.set("off");
  }
}
