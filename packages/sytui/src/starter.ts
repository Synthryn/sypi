import * as fs from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
  "test/app.test.mjs",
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
  let stagingDirectory: string;
  try {
    stagingDirectory = createStagingDirectory(directory);
  } catch (cause: unknown) {
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not prepare the starter in ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }

  try {
    for (const file of files) writeStarterFile(stagingDirectory, file);
    commitStagedFiles(directory, stagingDirectory);
  } catch (cause: unknown) {
    cleanupStagingDirectory(stagingDirectory);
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
      "pass one empty directory path to `sypi-sytui starter`",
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
  try {
    if (!fs.existsSync(directory)) {
      fs.mkdirSync(dirname(directory), { recursive: true });
      return;
    }
    if (!fs.statSync(directory).isDirectory()) {
      throw new SytuiStarterError(
        "starter-invalid-directory",
        `starter destination is not a directory: ${directory}`,
        "choose a new directory path",
      );
    }
    if (fs.readdirSync(directory).length > 0) {
      throw new SytuiStarterError(
        "starter-directory-not-empty",
        `starter destination is not empty: ${directory}`,
        "choose an empty directory; the starter never overwrites existing files",
      );
    }
  } catch (cause: unknown) {
    if (cause instanceof SytuiStarterError) throw cause;
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not inspect the starter destination: ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }
}

function createStagingDirectory(directory: string): string {
  return fs.mkdtempSync(join(dirname(directory), `.${basename(directory)}.sytui-starter-`));
}

function commitStagedFiles(directory: string, stagingDirectory: string): void {
  try {
    // Replacing the empty destination in one operation prevents a writer that
    // races the preflight check from being overwritten by individual renames.
    fs.renameSync(stagingDirectory, directory);
  } catch (cause: unknown) {
    const state = inspectDestination(directory);
    if (state === "non-empty-directory" || state === "non-directory" || state === "unreadable") {
      throw destinationConflictError(directory, state, cause);
    }
    if (!isEmptyDirectoryReplacementFailure(cause) || state === "missing") throw cause;
    removeEmptyDestination(directory);
    try {
      fs.renameSync(stagingDirectory, directory);
    } catch (publishCause: unknown) {
      const publishState = inspectDestination(directory);
      if (publishState !== "missing") {
        throw destinationConflictError(directory, publishState, publishCause);
      }
      const restoreCause = restoreEmptyDestination(directory);
      if (restoreCause !== undefined) {
        throw new Error("starter destination restore failed", {
          cause: publishCause,
        });
      }
      throw publishCause;
    }
  }
}

type DestinationState =
  | "missing"
  | "empty-directory"
  | "non-empty-directory"
  | "non-directory"
  | "unreadable";

function inspectDestination(directory: string): DestinationState {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(directory);
  } catch (cause: unknown) {
    return nodeErrorCode(cause) === "ENOENT" ? "missing" : "unreadable";
  }
  if (!stats.isDirectory()) return "non-directory";
  try {
    return fs.readdirSync(directory).length === 0 ? "empty-directory" : "non-empty-directory";
  } catch (cause: unknown) {
    return nodeErrorCode(cause) === "ENOENT" ? "missing" : "unreadable";
  }
}

function destinationConflictError(
  directory: string,
  state: Exclude<DestinationState, "missing">,
  cause: unknown,
): SytuiStarterError {
  if (state === "non-directory") {
    return new SytuiStarterError(
      "starter-invalid-directory",
      `starter destination is not a directory: ${directory}`,
      "choose a new directory path",
      cause,
    );
  }
  return new SytuiStarterError(
    "starter-directory-not-empty",
    `starter destination is not an empty directory: ${directory}`,
    "choose an empty directory; the starter never overwrites existing files",
    cause,
  );
}

function isEmptyDirectoryReplacementFailure(cause: unknown): boolean {
  const code = nodeErrorCode(cause);
  return code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM";
}

function nodeErrorCode(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return undefined;
  const code: unknown = cause.code;
  return typeof code === "string" ? code : undefined;
}

function removeEmptyDestination(directory: string): void {
  const state = inspectDestination(directory);
  if (state !== "empty-directory") {
    if (state === "missing") throw new Error("starter destination disappeared before publication");
    throw destinationConflictError(directory, state, new Error(`destination is ${state}`));
  }
  try {
    fs.rmdirSync(directory);
  } catch (removeCause: unknown) {
    const after = inspectDestination(directory);
    if (after !== "missing" && after !== "empty-directory") {
      throw destinationConflictError(directory, after, removeCause);
    }
    throw new Error("starter destination removal failed", {
      cause: removeCause,
    });
  }
}

function restoreEmptyDestination(directory: string): unknown {
  if (inspectDestination(directory) !== "missing") return undefined;
  try {
    fs.mkdirSync(directory);
    return undefined;
  } catch (cause: unknown) {
    return cause;
  }
}

function cleanupStagingDirectory(stagingDirectory: string): void {
  if (!fs.existsSync(stagingDirectory)) return;
  try {
    fs.rmSync(stagingDirectory, { force: true, recursive: true });
  } catch (cleanupCause: unknown) {
    throw new Error("starter staging cleanup failed", {
      cause: cleanupCause,
    });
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
  fs.mkdirSync(dirname(output), { recursive: true });
  fs.writeFileSync(output, file.contents, { encoding: "utf8", flag: "wx" });
}

function starterFiles(packageName: string): readonly StarterFile[] {
  const files: readonly StarterFile[] = [
    { path: "package.json", contents: packageManifest(packageName) },
    { path: "tsconfig.json", contents: projectTypeScriptConfig() },
    { path: "README.md", contents: projectReadme(packageName) },
    { path: ".gitignore", contents: "dist/\nnode_modules/\n" },
    { path: "src/app.tsx", contents: starterAppSource() },
    { path: "src/main.tsx", contents: starterMainSource() },
    { path: "test/app.test.mjs", contents: starterTestSource() },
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
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test test/app.test.mjs",
        check: "npm test",
      },
      dependencies: {
        sytui: "0.0.0",
      },
      devDependencies: {
        "@sytui/testing": "0.0.0",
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
        jsxImportSource: "sytui",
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
\`sytui\` facade and replaceable \`sytui/ui\` components; it does not own a
terminal renderer or a second lifecycle.

## Run from a SyPi checkout

SyTUI is private incubation software and is not published to a registry. A
plain \`npm install\` is not a supported path: it would ask the registry for
private packages. Build and install the local package archives instead:

\`\`\`sh
set -eu
SYPI_ROOT=/absolute/path/to/sypi
APP_ROOT=/absolute/path/to/generated-app
PACK_DIR="$(mktemp -d)"
for package in sytui-spec sytui-core sytui-controllers sytui-extension-sdk sytui-extension-host sytui-host-node sytui-jsx sytui-ui sytui-testing sytui; do
  npm --prefix "$SYPI_ROOT/packages/$package" run build --silent
  (cd "$SYPI_ROOT/packages/$package" && npm pack \\
    --ignore-scripts --pack-destination "$PACK_DIR" --silent
  )
done
npm --prefix "$APP_ROOT" install --offline --ignore-scripts --no-audit --no-fund \\
  --package-lock=false --no-save "$PACK_DIR"/sytui-*.tgz
npm --prefix "$APP_ROOT" run check
\`\`\`

The checkout's normal development dependencies must already be available
locally for the TypeScript compiler. The install command never contacts a
registry, runs package install hooks, or publishes an archive. Run the app with
\`npm --prefix "$APP_ROOT" start\` (it rebuilds before starting), then remove
\`$PACK_DIR\` when finished.

The generated \`src/app.tsx\` is deliberately small but interactive. It has a
controlled task input, one typed add-task action, keyboard-navigable tabs, and
a viewport-aware shell. Keep application state and actions there, replace the
catalogue components with your own library when needed, and keep terminal
ownership at the \`runApp\` boundary in \`src/main.tsx\`. The input is attached
with the public \`createInputRef\` API, so \`runApp\` discovers its controller
without a numeric scene ID, manual subscription, or an \`inputBinding\` option.
Run \`npm test\` to exercise the same source through the deterministic
\`@sytui/testing\` renderer at normal and narrow viewports, including the
empty-task error path. The generated test finds the input by its accessible
role, then uses the public user-event API to focus it, fill it, and click the
action; it does not reproduce the facade's attachment registry or require
scene coordinates.

The sample also demonstrates Tailwind-like \`className\` utilities. It uses
the public \`cx\` helper through a small typed \`classes\` wrapper so composed
utility values remain valid with strict optional-property checking. For
example, \`col gap-1 p-1 bg-surface border-border\` gives a component a
terminal layout and theme paint without a CSS runtime. Utilities are bounded
SyTUI tokens; use \`style.utilities\` when a typed style object is easier to
compose.

The task action briefly renders a loading state before completing and renders
an accessible failure state when the task name is empty. Keep those states
when replacing the sample action with asynchronous application work.

Check the support matrix in the SyTUI checkout before relying on a terminal
route or publishing this app.

The installed facade executable is namespaced to avoid colliding with other
tools. Use \`sypi-sytui\`, not \`sytui\`, when generating another app from an
installed local package:

\`\`\`sh
npm --prefix "$APP_ROOT" exec -- sypi-sytui starter "$APP_ROOT/another-app"
\`\`\`
`;
}

function starterAppSource(): string {
  const facadePackage = "sytui";
  const uiPackage = `${facadePackage}/ui`;
  return `${starterAppPrelude(facadePackage, uiPackage)}
${starterAppLogic()}
${starterRenderSource()}
`;
}

function starterAppPrelude(facadePackage: string, uiPackage: string): string {
  return `/** @jsxImportSource sytui */

import {
  createAppSource,
  createInputRef,
  cx,
  type SytuiActionHandlers,
  type SytuiClassNameValue,
  type SytuiComposedClassName,
  type UIActionContext,
} from "${facadePackage}";
import {
  AppShell,
  Button,
  dispatchControllerAction,
  FailureState,
  Input,
  LoadingState,
  Panel,
  Stack,
  StatusBar,
  Tabs,
  TabsController,
  Text,
  TextInputController,
} from "${uiPackage}";
import type { RenderContext, SytuiAppSource, UIElement } from "${facadePackage}";

function classes(...values: readonly SytuiClassNameValue[]): SytuiComposedClassName {
  const composed = cx(...values);
  if (composed === undefined) throw new Error("starter class composition unexpectedly empty");
  return composed;
}
`;
}

function starterAppLogic(): string {
  return `export const HOME_TAB_ID = "home" as const;
export const NOTES_TAB_ID = "notes" as const;
const NAVIGATE_COMMAND = "starter.navigate" as const;
const ADD_TASK_COMMAND = "starter.add-task" as const;

export type StarterTabId = typeof HOME_TAB_ID | typeof NOTES_TAB_ID;

export interface StarterState {
  readonly activeTab: StarterTabId;
  readonly statusKind: "failure" | "loading" | "ready" | "success";
  readonly status: string;
  readonly tasks: readonly string[];
}

export const inputController = new TextInputController({ maxLength: 120 });
export const inputRef = createInputRef(inputController);
export const tabsController = new TabsController({
  items: [
    { id: HOME_TAB_ID, label: "home" },
    { id: NOTES_TAB_ID, label: "notes" },
  ],
  loop: true,
});

const initialState: StarterState = Object.freeze({
  activeTab: HOME_TAB_ID,
  statusKind: "ready",
  tasks: [],
  status: "ready",
});

export const source: SytuiAppSource<StarterState> = createAppSource({
  initialState,
  render: (snapshot: StarterState, context?: RenderContext): UIElement =>
    renderStarter(snapshot, context),
});

export const actions: SytuiActionHandlers = {
  [NAVIGATE_COMMAND]: (context: UIActionContext): void => {
    if (context.commandId !== NAVIGATE_COMMAND) return;
    const result = dispatchControllerAction(tabsController, context);
    if (!result.ok) throw new Error(\`starter navigation failed: \${result.error.code}\`);
    const active = tabsController.snapshot.items[tabsController.snapshot.activeIndex];
    if (active === undefined) throw new Error("starter navigation selected no tab");
    source.updateState((current) => ({
      ...current,
      activeTab: active.id as StarterTabId,
      statusKind: "success",
      status: \`viewing \${active.label}\`,
    }));
  },
  [ADD_TASK_COMMAND]: (context: UIActionContext): void => {
    if (context.commandId !== ADD_TASK_COMMAND) return;
    const task = inputController.snapshot.value.trim();
    if (task === "") {
      source.updateState((current) => ({
        ...current,
        status: "starter task name is required",
        statusKind: "failure",
      }));
      throw new Error("starter task name is required");
    }
    source.updateState((current) => ({
      ...current,
      status: "adding task...",
      statusKind: "loading",
    }));
    queueMicrotask(() => {
      if (disposed) return;
      const cleared = inputController.setValue("");
      if (!cleared.ok) {
        source.updateState((current) => ({
          ...current,
          status: \`starter input reset failed: \${cleared.error.code}\`,
          statusKind: "failure",
        }));
        return;
      }
      source.updateState((current) => ({
        ...current,
        status: \`added \${task}\`,
        statusKind: "success",
        tasks: Object.freeze([...current.tasks, task].slice(-20)),
      }));
    });
  },
};

let disposed = false;

export function disposeStarter(): void {
  if (disposed) return;
  disposed = true;
  inputController.dispose();
  tabsController.dispose();
}
`;
}

function starterRenderSource(): string {
  return `function renderStarter(snapshot: StarterState, context?: RenderContext): UIElement {
  const columns = context?.viewport.columns ?? 80;
  const narrow = columns < 48;
  const inputValue = inputController.snapshot.value;
  const activePanel =
    snapshot.activeTab === NOTES_TAB_ID
      ? "Use the tabs above to switch between starter views."
      : "This screen is yours to customize.";
  return (
    <AppShell
      className={classes("col", "gap-1", "bg-surface")}
      columns={columns}
      label="starter application"
      navbar={
        <Text
          className="fg-accent bold"
          text={narrow ? "sytui" : "sytui starter"}
          tone="accent"
        />
      }
      statusBar={
        <StatusBar
          className={classes("row", "gap-1")}
          items={[
            {
              id: "status",
              label: "status",
              value: snapshot.status,
              tone:
                snapshot.statusKind === "failure"
                  ? "danger"
                  : snapshot.statusKind === "loading"
                    ? "accent"
                    : "success",
            },
            { id: "hint", label: "input", value: "type below", tone: "muted" },
          ]}
        />
      }
    >
      <Stack className={classes("col", "gap-1")} direction="column" gap={1}>
        <Tabs
          className={classes("col", "gap-1")}
          label="starter views"
          activeId={snapshot.activeTab}
          items={[
            {
              id: HOME_TAB_ID,
              label: "home",
              commandId: NAVIGATE_COMMAND,
              panel: <Text text={activePanel} />,
            },
            {
              id: NOTES_TAB_ID,
              label: "notes",
              commandId: NAVIGATE_COMMAND,
              panel: <Text text={activePanel} />,
            },
          ]}
          controller={tabsController}
        />
${starterTaskPanelSource()}
        <Text
          text={
            narrow
              ? "arrows switch views · enter focuses input"
              : "left/right switch views · enter focuses input"
          }
          tone="muted"
        />
      </Stack>
    </AppShell>
  );
}
`;
}

function starterTaskPanelSource(): string {
  return `        <Panel
          className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}
          label="message"
        >
          <Stack className={classes("col", "gap-1")} direction="column" gap={1}>
            <Text
              className="fg-accent bold"
              text={narrow ? "task" : "type a task"}
              tone="accent"
            />
            {inputRef.attach(
              <Input
                className="focus-within:border-accent"
                controller={inputController}
                disabled={snapshot.statusKind === "loading"}
                label="task name"
                placeholder="task name"
              />,
            )}
            <Button
              className={classes("border-border", "focus:border-accent")}
              commandId={ADD_TASK_COMMAND}
              disabled={snapshot.statusKind === "loading"}
              label="add task"
            >
              add task
            </Button>
            {snapshot.statusKind === "loading" ? (
              <LoadingState label="task status" message={snapshot.status} />
            ) : snapshot.statusKind === "failure" ? (
              <FailureState label="task status" message={snapshot.status} />
            ) : null}
            <Text
              className="fg-text"
              text={
                snapshot.tasks.length === 0
                  ? inputValue === ""
                    ? "no tasks yet"
                    : \`draft: \${inputValue}\`
                  : \`tasks: \${snapshot.tasks.join(", ")}\`
              }
              tone="muted"
            />
          </Stack>
        </Panel>
`;
}

function starterMainSource(): string {
  return `import { runApp } from "sytui";
import { actions, disposeStarter, source } from "./app.js";

try {
  await runApp({
    actions,
    source,
  });
} finally {
  disposeStarter();
}
`;
}

function starterTestSource(): string {
  const testingPackage = "@sytui/testing";
  return `import assert from "node:assert/strict";
import test from "node:test";
const { renderComponent } = await import("${testingPackage}");
import {
  actions,
  disposeStarter,
  source,
} from "../dist/app.js";

test("starter supports tasks, controlled input, responsive layout, and errors", async () => {
  const viewport = { columns: 56, rows: 14 };
  const renderer = renderComponent(source, {
    actions,
    viewport,
  });
  try {
    assert.match(renderer.screen.text, /sytui starter/u);
    assert.equal((await renderer.user.keyboard("ArrowRight")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /viewing notes/u);

    const input = renderer.screen.getByRole("textbox", { name: "task name" });
    assert.equal((await renderer.user.clickTarget(input)).ok, true);
    assert.equal((await renderer.user.fill("Ada")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /draft: Ada/u);

    const addTaskRegion = renderer.screen.getByRole("button", { name: "add task" });
    assert.equal((await renderer.user.clickTarget(addTaskRegion)).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /added Ada/u);
    assert.match(renderer.screen.text, /tasks: Ada/u);

    assert.equal((await renderer.user.resize({ columns: 24, rows: 8 })).ok, true);
    assert.equal(renderer.frame.columns, 24);
    assert.equal(renderer.frame.rows, 8);

    assert.equal((await renderer.user.fill("")).ok, true);
    await renderer.user.idle();
    const emptyTaskRegion = renderer.screen.getByRole("button", { name: "add task" });
    const failed = await renderer.user.clickTarget(emptyTaskRegion);
    assert.equal(failed.ok, false);
    if (failed.ok) throw new Error("expected empty task submission to fail");
    assert.equal(failed.error.code, "component-test-interaction-failed");
    await renderer.user.idle();
    assert.match(renderer.screen.text, /starter task name is required/u);
    assert.equal((await renderer.user.keyboard("ArrowLeft")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /viewing home/u);
    assert.doesNotMatch(renderer.screen.text, /starter task name is required/u);
  } finally {
    renderer.dispose();
    disposeStarter();
    disposeStarter();
  }
});
`;
}
