import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPackageDir } from "../config.ts";

interface EmbeddedBlob {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function embeddedNotice(): EmbeddedBlob | undefined {
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const files = (candidate as { embeddedFiles?: unknown }).embeddedFiles;
  if (!Array.isArray(files)) return undefined;
  return (files as readonly EmbeddedBlob[]).find((file) =>
    file.name.startsWith("third-party-notices-"),
  );
}

/** Return the attribution text carried by every distribution. */
export async function readThirdPartyNotices(): Promise<string> {
  const embedded = embeddedNotice();
  if (embedded !== undefined) return Buffer.from(await embedded.arrayBuffer()).toString("utf8");
  return readFileSync(join(getPackageDir(), "THIRD-PARTY-NOTICES"), "utf8");
}
