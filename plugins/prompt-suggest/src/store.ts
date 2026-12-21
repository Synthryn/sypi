import { isRecord, toHostJson } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";
import { Words } from "./words.ts";

const KEY = "words-v1";

/** The word index in the package's saved state: one record per profile, written compare-and-exchange. */
export class WordStore {
  private loaded: { words: Words; revision: string | null } | undefined;
  constructor(private readonly host: Host) {}

  private async effect(occ: string, effect: Parameters<Host["effect"]>[1]): Promise<unknown> {
    const result = await this.host.effect(occ, effect);
    if (result.status !== "completed") throw new Error(`${effect.kind}: ${result.status}`);
    return result.value;
  }

  async load(occ: string, max: number): Promise<Words> {
    if (this.loaded) {
      this.loaded.words.limit(max);
      return this.loaded.words;
    }
    const state = await this.effect(occ, { kind: "state.read", key: KEY });
    const revision = isRecord(state) ? state["revision"] : undefined;
    if (revision !== null && typeof revision !== "string") throw new Error("Invalid word state");
    const words = Words.from(isRecord(state) ? state["value"] : undefined, max);
    this.loaded = { words, revision };
    return words;
  }

  /** Saves the index loaded by `load`; a failed write forgets it so the next call reads the saved one again. */
  async save(occ: string): Promise<void> {
    const loaded = this.loaded;
    if (!loaded) throw new Error("Words were not loaded before saving");
    try {
      const result = await this.effect(occ, {
        kind: "state.compare-exchange",
        key: KEY,
        expectedRevision: loaded.revision,
        value: toHostJson(loaded.words.toJSON()),
      });
      const revision = isRecord(result) ? result["revision"] : undefined;
      if (typeof revision !== "string") throw new Error("Word state was not confirmed");
      loaded.revision = revision;
    } catch (error) {
      this.loaded = undefined;
      throw error;
    }
  }
}
