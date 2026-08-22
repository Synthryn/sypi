import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type SytuiStarterErrorCode =
  | "starter-invalid-directory"
  | "starter-invalid-name"
  | "starter-path-traversal"
  | "starter-directory-not-empty"
  | "starter-write-failed";

/** A deterministic, actionable failure from the private starter generator. */
export class SytuiStarterError extends Error {
  readonly code: SytuiStarterErrorCode;
  readonly remedy: string;

  constructor(code: SytuiStarterErrorCode, message: string, remedy: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SytuiStarterError";
    this.code = code;
    this.remedy = remedy;
  }
}

export interface SytuiStarterOptions {
  /** Empty or not-yet-created destination directory for the generated app. */
  readonly directory: string;
  /** Lowercase package name; defaults to the destination basename. */
  readonly name?: string;
}

export interface SytuiStarterResult {
  readonly directory: string;
  readonly packageName: string;
  readonly files: readonly string[];
}

interface StarterFile {
  readonly path: string;
  readonly contents: string;
}

const PROJECT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,62}$/u;
const GENERATED_FILES = Object.freeze([
  "package.json",
  "tsconfig.json",
  "README.md",
  ".gitignore",
  "src/app.tsx",
  "src/main.tsx",
]);

/**
 * Generate a fresh TSX application without downloading packages or touching a
 * non-empty directory. The output is intentionally plain files so the
 * project can later be copied into an extracted SyTUI repository unchanged.
 */
export function generateSytuiStarter(options: SytuiStarterOptions): SytuiStarterResult {
  const directory = validateDirectory(options.directory);
  const packageName = validateProjectName(options.name ?? basename(directory));
  ensureEmptyDirectory(directory);
  const files = starterFiles(packageName);

  try {
    for (const file of files) writeStarterFile(directory, file);
  } catch (cause: unknown) {
    if (cause instanceof SytuiStarterError) throw cause;
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not write the starter in ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }

  return Object.freeze({
    directory,
    packageName,
    files: Object.freeze(files.map((file) => file.path)),
  });
}

/** Familiar short alias for callers embedding the private generator. */
export const createSytuiStarter = generateSytuiStarter;

function validateDirectory(value: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      "starter directory must be a non-empty path",
      "pass one empty directory path to `sytui starter`",
    );
  }
  rejectTraversal(value, "directory");
  const directory = resolve(value);
  if (dirname(directory) === directory) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      "starter refuses to generate directly in a filesystem root",
      "choose a new child directory for the application",
    );
  }
  return directory;
}

function validateProjectName(value: string): string {
  const traversal =
    typeof value === "string" &&
    (value.includes("..") || value.includes("/") || value.includes("\\"));
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !PROJECT_NAME_PATTERN.test(value) ||
    value.includes("..")
  ) {
    throw new SytuiStarterError(
      traversal ? "starter-path-traversal" : "starter-invalid-name",
      `invalid starter package name: ${value}`,
      "use lowercase letters, numbers, and hyphens, beginning with a letter",
    );
  }
  return value;
}

function rejectTraversal(value: string, subject: string): void {
  const segments = value.replaceAll("\\", "/").split("/");
  if (!segments.includes("..")) return;
  throw new SytuiStarterError(
    "starter-path-traversal",
    `starter ${subject} cannot contain a parent-directory segment`,
    "pass a resolved destination below the directory where the app should be created",
  );
}

function ensureEmptyDirectory(directory: string): void {
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
    return;
  }
  if (!statSync(directory).isDirectory()) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      `starter destination is not a directory: ${directory}`,
      "choose a new directory path",
    );
  }
  if (readdirSync(directory).length > 0) {
    throw new SytuiStarterError(
      "starter-directory-not-empty",
      `starter destination is not empty: ${directory}`,
      "choose an empty directory; the starter never overwrites existing files",
    );
  }
}

function writeStarterFile(directory: string, file: StarterFile): void {
  const output = resolve(directory, file.path);
  const relativeOutput = relative(directory, output);
  if (
    relativeOutput === "" ||
    relativeOutput.startsWith(`..${sep}`) ||
    isAbsolute(relativeOutput)
  ) {
    throw new SytuiStarterError(
      "starter-path-traversal",
      `starter output escapes its destination: ${file.path}`,
      "use the built-in starter file set without changing output paths",
    );
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, file.contents, { encoding: "utf8", flag: "wx" });
}

function starterFiles(packageName: string): readonly StarterFile[] {
  const files: readonly StarterFile[] = [
    { path: "package.json", contents: packageManifest(packageName) },
    { path: "tsconfig.json", contents: projectTypeScriptConfig() },
    { path: "README.md", contents: projectReadme(packageName) },
    { path: ".gitignore", contents: "dist/\nnode_modules/\n" },
    { path: "src/app.tsx", contents: starterAppSource() },
    { path: "src/main.tsx", contents: starterMainSource() },
  ];
  if (files.length !== GENERATED_FILES.length) {
    throw new Error("SyTUI starter file inventory drifted");
  }
  return Object.freeze(files);
}

function packageManifest(packageName: string): string {
  return `${JSON.stringify(
    {
      name: packageName,
      version: "0.0.0",
      private: true,
      type: "module",
      description: "SyTUI starter application",
      scripts: {
        build: "tsc -p tsconfig.json",
        start: "node dist/main.js",
        check: "npm run build",
      },
      dependencies: {
        "@sytui/jsx": "0.0.0",
        "@sytui/ui": "0.0.0",
        sytui: "0.0.0",
      },
      devDependencies: {
        "@types/node": "^22.0.0",
        typescript: "^5.9.0",
      },
      engines: { node: ">=22 <25" },
    },
    null,
    2,
  )}\n`;
}

function projectTypeScriptConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "@sytui/jsx",
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        forceConsistentCasingInFileNames: true,
        skipLibCheck: true,
        declaration: true,
        declarationMap: true,
        sourceMap: true,
        outDir: "dist",
        rootDir: "src",
        types: ["node"],
      },
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: ["dist", "node_modules"],
    },
    null,
    2,
  )}\n`;
}

function projectReadme(packageName: string): string {
  return `# ${packageName}

This is a private SyTUI starter application. It uses the documented
\`sytui\` facade and replaceable \`@sytui/ui\` components; it does not own a
terminal renderer or a second lifecycle.

## Run from a SyPi checkout

SyTUI is private incubation software and is not published to a registry. A
plain \`npm install\` is not a supported path: it would ask the registry for
private packages. Build and install the local package archives instead:

\`\`\`sh
SYPI_ROOT=/absolute/path/to/sypi
PACK_DIR="$(mktemp -d)"
for package in sytui-spec sytui-core sytui-controllers sytui-host-node sytui-jsx sytui-primitives sytui-ui sytui; do
  npm --prefix "$SYPI_ROOT/packages/$package" run build --silent
  npm --prefix "$SYPI_ROOT/packages/$package" pack \\
    --ignore-scripts --pack-destination "$PACK_DIR" --silent
done
npm install --offline --ignore-scripts --no-audit --no-fund \\
  --package-lock=false --no-save "$PACK_DIR"/sytui-*.tgz
npm run check
\`\`\`

The checkout's normal development dependencies must already be available
locally for the TypeScript compiler. The install command never contacts a
registry, runs package install hooks, or publishes an archive. Run the built
app with \`npm start\`, then remove \`$PACK_DIR\` when finished.

The generated \`src/app.tsx\` is deliberately small. Keep application state
and actions there, replace the catalogue components with your own library when
needed, and keep terminal ownership at the \`runApp\` boundary in
\`src/main.tsx\`. \`AppShell\` supplies a browser-familiar navbar, sidebar,
content panel, and status bar while adapting below narrow terminal widths.

Check the support matrix in the SyTUI checkout before relying on a terminal
route or publishing this app.
`;
}

function starterAppSource(): string {
  return `/** @jsxImportSource @sytui/jsx */

import { AppShell, List, Panel, Stack, StatusBar, Text } from "@sytui/ui";
import type { AppSource, RenderContext, UIElement } from "sytui";

export interface StarterState {
  readonly status: string;
}

const state: StarterState = Object.freeze({ status: "ready" });
const listeners = new Set<() => void>();

export const source: AppSource<StarterState> = Object.freeze({
  getSnapshot: (): StarterState => state,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  render: (snapshot: StarterState, context?: RenderContext): UIElement =>
    renderStarter(snapshot, context),
  dispose: (): void => {
    listeners.clear();
  },
});

function renderStarter(snapshot: StarterState, context?: RenderContext): UIElement {
  const columns = context?.viewport.columns ?? 80;
  return (
    <AppShell
      columns={columns}
      label="starter application"
      navbar={<Text text="sytui starter" tone="accent" />}
      sidebar={
        <List
          label="navigation"
          items={[
            { id: "overview", label: "overview", selected: true },
            { id: "settings", label: "settings" },
          ]}
          selectedId="overview"
        />
      }
      statusBar={
        <StatusBar
          items={[{ id: "status", label: "status", value: snapshot.status, tone: "success" }]}
        />
      }
    >
      <Panel label="main content">
        <Stack direction="column">
          <Text text="welcome to SyTUI" tone="accent" />
          <Text text="replace this shell with your application" tone="muted" />
        </Stack>
      </Panel>
    </AppShell>
  );
}
`;
}

function starterMainSource(): string {
  return `import { runApp } from "sytui";
import { source } from "./app.js";

await runApp({ source });
`;
}
