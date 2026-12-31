import { BUILTIN_PATTERNS, compilePatterns, type SecretPattern } from "./patterns.ts";
import { DEFAULT_SECRET_FILES, isSecretFile, maskSecretLines } from "./secret-files.ts";
import { DEFAULT_MASK, redactStructured, type Mask } from "./structured.ts";

/**
 * Where redacted text is shown or kept. `transcript` is what clients receive as activity and
 * history, `log` is runtime diagnostics, `display` is client panels (permission arguments...).
 *
 * The rule: redaction produces a copy for people and files. A tool always runs with the real
 * value, so nothing in a tool's input or its result is ever replaced in place. When text that went
 * through `SecretVault.conceal` (a model reply, a transcript line) has to drive a tool again, it
 * passes through `SecretVault.reveal` first; a bare `[redacted]` is never executed.
 */
export type RedactionSurface = "transcript" | "log" | "display";

export interface RedactionOptions {
  /** Surfaces to redact; omitted ones keep their current setting (all on at the start). */
  readonly surfaces?: Partial<Record<RedactionSurface, boolean>>;
  /** Text that replaces a secret. */
  readonly mask?: string;
  /** User-added regular expressions (`source` or `/source/flags`) beside the built-in registry. */
  readonly patterns?: readonly string[];
  /** Globs of files whose every value is masked (`.env*` by default); see `file` and `patch`. */
  readonly secretFiles?: readonly string[];
  /** Shortest held secret that is also masked where it later appears bare; see `HELD_SECRET_MIN_LENGTH`. */
  readonly heldMinLength?: number;
  /** Mask the values the runtime's credential stores hold wherever they appear bare; on by default. */
  readonly storedSecrets?: boolean;
}

/**
 * A place the runtime keeps secret values: read lazily, and announces when its values change.
 * `values` must only return what is already in memory; it must not ask an OS store.
 */
export interface SecretSource {
  values(): readonly string[];
  onChange(listener: () => void): void;
}

const PLACEHOLDER = /\[redacted:(\d+)\]/gu;
/** Shorter held secrets are not replaced on their own: a short string would match ordinary text. */
export const HELD_SECRET_MIN_LENGTH = 8;

/** A value that runs something: masking it in an approval would hide what runs. */
export const SUBSTITUTION = /\$[({]|`|[<>]\(/u;
/** A private key header and the key text after it, up to where ordinary words or commands begin. */
const KEY_TEXT =
  /^-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?:\s|\\[nr]|[\w-]+: [^\n\\]*(?=[\n\\])|[A-Za-z0-9+/=]{40,}|[A-Za-z0-9+/=]+(?=\s*-----END)|[A-Za-z0-9+/=]{16,}$)*/u;

export const maskedLength = (secret: string, mask = DEFAULT_MASK): string =>
  `${mask}(${secret.length}-chars)`;

/**
 * `approvalMask` for a shell script: a value ends at the first operator, and the rest is shown. A
 * quoted value too: its quotes may belong to a comment or to two strings with a command between.
 */
export function scriptMask(secret: string, mask = DEFAULT_MASK): string {
  const end = secret.search(/[|;&<>\n]/u);
  if (end < 0 || SUBSTITUTION.test(secret) || KEY_TEXT.test(secret))
    return approvalMask(secret, mask);
  return end === 0 ? secret : `${approvalMask(secret.slice(0, end), mask)}${secret.slice(end)}`;
}

/** What a person who approves something sees in place of `secret`: its length, never a program. */
export function approvalMask(secret: string, mask = DEFAULT_MASK): string {
  // Already masked: a second pass must keep the length the first one stated.
  if (secret.replace(/^["']|["']$/gu, "").replace(/\(\d+-chars\)$/u, "") === mask) return secret;
  // The part of a script `scriptMask` left in view stays in view.
  if (secret.startsWith(`${mask}(`) && /^\(\d+-chars\)[|;&<>\n]/u.test(secret.slice(mask.length)))
    return secret;
  const key = KEY_TEXT.exec(secret)?.[0];
  if (key === undefined) return SUBSTITUTION.test(secret) ? secret : maskedLength(secret, mask);
  const rest = secret.slice(key.length);
  return /^-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/u.test(rest)
    ? maskedLength(secret, mask)
    : `${maskedLength(key, mask)}${rest}`;
}

/**
 * `approvalMask` for a diff: only a private key may hide more than one of its lines. The key is read
 * without the lines' `+`, `-` and space.
 */
function patchMask(secret: string, mask: string): string {
  const lines = secret.split("\n");
  if (lines.length === 1) return approvalMask(secret, mask);
  const shown = approvalMask(
    lines.map((line, at) => (at === 0 ? line : line.slice(1))).join("\n"),
    mask,
  );
  if (!KEY_TEXT.test(secret))
    return [approvalMask(lines[0] ?? "", mask), ...lines.slice(1)].join("\n");
  // What follows the key stays in view, as the diff has it.
  const after = shown.split("\n").length - 1;
  return after === 0 ? shown : [shown.split("\n")[0], ...lines.slice(-after)].join("\n");
}

export class Redactor {
  #surfaces: Record<RedactionSurface, boolean> = { transcript: true, log: true, display: true };
  #mask = DEFAULT_MASK;
  #extra: readonly SecretPattern[] = [];
  #secretFiles: readonly string[] = DEFAULT_SECRET_FILES;
  #invalid: readonly string[] = [];
  readonly #held = new SecretVault((text, mask) => this.run(text, mask));
  #minLength = HELD_SECRET_MIN_LENGTH;
  #storedOn = true;
  readonly #sources: SecretSource[] = [];
  /** Values of every source, read again after any source changed; never logged or sent anywhere. */
  #stored: SecretVault | undefined;

  constructor(options: RedactionOptions = {}) {
    this.configure(options);
  }

  /** Applies new settings at once; used when the user changes them while the runtime runs. */
  configure(options: RedactionOptions): void {
    this.#surfaces = { ...this.#surfaces, ...options.surfaces };
    if (options.mask !== undefined && options.mask !== "") this.#mask = options.mask;
    if (options.secretFiles !== undefined) this.#secretFiles = options.secretFiles;
    if (options.heldMinLength !== undefined) {
      this.#held.setMinLength(options.heldMinLength);
      this.#minLength = options.heldMinLength;
      this.#stored = undefined;
    }
    if (options.storedSecrets !== undefined) this.#storedOn = options.storedSecrets;
    if (options.patterns !== undefined) {
      const { patterns, invalid } = compilePatterns(options.patterns);
      this.#extra = patterns;
      this.#invalid = invalid;
    }
  }

  /** Also masks the values `source` holds, now and after it changes (the source is read on the next use). */
  watchStored(source: SecretSource): void {
    this.#sources.push(source);
    this.#stored = undefined;
    source.onChange(() => {
      this.#stored = undefined;
    });
  }

  #maskStored(text: string, always = false): string {
    if ((!this.#storedOn && !always) || this.#sources.length === 0) return text;
    if (this.#stored === undefined) {
      const vault = new SecretVault((value, mask) => this.run(value, mask), this.#minLength);
      for (const source of this.#sources) {
        try {
          for (const value of source.values()) {
            if (value === "") continue;
            vault.hold(value);
            // The same value inside a JSON string: quote and backslash are escaped there.
            const escaped = JSON.stringify(value).slice(1, -1);
            if (escaped !== value) vault.hold(escaped);
          }
        } catch {
          // An unreadable source cannot seed; the others still do.
        }
      }
      this.#stored = vault;
    }
    return this.#stored.maskHeld(text, this.#mask);
  }

  /** User patterns that did not compile (invalid, too long, or matching the empty string). */
  get invalidPatterns(): readonly string[] {
    return this.#invalid;
  }

  /** The globs naming files whose every value is masked. */
  get secretFilePatterns(): readonly string[] {
    return this.#secretFiles;
  }

  /** Ids of every active pattern, built-in first. */
  get patternIds(): readonly string[] {
    return [...BUILTIN_PATTERNS, ...this.#extra].map((pattern) => pattern.id);
  }

  enabled(surface: RedactionSurface): boolean {
    return this.#surfaces[surface];
  }

  /**
   * `value` with every secret hidden, or `value` itself when `surface` is switched off. On the
   * transcript surface the secrets found are held for the life of this redactor, and the same
   * text appearing bare later is masked too.
   */
  text(surface: RedactionSurface, value: string): string {
    if (!this.#surfaces[surface]) return value;
    if (surface !== "transcript") return this.#maskStored(this.run(value, this.maskText));
    const masked = this.run(value, (secret) => {
      const hidden = this.maskText(secret);
      if (hidden !== secret) this.#held.hold(secret);
      return hidden;
    });
    return this.#maskStored(this.#held.maskHeld(masked, this.#mask));
  }

  /** Display masking for something a person approves: {@link approvalMask}. */
  approval(value: string): string {
    if (!this.#surfaces.display) return value;
    return this.#maskStored(this.run(value, (secret) => approvalMask(secret, this.#mask)));
  }

  /** The same for the unified diff of a file at `path` that a person approves; in a secret file every value is masked. */
  approvalPatch(path: string, value: string): string {
    if (!this.#surfaces.display) return value;
    const mask: Mask = (secret) => patchMask(secret, this.#mask);
    const secret = isSecretFile(path, this.#secretFiles);
    return this.#maskStored(this.run(secret ? maskSecretLines(value, mask, true) : value, mask));
  }

  /**
   * `value` masked whatever the surface switches say, for text that leaves the runtime in a file
   * (a session pack): secret files (by `path`) mask every value, stored secrets are masked too.
   */
  forExport(value: string, path?: string): string {
    const secret = path !== undefined && isSecretFile(path, this.#secretFiles);
    return this.#maskStored(
      this.#held.maskHeld(
        this.run(secret ? maskSecretLines(value, () => this.#mask, false) : value, this.maskText),
        this.#mask,
      ),
      true,
    );
  }

  /**
   * The text of the file at `path`: in a secret file every value is masked (keys stay), then the
   * secret patterns run over what is left. Any other file is only pattern-masked.
   */
  file(surface: RedactionSurface, path: string, value: string): string {
    return this.#fileText(surface, path, value, false);
  }

  /** The same for a unified diff of the file at `path`: markers and headers stay, context lines are masked too. */
  patch(surface: RedactionSurface, path: string, value: string): string {
    return this.#fileText(surface, path, value, true);
  }

  #fileText(surface: RedactionSurface, path: string, value: string, patch: boolean): string {
    if (!this.#surfaces[surface]) return value;
    const secret = isSecretFile(path, this.#secretFiles);
    return this.#maskStored(
      this.run(secret ? maskSecretLines(value, () => this.#mask, patch) : value, this.maskText),
    );
  }

  /** The same for every string inside a JSON-like value; keys, numbers and shape are kept. */
  data<T>(surface: RedactionSurface, value: T): T {
    return this.#surfaces[surface] ? (walk(value, (text) => this.text(surface, text)) as T) : value;
  }

  /** A per-conversation vault for text that must be shown masked yet stay executable. */
  vault(): SecretVault {
    return new SecretVault((text, mask) => this.run(text, mask));
  }

  private readonly maskText: Mask = (secret) => (secret.includes(this.#mask) ? secret : this.#mask);

  private run(value: string, mask: Mask): string {
    let text = redactStructured(value, { mask }).value;
    for (const { pattern } of [...BUILTIN_PATTERNS, ...this.#extra]) {
      text = text.replace(pattern, (...args: unknown[]) => {
        const match = args[0] as string;
        const last = args.at(-1);
        const groups =
          typeof last === "object" && last !== null ? (last as Record<string, string>) : {};
        const { pre, secret } = groups;
        return secret !== undefined && `${pre ?? ""}${secret}` === match
          ? `${pre ?? ""}${mask(secret)}`
          : mask(match);
      });
    }
    return text;
  }
}

function walk(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, change));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, walk(item, change)]),
    );
  return value;
}

/**
 * Remembers which secret each placeholder stands for, in memory only: it is never persisted,
 * logged or sent anywhere. The same secret always gets the same `[redacted:N]`. A secret the vault
 * holds is also replaced where it later appears bare, in text no pattern recognizes.
 */
export class SecretVault {
  readonly #secrets: string[] = [];
  readonly #ids = new Map<string, number>();
  readonly #run: (text: string, mask: Mask) => string;
  #minLength: number;
  #bare: RegExp | undefined;

  constructor(run: (text: string, mask: Mask) => string, minLength = HELD_SECRET_MIN_LENGTH) {
    this.#run = run;
    this.#minLength = minLength;
  }

  /** Changes the shortest secret matched bare from now on. */
  setMinLength(minLength: number): void {
    if (minLength === this.#minLength) return;
    this.#minLength = minLength;
    this.#bare = undefined;
  }

  /** `text` with each secret replaced by a placeholder `reveal` can undo. */
  conceal(text: string): string {
    const masked = this.#run(text, (secret) => {
      if (secret.replace(PLACEHOLDER, "") === "") return secret;
      return `[redacted:${this.hold(secret)}]`;
    });
    return this.#replaceHeld(masked, (id) => `[redacted:${id}]`);
  }

  /** Remembers `secret` and returns its placeholder number; the same secret keeps its number. */
  hold(secret: string): number {
    let id = this.#ids.get(secret);
    if (id === undefined) {
      id = this.#secrets.push(secret);
      this.#ids.set(secret, id);
      this.#bare = undefined;
    }
    return id;
  }

  /** `text` with every held secret that appears bare replaced by `mask`; nothing can be revealed from the result. */
  maskHeld(text: string, mask: string): string {
    return this.#replaceHeld(text, () => mask);
  }

  /** Longest first, so a secret that contains another is replaced whole; placeholders already in `text` stay untouched. */
  #replaceHeld(text: string, replacement: (id: number) => string): string {
    this.#bare ??= this.#secrets.some((secret) => secret.length >= this.#minLength)
      ? new RegExp(
          this.#secrets
            .filter((secret) => secret.length >= this.#minLength)
            .toSorted((a, b) => b.length - a.length)
            .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
            .join("|"),
          "gu",
        )
      : /(?!)/u;
    const bare = this.#bare;
    return text
      .split(/(\[redacted:\d+\])/u)
      .map((part, index) =>
        index % 2 === 1
          ? part
          : part.replace(bare, (secret) => replacement(this.#ids.get(secret) as number)),
      )
      .join("");
  }

  /** Restores every placeholder this vault issued; unknown ones stay as they are. */
  reveal(text: string): string {
    return text.replace(
      PLACEHOLDER,
      (placeholder, id: string) => this.#secrets[Number(id) - 1] ?? placeholder,
    );
  }
}
