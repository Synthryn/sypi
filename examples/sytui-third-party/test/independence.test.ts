import { describe, expect, it } from "vitest";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };
import { validateAdapterManifest } from "@sytui/testing";

import {
  createThirdPartyTerminalApp,
  createHeadlessLibrary,
  THIRD_PARTY_ADAPTER_ID,
  THIRD_PARTY_ARTIFACT_DIGEST,
  THIRD_PARTY_PACKAGE_ID,
} from "../src/index.ts";

type Listener = (...arguments_: unknown[]) => void;

interface ReadEvent {
  readonly type: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isReadEvent(value: unknown): value is ReadEvent {
  return isRecord(value) && typeof value.type === "string";
}

function readEventTypes(value: unknown): readonly string[] {
  if (!isRecord(value) || !isUnknownArray(value.events)) return [];
  return value.events.filter(isReadEvent).map((event) => event.type);
}

class PosixPtyInput {
  readonly isTTY = true;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();

  on(event: string, listener: Listener): this {
    const listeners = this.#listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }

  emitData(data: Uint8Array): void {
    for (const listener of this.#listeners.get("data") ?? []) listener(data);
  }

  hasListener(event: string): boolean {
    return (this.#listeners.get(event)?.size ?? 0) > 0;
  }

  listenerCount(event: string): number {
    return this.#listeners.get(event)?.size ?? 0;
  }
}

class PosixPtyOutput {
  readonly isTTY = true;
  columns = 80;
  rows = 24;
  readonly bytes: number[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();

  on(event: string, listener: Listener): this {
    const listeners = this.#listeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
    return this;
  }

  removeListener(event: string, listener: Listener): this {
    this.#listeners.get(event)?.delete(listener);
    return this;
  }

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }

  emitResize(): void {
    for (const listener of this.#listeners.get("resize") ?? []) listener();
  }

  listenerCount(event: string): number {
    return this.#listeners.get(event)?.size ?? 0;
  }
}

const encoder = new TextEncoder();

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
  throw new Error("condition did not settle");
}

function requireRegion<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("button hit region was not published");
  return value;
}

function requireViewport(
  value: Readonly<{ readonly columns: number; readonly rows: number }> | null,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  if (value === null) throw new Error("viewport was not published after resize");
  return value;
}

describe("third-party headless example", () => {
  it("keeps keyboard and pointer actions on one command path", () => {
    const library = createHeadlessLibrary();
    const state = library.createState("ready");
    const keyboard = library.apply(state, { route: "keyboard", commandId: "third-party.activate" });
    const pointer = library.apply(state, { route: "pointer", commandId: "third-party.activate" });
    expect(keyboard).toEqual(pointer);
    expect(keyboard).toMatchObject({ ok: true, state: { selected: true, value: "ready" } });
  });

  it("runs the public conformance adapter without SyPi or private imports", () => {
    const library = createHeadlessLibrary();
    expect(library.manifest.packageId).toBe(THIRD_PARTY_PACKAGE_ID);
    expect(library.manifest.adapterId).toBe(THIRD_PARTY_ADAPTER_ID);
    expect(library.manifest.publicImports).toEqual(["@sytui/testing", "@sytui/ui", "sytui"]);
    expect(library.conformanceAdapter().manifest).toBe(library.manifest);
    expect(library.fixtures).toHaveLength(1);
  });

  it("keeps the packed manifest closed and the package free of SyPi metadata", () => {
    expect(
      validateAdapterManifest(manifestFile, {
        expectedArtifactDigest: THIRD_PARTY_ARTIFACT_DIGEST,
      }),
    ).toMatchObject({ ok: true });
    expect(JSON.stringify(packageFile).toLowerCase()).not.toContain("sypi");
    expect(JSON.stringify(manifestFile).toLowerCase()).not.toContain("sypi");
  });

  it("drives keyboard, mouse, resize, and cleanup through injected POSIX-like streams", async () => {
    const input = new PosixPtyInput();
    const output = new PosixPtyOutput();
    const readTypes: string[] = [];
    const terminal = createThirdPartyTerminalApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        onRead: (receipt: unknown): void => {
          readTypes.push(...readEventTypes(receipt));
        },
        output,
      },
    });

    const running = terminal.app.run();
    await waitFor(() => input.hasListener("data"));
    expect(output.bytes.length).toBeGreaterThan(0);

    input.emitData(Uint8Array.of(9));
    await waitFor(() => terminal.app.interaction.snapshot.focusedNodeId === 3n);
    input.emitData(encoder.encode("\r"));
    await waitFor(() => terminal.snapshot().lastInputRoute === "keyboard");
    expect(terminal.snapshot().activated).toBe(true);
    expect(readTypes).toContain("key");

    const buttonRegion = terminal.app.interaction.artifacts?.hitRegions.find(
      (region) => region.targetId === 3n,
    );
    const { column, row } = requireRegion(buttonRegion).rect;
    input.emitData(
      encoder.encode(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`),
    );
    await waitFor(() => terminal.snapshot().lastInputRoute === "pointer");
    expect(readTypes.filter((type) => type === "mouse")).toHaveLength(2);

    output.columns = 40;
    output.rows = 10;
    output.emitResize();
    await waitFor(() => terminal.app.interaction.snapshot.viewport?.columns === 40);
    const viewport = requireViewport(terminal.app.interaction.snapshot.viewport);
    expect(viewport.rows).toBe(10);
    expect(readTypes).toContain("resize");

    input.emitData(Uint8Array.of(3));
    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });
});
