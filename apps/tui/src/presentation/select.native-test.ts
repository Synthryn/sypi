import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import {
  enterNativeWorkspace,
  waitForNativeWorkspace,
} from "../../../../tests/helpers/native-workspace.ts";
import { borrowRoot } from "../../../../tests/helpers/react-view.ts";
import { parsePrivateNativeArguments, runPrivateNativeApplication } from "../main.tsx";
import type { PresentationMode } from "./select.ts";
import { sypiTheme } from "./theme.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

function buttonVisual(renderer: ReturnType<typeof testRender>, name: string) {
  const match = renderer.screen.getByRole("button", { name });
  const bounds = match.node?.bounds;
  assert.ok(bounds);
  const styleIds = new Set(
    renderer.frame.spans
      .filter(
        (span) =>
          span.row >= bounds.row &&
          span.row < bounds.row + bounds.height &&
          span.startColumn < bounds.column + bounds.width &&
          span.startColumn + span.width > bounds.column,
      )
      .map(({ styleId }) => styleId),
  );
  const styles = [...styleIds]
    .map((id) => {
      const style = renderer.frame.styles.find((candidate) => candidate.id === id);
      assert.ok(style);
      return JSON.stringify({
        foreground: style.foreground,
        background: style.background,
        attributes: style.attributes,
      });
    })
    .toSorted();
  assert.notEqual(styles.length, 0);
  return { bounds, styles };
}

void test(
  "presentation selection starts one shared native client",
  { timeout: 60_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-presentation-selection-"));
    const invalidStateDirectory = join(temporary, "invalid-state");
    const invalidWorkspaceDirectory = join(temporary, "invalid-workspace");
    mkdirSync(invalidStateDirectory, { mode: 0o700 });
    mkdirSync(invalidWorkspaceDirectory, { mode: 0o700 });
    const invalidProvider = createPrivateProviderFixture();
    const invalidPresentation: string = "compact";
    let invalidUiStarts = 0;
    const invalidArguments = [
      "--state-directory",
      invalidStateDirectory,
      "--workspace",
      invalidWorkspaceDirectory,
    ];

    try {
      assert.equal(parsePrivateNativeArguments(invalidArguments).presentation, "full");
      assert.equal(
        parsePrivateNativeArguments([...invalidArguments, "--ui", "full"]).presentation,
        "full",
      );
      assert.equal(
        parsePrivateNativeArguments([...invalidArguments, "--ui", "minimal"]).presentation,
        "minimal",
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui"]),
        /requires exactly one value/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "compact"]),
        /full or minimal/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "full", "--ui", "full"]),
        /only once/u,
      );
      assert.throws(
        () => parsePrivateNativeArguments([...invalidArguments, "--ui", "full", "--ui", "minimal"]),
        /only once/u,
      );
      await assert.rejects(
        runPrivateNativeApplication({
          stateDirectory: invalidStateDirectory,
          workspaceDirectory: invalidWorkspaceDirectory,
          provider: invalidProvider,
          presentation: invalidPresentation as PresentationMode,
          runUi: async () => {
            invalidUiStarts++;
          },
        }),
        /unsupported SyPi presentation/u,
      );
      assert.equal(invalidUiStarts, 0);
      assert.deepEqual(readdirSync(invalidStateDirectory), []);
      assert.equal(invalidProvider.requests(), 0);

      async function renderMode(
        name: "full" | "minimal",
        presentationArguments: readonly string[],
      ): Promise<{
        readonly composerBounds: { column: number; row: number; width: number; height: number };
        readonly stop: ReturnType<typeof buttonVisual>;
      }> {
        const stateDirectory = join(temporary, `${name}-state`);
        const workspaceDirectory = join(temporary, `${name}-workspace`);
        mkdirSync(stateDirectory, { mode: 0o700 });
        mkdirSync(workspaceDirectory, { mode: 0o700 });
        const parsed = parsePrivateNativeArguments([
          "--state-directory",
          stateDirectory,
          "--workspace",
          workspaceDirectory,
          ...presentationArguments,
        ]);
        assert.equal(parsed.fixtureProvider, false);
        if ("socketPath" in parsed.runtime) throw new Error("expected owned runtime arguments");
        const provider = createPrivateProviderFixture();
        let uiStarts = 0;
        let result:
          | {
              readonly composerBounds: {
                column: number;
                row: number;
                width: number;
                height: number;
              };
              readonly stop: ReturnType<typeof buttonVisual>;
            }
          | undefined;

        await runPrivateNativeApplication({
          stateDirectory: parsed.runtime.stateDirectory,
          workspaceDirectory: parsed.runtime.workspaceDirectory,
          provider,
          presentation: parsed.presentation,
          runUi: async (workspace) => {
            uiStarts++;
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 42 },
              actionRegistry: workspace.source.actionRegistry,
              keymap: workspace.keymap,
              theme: sypiTheme(),
            });
            const open = async (destination: "Session" | "Profiles" | "Approvals") => {
              const button = renderer.screen.queryByRole("button", { name: destination });
              if (button) {
                assert.equal((await renderer.user.clickTarget(button)).ok, true);
              } else {
                assert.equal(
                  (await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok,
                  true,
                );
                assert.equal((await renderer.user.idle()).ok, true);
                assert.equal(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("textbox", { name: "Scoped search" }),
                    )
                  ).ok,
                  true,
                );
                assert.equal((await renderer.user.fill(`@commands ${destination}`)).ok, true);
                assert.equal((await renderer.user.idle()).ok, true);
                assert.equal(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("listitem", { name: destination }),
                    )
                  ).ok,
                  true,
                );
              }
              assert.equal((await renderer.user.idle()).ok, true);
            };
            await enterNativeWorkspace(workspace, renderer);
            try {
              assert.equal(renderer.native.acknowledgement.accepted, true);
              assert.equal(renderer.native.applied.columns, 100);
              assert.equal(renderer.native.applied.rows, 42);
              // Minimal has no Session button; every destination is reachable from the palette.
              if (name === "full") renderer.screen.getByRole("button", { name: "Session" });
              assert.equal(
                renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
                true,
              );
              const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
              const composerBounds = composer.node?.bounds;
              assert.ok(composerBounds);
              assert.ok(composerBounds.width > 0 && composerBounds.height > 0);
              assert.ok(composerBounds.column >= 0 && composerBounds.row >= 0);
              assert.ok(composerBounds.column + composerBounds.width <= 100);
              assert.ok(composerBounds.row + composerBounds.height <= 42);
              const stop = buttonVisual(renderer, "Stop");
              const initial = {
                composerBounds,
                stop,
              };

              await open("Profiles");
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () =>
                  renderer.screen.queryByRole("textbox", { name: "New profile name" })?.node?.state
                    .disabled === false,
                "whole-profile editor opening",
              );
              renderer.screen.getByRole("textbox", { name: "New profile name" });

              await open("Approvals");
              assert.match(renderer.screen.captureText(), /No pending file approval/u);

              await open("Session");
              renderer.screen.getByRole("textbox", { name: "Message input" });
              assert.deepEqual(
                [
                  "workspace.session",
                  "workspace.profiles",
                  "workspace.approvals",
                  "workspace.stop",
                  "message.submit",
                  "approval.approve",
                  "approval.deny",
                ].map((id) => typeof workspace.source.actionRegistry.getHandler(id)),
                [
                  "function",
                  "function",
                  "function",
                  "function",
                  "function",
                  // Approval controls own these only while a pending approval renders them.
                  "undefined",
                  "undefined",
                ],
              );
              result = initial;
            } finally {
              assert.equal(renderer.dispose().ok, true);
            }
          },
        });
        assert.equal(uiStarts, 1);
        assert.equal(provider.requests(), 0);
        assert.ok(result);
        return result;
      }

      const full = await renderMode("full", []);
      const minimal = await renderMode("minimal", ["--ui", "minimal"]);
      // Full reserves space for its sidebar; Minimal gives that space to the composer, which
      // starts after one cell of padding, the two-cell gutter and the two-cell `›` prompt, and
      // runs to the mirrored gutter and padding, less the `send` button and its gap.
      assert.equal(minimal.composerBounds.column, 5);
      assert.equal(minimal.composerBounds.column + minimal.composerBounds.width, 100 - 3 - 5);
      assert.ok(full.composerBounds.column > 0);
      assert.ok(full.composerBounds.width < minimal.composerBounds.width);
      // Stop is the one control both modes keep on screen: Full draws a labelled button, idle
      // Minimal reserves a one-cell blank in the status line that grows to "esc interrupt".
      assert.ok(full.stop.bounds.width > 1 && full.stop.bounds.height >= 1);
      assert.equal(minimal.stop.bounds.width, 1);
      assert.equal(minimal.stop.bounds.height, 1);
      assert.notDeepEqual(minimal.stop.styles, full.stop.styles);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

async function requestedTools(arguments_: readonly string[]): Promise<string[]> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-native-write-grant-case-"));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  const allowed = join(workspace, "allowed");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(allowed, { recursive: true, mode: 0o700 });
  writeFileSync(join(allowed, "notes.txt"), "before\n", { mode: 0o600 });
  const fixture = createPrivateProviderFixture({ holdFirstResponse: true });
  const observedTools: string[][] = [];
  const provider = {
    ...fixture,
    fetcher: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = init?.body;
      if (typeof body !== "string") throw new Error("provider request body was not text");
      const request = JSON.parse(body) as { tools?: unknown };
      assert.ok(Array.isArray(request.tools));
      observedTools.push(
        request.tools.map((tool: unknown) => {
          assert.ok(tool !== null && typeof tool === "object");
          const name = Reflect.get(tool, "name");
          if (typeof name !== "string") throw new Error("provider tool omitted its name");
          return name;
        }),
      );
      return fixture.fetcher(input, init);
    },
  };

  try {
    const parsed = parsePrivateNativeArguments([
      "--state-directory",
      state,
      "--workspace",
      workspace,
      ...arguments_,
    ]);
    if ("socketPath" in parsed.runtime) throw new Error("expected an owned runtime");
    await runPrivateNativeApplication({
      ...parsed.runtime,
      provider,
      presentation: parsed.presentation,
      runUi: async (nativeWorkspace) => {
        const renderer = testRender(borrowRoot(nativeWorkspace.source), {
          viewport: { columns: 100, rows: 42 },
          actionRegistry: nativeWorkspace.source.actionRegistry,
        });
        await enterNativeWorkspace(nativeWorkspace, renderer);
        try {
          assert.equal(renderer.native.acknowledgement.accepted, true);
          assert.equal(
            (
              await renderer.user.clickTarget(
                renderer.screen.getByRole("textbox", { name: "Message input" }),
              )
            ).ok,
            true,
          );
          assert.equal((await renderer.user.text("inspect the workspace")).ok, true);
          assert.equal((await renderer.user.idle()).ok, true);
          assert.equal(
            (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "send" })))
              .ok,
            true,
          );
          await waitForNativeWorkspace(
            nativeWorkspace,
            renderer,
            () => observedTools.length > 0,
            "provider tool request",
          );
          await fixture.firstRequestStarted;
          assert.ok(observedTools[0]);
        } finally {
          fixture.releaseFirstResponse();
          assert.equal(renderer.dispose().ok, true);
        }
      },
    });
    assert.ok(observedTools[0]);
    return observedTools[0];
  } finally {
    fixture.releaseFirstResponse();
    rmSync(root, { recursive: true, force: true });
  }
}

void test(
  "native launch keeps write grants separate from read and edit",
  { timeout: 60_000 },
  async () => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-native-write-grants-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const baseArguments = ["--state-directory", stateDirectory, "--workspace", workspaceDirectory];

    try {
      const defaults = parsePrivateNativeArguments(baseArguments);
      assert.equal("socketPath" in defaults.runtime, false);
      if ("socketPath" in defaults.runtime) throw new Error("expected an owned runtime");
      assert.equal(defaults.runtime.grants, undefined);

      const readEdit = parsePrivateNativeArguments([...baseArguments, "--allow-files", "allowed"]);
      if ("socketPath" in readEdit.runtime) throw new Error("expected an owned runtime");
      assert.deepEqual(
        readEdit.runtime.grants?.map(({ directory, operations }) => ({ directory, operations })),
        [{ directory: "allowed", operations: ["read", "edit"] }],
      );

      const separate = parsePrivateNativeArguments([
        ...baseArguments,
        "--allow-files",
        "allowed",
        "--allow-file-writes",
        "allowed",
      ]);
      if ("socketPath" in separate.runtime) throw new Error("expected an owned runtime");
      assert.deepEqual(
        separate.runtime.grants?.map(({ directory, operations }) => ({ directory, operations })),
        [
          { directory: "allowed", operations: ["read", "edit"] },
          { directory: "allowed", operations: ["write"] },
        ],
      );
      assert.notEqual(separate.runtime.grants?.[0]?.id, separate.runtime.grants?.[1]?.id);

      for (const value of [stateDirectory, "../outside", "nested/../outside", "allowed\0bad"]) {
        assert.throws(
          () => parsePrivateNativeArguments([...baseArguments, "--allow-file-writes", value]),
          /--allow-file-writes must be a relative workspace directory/u,
        );
      }
      assert.throws(
        () => parsePrivateNativeArguments([...baseArguments, "--allow-file-writes"]),
        /usage:/u,
      );
      for (const grantFlag of ["--allow-files", "--allow-file-writes"]) {
        assert.throws(
          () =>
            parsePrivateNativeArguments([
              "--socket-path",
              join(temporary, "runtime.sock"),
              "--user-credential",
              join(temporary, "runtime-user.token"),
              grantFlag,
              "allowed",
            ]),
          /attach mode requires/u,
        );
        assert.throws(
          () => parsePrivateNativeArguments([...baseArguments, grantFlag, "--fixture-provider"]),
          /usage:/u,
        );
      }
      assert.deepEqual(readdirSync(stateDirectory), []);

      const readEditTools = await requestedTools(["--allow-files", "allowed"]);
      assert.ok(readEditTools.includes("read"));
      assert.ok(readEditTools.includes("edit"));
      assert.equal(readEditTools.includes("write"), false);

      const writeTools = await requestedTools([
        "--allow-files",
        "allowed",
        "--allow-file-writes",
        "allowed",
      ]);
      assert.ok(writeTools.includes("read"));
      assert.ok(writeTools.includes("edit"));
      assert.ok(writeTools.includes("write"));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
