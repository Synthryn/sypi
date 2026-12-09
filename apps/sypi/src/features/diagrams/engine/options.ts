/** What the renderers read from the settings (`config/domains/diagrams.ts`). */
export interface Options {
  /** Pixels per drawing unit of the built-in renderer (output sharpness). */
  readonly scale: number;
  /** A picture is shrunk to fit this width and height in pixels. */
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** Longest diagram source drawn, in characters. */
  readonly maxSourceChars: number;
  /** Which renderer draws Mermaid: the built-in one for what it knows, mermaid-cli, or only one of them. */
  readonly mermaidEngine: "auto" | "builtin" | "mmdc";
  /** Program names (looked up on PATH) or absolute paths of the optional external renderers. */
  readonly mmdcPath: string;
  readonly dotPath: string;
  readonly plantumlPath: string;
  /** `rsvg-convert` (librsvg) draws ```svg blocks. */
  readonly svgPath: string;
  /** Puppeteer configuration file passed to mermaid-cli (`-p`); empty for none. */
  readonly mmdcBrowserConfig: string;
  /** macOS: run mermaid-cli under sandbox-exec with no network and no access to the user's files. */
  readonly mmdcSandbox: boolean;
  /** Seconds an external renderer may take. */
  readonly timeoutSeconds: number;
  /** Megabytes of cached pictures kept; the least recently used go first. */
  readonly cacheMegabytes: number;
}
