import type { Node } from "./rewrite-panel.ts";
import { currentTscPlatform, tscExecutable, typescriptFolder } from "./tsc-binary.ts";
import { downloadTypescript, type Progress } from "./tsc-download.ts";
import { TSC_PINS, type TscPin } from "./tsc-pins.ts";

export const DOWNLOAD_TYPESCRIPT = "download-typescript";
/** The TypeScript line and button at the top of the `/diagnostics` panel; declared in its view. */
export const typescriptNodes = [
  { kind: "text" as const, nodeId: "typescript", text: "TypeScript" },
  { kind: "button" as const, nodeId: DOWNLOAD_TYPESCRIPT, label: "Download TypeScript" },
];

const text = (lines: string[]): Node => ({
  kind: "text",
  nodeId: "typescript",
  text: lines.filter((line) => line !== "").join("\n"),
});

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

/**
 * What the `/diagnostics` panel says about the TypeScript compiler: nothing once it is there (a
 * `notice` such as "TypeScript 7.1.2 ready." is still shown once), otherwise why the tools are off
 * and the Download TypeScript button (plain words, no jargon).
 */
export function typescriptChildren(
  notice = "",
  found: () => string | undefined = tscExecutable,
): Node[] {
  if (found()) return notice ? [text([notice])] : [];
  const platform = currentTscPlatform();
  const folder = typescriptFolder();
  const why = !platform
    ? "TypeScript cannot be downloaded for this computer, so the TypeScript and JavaScript tools are off."
    : !folder
      ? "SyPi gave this plugin no folder to save TypeScript in, so it cannot be downloaded."
      : "TypeScript is not downloaded. The TypeScript and JavaScript tools need it. Nothing is downloaded until you press the button.";
  const children: Node[] = [text([notice, why])];
  if (platform && folder)
    children.push({
      kind: "button",
      nodeId: DOWNLOAD_TYPESCRIPT,
      label: `Download TypeScript (${megabytes(TSC_PINS[platform].bytes)})`,
    });
  return children;
}

type Download = (
  pin: TscPin,
  folder: string,
  onProgress: (progress: Progress) => void,
  options: { signal: AbortSignal },
) => Promise<string>;

/** What pressing Download TypeScript does; progress, success and failure go to `say`. */
export class TypescriptDownload {
  /** One download at a time for the whole package: the folder is per user, not per session. */
  private downloading = false;
  constructor(private readonly download: Download = downloadTypescript) {}

  async press(say: (text: string) => Promise<unknown>, signal: AbortSignal): Promise<void> {
    const platform = currentTscPlatform();
    const folder = typescriptFolder();
    if (!platform || !folder) return void (await say("TypeScript cannot be downloaded here."));
    const pin = TSC_PINS[platform];
    if (tscExecutable()) return void (await say(`TypeScript ${pin.version} ready.`));
    if (this.downloading) return void (await say("TypeScript is already downloading."));
    this.downloading = true;
    let shown = -1;
    try {
      await say("Downloading TypeScript… 0%");
      await this.download(
        pin,
        folder,
        ({ done, total }) => {
          // Every tenth of the file: each step is a panel update.
          const step = Math.floor((done / total) * 10);
          if (step === shown) return;
          shown = step;
          void say(`Downloading TypeScript… ${step * 10}%`).catch(() => undefined);
        },
        { signal },
      );
      await say(`TypeScript ${pin.version} ready.`);
    } catch (cause) {
      await say(
        signal.aborted
          ? "The download was stopped; nothing was kept."
          : `The download failed: ${cause instanceof Error ? cause.message : String(cause)} Press the button to try again.`,
      );
    } finally {
      this.downloading = false;
    }
  }
}
