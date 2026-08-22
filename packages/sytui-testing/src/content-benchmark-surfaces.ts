import { Text, View, type UICommonProps, type UIElement } from "@sytui/jsx";
import type { TranscriptController, TranscriptEntry } from "@sytui/controllers";

export const MAX_MARKDOWN_SOURCE_LENGTH = 262_144;

export interface MarkdownControllerSnapshot {
  readonly metrics: Readonly<{ readonly parsedChunks: number }>;
  readonly revision: number;
  readonly source: string;
}

/** Retains only the bounded source evidence needed by content benchmarks. */
export class MarkdownController {
  #source = "";
  #revision = 0;
  #parsedChunks = 0;
  #snapshot: MarkdownControllerSnapshot | undefined;

  get snapshot(): MarkdownControllerSnapshot {
    if (this.#snapshot !== undefined) return this.#snapshot;
    this.#snapshot = Object.freeze({
      metrics: Object.freeze({ parsedChunks: this.#parsedChunks }),
      revision: this.#revision,
      source: this.#source,
    });
    return this.#snapshot;
  }

  append(chunk: string): MarkdownControllerSnapshot {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    const remaining = MAX_MARKDOWN_SOURCE_LENGTH - this.#source.length;
    const accepted = chunk.slice(0, Math.max(0, remaining));
    if (accepted.length === 0) return this.snapshot;
    this.#source += accepted;
    this.#revision += 1;
    this.#parsedChunks += 1;
    this.#snapshot = undefined;
    return this.snapshot;
  }

  setSource(source: string): MarkdownControllerSnapshot {
    if (typeof source !== "string") throw new TypeError("markdown source must be a string");
    const bounded = boundedText(source);
    if (bounded === this.#source) return this.snapshot;
    if (bounded.startsWith(this.#source)) return this.append(bounded.slice(this.#source.length));
    this.#source = bounded;
    this.#revision += 1;
    this.#parsedChunks += 1;
    this.#snapshot = undefined;
    return this.snapshot;
  }

  setChunks(chunks: readonly string[]): MarkdownControllerSnapshot {
    let source = "";
    for (const chunk of chunks) {
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      source += chunk;
      if (source.length >= MAX_MARKDOWN_SOURCE_LENGTH) break;
    }
    return this.setSource(source);
  }
}

export interface MarkdownProps extends UICommonProps {
  readonly source?: string;
  readonly chunks?: readonly string[];
  readonly controller?: MarkdownController;
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly streaming?: boolean;
}

/** Projects bounded source text into the JSX renderer without owning UI policy. */
export function Markdown(props: MarkdownProps): UIElement {
  const {
    children,
    source,
    chunks,
    controller,
    label = "markdown",
    emptyLabel = "no content",
    streaming = false,
    ...rest
  } = props;
  const snapshot =
    controller === undefined
      ? undefined
      : source === undefined
        ? chunks === undefined
          ? controller.snapshot
          : controller.setChunks(chunks)
        : controller.setSource(source);
  const text = boundedText(snapshot?.source ?? source ?? joinChunks(chunks));
  const content = text.length === 0 ? emptyLabel : text;
  return View({
    ...rest,
    children:
      children === undefined ? Text({ text: content }) : [Text({ text: content }), children],
    label,
    semantics: {
      ...rest.semantics,
      role: "document",
      name: rest.semantics?.name ?? label,
      value: rest.semantics?.value ?? boundedSemanticValue(text),
      live: rest.semantics?.live ?? (streaming ? "polite" : "off"),
    },
  });
}

export interface TranscriptProps extends UICommonProps {
  readonly entries?: readonly TranscriptEntry[];
  readonly controller?: TranscriptController;
  readonly label?: string;
  readonly maxMaterialized?: number;
}

/** Projects a bounded transcript window for deterministic renderer evidence. */
export function Transcript(props: TranscriptProps): UIElement {
  const {
    children,
    entries: suppliedEntries,
    controller,
    label = "transcript",
    maxMaterialized = 128,
    ...rest
  } = props;
  const entries = controller?.snapshot.entries ?? suppliedEntries ?? [];
  const limit = boundedMaterialized(maxMaterialized);
  const visible = entries.slice(Math.max(0, entries.length - limit));
  const entryChildren = visible.map((entry) =>
    View({
      id: entry.id,
      children: Text({ text: entry.content }),
      label: entry.role ?? "message",
      semantics: {
        role: "listitem",
        name: entry.label ?? entry.role ?? "message",
        value: entry.content,
      },
    }),
  );
  return View({
    ...rest,
    children: children === undefined ? entryChildren : [...entryChildren, children],
    label,
    semantics: {
      ...rest.semantics,
      role: "log",
      name: rest.semantics?.name ?? label,
      value: rest.semantics?.value ?? `${String(entries.length)} entries`,
      live: rest.semantics?.live ?? "polite",
    },
  });
}

function boundedText(value: string): string {
  if (value.length <= MAX_MARKDOWN_SOURCE_LENGTH) return value;
  const result = value.slice(0, MAX_MARKDOWN_SOURCE_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function joinChunks(chunks: readonly string[] | undefined): string {
  if (chunks === undefined) return "";
  let source = "";
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    source += chunk;
    if (source.length >= MAX_MARKDOWN_SOURCE_LENGTH) break;
  }
  return boundedText(source);
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return 128;
  return Math.max(1, Math.min(1_024, Math.floor(value)));
}

function boundedSemanticValue(value: string): string {
  const maximum = 16_384;
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
