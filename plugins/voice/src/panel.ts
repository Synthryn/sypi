import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { DictationView } from "./dictate.ts";
import type { VoiceInfo } from "./engine.ts";
import type { Host } from "./host.ts";
import { talkStatus, type TalkView } from "./talk.ts";

export const IDLE =
  "Use /dictate to speak a message, /speak to read something aloud, /voice for settings and status.";

export type Node =
  | { readonly kind: "text"; readonly nodeId: string; readonly text: string }
  | { readonly kind: "button"; readonly nodeId: string; readonly label: string }
  | {
      readonly kind: "group";
      readonly nodeId: string;
      readonly label: string;
      readonly children: readonly Node[];
    };
const text = (nodeId: string, value: string): Node => ({
  kind: "text",
  nodeId,
  text: value,
});
const button = (nodeId: string, label: string): Node => ({
  kind: "button",
  nodeId,
  label,
});
const group = (nodeId: string, label: string, children: readonly Node[]): Node => ({
  kind: "group",
  nodeId,
  label,
  children,
});
const root = (children: readonly Node[]): Node => group("voice", "Voice", children);

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "voice-view",
  viewId: "voice",
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text"],
  fallback: { kind: "text", text: IDLE },
  root: root([text("status", IDLE)]),
  actionHandler: {
    id: "voice-action",
    inputContract: "json-v1",
    outputContract: "json-v1",
  },
};

/** What the panel shows. */
export interface View {
  readonly notice: string;
  readonly speaking: boolean;
  readonly queued: number;
  /** The engine line, or the explanation of why there is none. */
  readonly engine: string;
  readonly ready: boolean;
  readonly auto: string;
  readonly spoken: string | undefined;
  readonly error: string | undefined;
  readonly lastReply: string | undefined;
  readonly voices: readonly VoiceInfo[];
  readonly maxVoices: number;
  readonly dictation: DictationView;
  /** The Download model button and the state of its last press; absent when the local engine is not in use. */
  readonly download:
    | {
        readonly label: string;
        readonly busy: boolean;
        readonly line?: string | undefined;
      }
    | undefined;
  /** Whether the Conversation setting is on; the group is drawn only then. */
  readonly talkEnabled: boolean;
  readonly talk: TalkView;
}

const preview = (value: string, max = 160): string =>
  value.length > max ? `${value.slice(0, max).trimEnd()}…` : value;

const MODEL_BUTTONS = 6;
/** The transcript is kept whole for the buttons, up to what one panel may carry. */
const TRANSCRIPT_MAX = 4000;

/** The dictation group; a line the notice above already says is left out. */
function dictationNodes(view: DictationView, notice: string, download: View["download"]): Node[] {
  const transcript = view.text?.slice(0, TRANSCRIPT_MAX);
  const copyable = view.models
    .filter(({ path }) => Buffer.byteLength(path) <= 230)
    .slice(0, MODEL_BUTTONS);
  return [
    group("dictation", "Dictation", [
      text(
        "dictation-status",
        view.phase === "preparing"
          ? "● Preparing"
          : view.phase === "recording"
            ? "● Recording"
            : view.phase === "transcribing"
              ? "● Transcribing"
              : view.ready
                ? "○ Ready"
                : "⚠ Not ready",
      ),
      ...(view.ready && view.phase === "recording"
        ? [button("dictate-stop", "Stop and transcribe")]
        : view.ready && view.phase !== "transcribing" && view.phase !== "preparing"
          ? [button("dictate-start", "Start dictating")]
          : []),
      ...view.lines.flatMap((line, at) =>
        line === notice ? [] : [text(`dictation-line-${at}`, line)],
      ),
      ...(view.error === undefined ||
      view.lines.includes(`⚠ ${view.error}`) ||
      notice === `⚠ ${view.error}`
        ? []
        : [text("dictation-error", `⚠ ${view.error}`)]),
      ...(transcript === undefined
        ? []
        : [
            text("dictation-text", preview(transcript, 600)),
            text("payload:dictation", transcript),
            button("client:insert:payload:dictation", "Put in message"),
            button("client:copy:payload:dictation", "Copy text"),
          ]),
      ...(download === undefined
        ? []
        : [
            ...(download.busy ? [] : [button("model-download", download.label)]),
            ...(download.line === undefined || download.line === notice
              ? []
              : [text("model-download-line", download.line)]),
          ]),
      ...(view.models.length === 0
        ? []
        : [
            group(
              "dictation-models",
              `Models found (${view.models.length})`,
              [
                ...view.models.map((model, at) =>
                  text(`model-${at}`, `${model.name} · ${model.megabytes} MB · ${model.path}`),
                ),
                ...copyable.map((model) =>
                  button(`client:copy:${model.path}`, `Copy path of ${model.name}`),
                ),
              ].slice(0, 24),
            ),
          ]),
    ]),
  ];
}

const shownByDictation = (dictation: DictationView, error: string): boolean =>
  dictation.error === error || dictation.lines.includes(`⚠ ${error}`);

export function nodesOf(view: View): Node[] {
  const voices = view.voices.slice(0, view.maxVoices);
  return [
    // First, so the answer to a command is in view before the long dictation group.
    ...(view.notice === "" ? [] : [text("notice", view.notice)]),
    ...(view.talkEnabled
      ? [
          group("talk", "Conversation", [
            text("talk-status", `● ${talkStatus(view.talk)}`.replace("● Off", "○ Off")),
            ...(view.talk.line === undefined || view.talk.line === view.notice
              ? []
              : [text("talk-line", preview(view.talk.line))]),
            ...(view.talk.phase === "off"
              ? [button("talk-start", "Start conversation")]
              : [
                  button("talk-mute", view.talk.muted ? "Unmute microphone" : "Mute microphone"),
                  button("talk-hush", "Stop speaking"),
                  button("talk-end", "End conversation"),
                ]),
          ]),
        ]
      : []),
    ...dictationNodes(view.dictation, view.notice, view.download),
    text(
      "status",
      view.speaking
        ? `● Speaking${view.queued > 0 ? `, ${view.queued} waiting` : ""}`
        : view.ready
          ? "○ Quiet"
          : "⚠ No speech engine",
    ),
    ...(view.ready
      ? [
          button("stop", "Stop speaking"),
          button("speak-last", "Read last reply"),
          button("test", "Test the voice"),
        ]
      : []),
    text("engine", view.engine),
    text("auto", view.auto),
    // The dictation group already says it when this is its own problem.
    ...(view.error === undefined ||
    shownByDictation(view.dictation, view.error) ||
    view.notice === `⚠ ${view.error}`
      ? []
      : [text("error", `⚠ ${view.error}`)]),
    ...(view.spoken === undefined
      ? []
      : [group("spoken", "Last spoken", [text("spoken-text", preview(view.spoken, 600))])]),
    ...(view.lastReply === undefined
      ? []
      : [group("reply", "Last reply seen", [text("reply-text", preview(view.lastReply, 600))])]),
    ...(voices.length === 0
      ? []
      : [
          group(
            "voices",
            `Voices (${view.voices.length})`,
            voices.map((voice, at) => text(`voice-${at}`, `${voice.name} · ${voice.language}`)),
          ),
        ]),
  ];
}

/** Publishes the voice panel of an operation; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  async show(occurrenceId: string, scope: PluginHostScope, view: View) {
    const children = nodesOf(view);
    const key = JSON.stringify([scope.operationId, scope.runId]);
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
          pluginId: this.host.instance.package.id,
          pluginGeneration: this.host.instance.generation,
          viewId: "voice",
          viewRevision: randomUUID(),
        },
        requiredInteractions: [
          "group",
          "text",
          ...(view.ready || view.dictation.ready || view.talkEnabled ? ["button" as const] : []),
        ],
        fallback: { kind: "text", text: view.engine },
        root: root(children),
      },
    };
    const result = (await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, result.revision);
  }
}
