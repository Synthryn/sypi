import { enterNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ComponentTestRendererException, testRender } from "@sytui/testing";
import type { AppSource } from "sytui";
import { runPrivateNativeApplication } from "../main.tsx";
import { FULL_PALETTE } from "./full.tsx";
import { colorContrastRatio } from "./select.ts";
import { createPrivateProviderFixture } from "../../../../tests/fixtures/private-provider.ts";

const controls = ["Session", "Profiles", "Approvals", "Stop"] as const;

function createNonOwningRenderSource<State>(source: AppSource<State>): AppSource<State> {
  return {
    getSnapshot: () => source.getSnapshot(),
    subscribe: (listener) => source.subscribe(listener),
    render: (snapshot, context) => source.render(snapshot, context),
    ...(source.invalidate === undefined
      ? {}
      : { invalidate: (change) => source.invalidate?.(change) }),
    ...(source.whenIdle === undefined
      ? {}
      : { whenIdle: () => source.whenIdle?.() ?? Promise.resolve() }),
    // The application owner disposes the source after every renderer has detached.
    dispose() {},
  };
}

function captureStyles(
  renderer: ReturnType<typeof testRender>,
  bounds: {
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  },
) {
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
  assert.notEqual(styleIds.size, 0, "rendered text has no style");
  return [...styleIds]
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
}

function captureFrameRow(renderer: ReturnType<typeof testRender>, row: number) {
  return renderer.frame.spans
    .filter((span) => span.row === row)
    .map((span) => {
      const style = renderer.frame.styles.find((candidate) => candidate.id === span.styleId);
      assert.ok(style);
      return {
        text: span.text,
        startColumn: span.startColumn,
        width: span.width,
        style: {
          foreground: style.foreground,
          background: style.background,
          attributes: style.attributes,
        },
      };
    });
}

function isWordGrapheme(text: string | undefined) {
  return text !== undefined && /[a-z0-9_]/iu.test(text);
}

function assertNativeVisibleWordOnRow(
  renderer: ReturnType<typeof testRender>,
  word: string,
  row: number,
) {
  const graphemes = Array.from(word);
  const spans = renderer.frame.spans
    .filter((span) => span.row === row)
    .toSorted((left, right) => left.startColumn - right.startColumn);
  const visible = spans.some((first, index) => {
    const end = index + graphemes.length;
    const candidates = spans.slice(index, end);
    const paintedWord =
      candidates.length === graphemes.length &&
      first.startColumn >= 0 &&
      first.startColumn + graphemes.length <= renderer.frame.columns &&
      candidates.every(
        (span, offset) =>
          span.text === graphemes[offset] &&
          span.width === 1 &&
          span.startColumn === first.startColumn + offset,
      );
    if (!paintedWord) return false;

    const before = spans[index - 1];
    const after = spans[end];
    return (
      !(
        before &&
        before.startColumn + before.width === first.startColumn &&
        isWordGrapheme(before.text)
      ) &&
      !(
        after &&
        after.startColumn === first.startColumn + graphemes.length &&
        isWordGrapheme(after.text)
      )
    );
  });
  assert.ok(visible, `${word} is not painted as a whole word on native row ${row}`);
}

function captureBrandRow(renderer: ReturnType<typeof testRender>, columns: number) {
  const header = captureFrameRow(renderer, 0);
  assert.ok(
    renderer.screen.captureText().split("\n")[0]?.includes("SyPi"),
    "brand is not visible in the top row",
  );
  for (const span of header) {
    assert.ok(span.startColumn >= 0 && span.width > 0);
    assert.ok(span.startColumn + span.width <= columns, "top-row content is clipped");
  }
  return header;
}

function captureControls(renderer: ReturnType<typeof testRender>, columns: number, rows: number) {
  return controls.map((name) => {
    const button = renderer.screen.getByRole("button", { name });
    const bounds = button.node?.bounds;
    assert.ok(bounds, `${name} has no visible bounds`);
    assert.ok(bounds.width > 0 && bounds.height > 0, `${name} has empty bounds`);
    assert.ok(bounds.column >= 0 && bounds.row >= 0, `${name} begins outside the viewport`);
    assert.ok(bounds.column + bounds.width <= columns, `${name} is clipped horizontally`);
    assert.ok(bounds.row + bounds.height <= rows, `${name} is clipped vertically`);

    return {
      name,
      bounds,
      disabled: button.node?.state.disabled,
      styles: captureStyles(renderer, bounds),
    };
  });
}

function assertNoControlOverlap(captured: ReturnType<typeof captureControls>) {
  for (let left = 0; left < captured.length; left++) {
    const first = captured[left];
    assert.ok(first);
    for (let right = left + 1; right < captured.length; right++) {
      const second = captured[right];
      assert.ok(second);
      const separated: boolean =
        first.bounds.column + first.bounds.width <= second.bounds.column ||
        second.bounds.column + second.bounds.width <= first.bounds.column ||
        first.bounds.row + first.bounds.height <= second.bounds.row ||
        second.bounds.row + second.bounds.height <= first.bounds.row;
      assert.ok(separated, `${first.name} overlaps ${second.name}`);
    }
  }
}

void test(
  "full workspace branding preserves controls and capability fallbacks",
  { timeout: 60_000 },
  async (context) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-full-branding-"));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });

    const provider = createPrivateProviderFixture();
    let uiStarts = 0;
    const captures: {
      name: string;
      viewport: { columns: number; rows: number };
      text: string;
      header: ReturnType<typeof captureFrameRow>;
      controls: ReturnType<typeof captureControls>;
      primaryAction?: {
        bounds: {
          readonly column: number;
          readonly row: number;
          readonly width: number;
          readonly height: number;
        };
        styles: ReturnType<typeof captureStyles>;
      };
      selectedMarker?: ReturnType<typeof captureFrameRow>[number];
    }[] = [];

    try {
      await runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        provider,
        presentation: "full",
        runUi: async (workspace) => {
          uiStarts++;
          const renderer = testRender(createNonOwningRenderSource(workspace.source), {
            viewport: { columns: 100, rows: 32 },
            actions: workspace.actions,
          });
          await enterNativeWorkspace(workspace, renderer);
          let action = "render the ordinary full workspace";
          try {
            assert.equal(renderer.native.acknowledgement.accepted, true);
            assert.equal(renderer.native.applied.columns, 100);
            assert.equal(renderer.native.applied.rows, 32);
            assert.equal(renderer.frame.columns, 100);
            assert.equal(renderer.frame.rows, 32);
            assertNativeVisibleWordOnRow(renderer, "runtime", renderer.frame.rows - 2);
            assertNativeVisibleWordOnRow(renderer, "connected", renderer.frame.rows - 2);
            let text = renderer.screen.captureText();
            assert.match(text, /◆ SyPi Workspace/u);
            assert.match(text, /▸Session/u);
            renderer.screen.getByRole("button", { name: "Session" });
            assert.equal(
              renderer.screen.getByRole("button", { name: "Stop" }).node?.state.disabled,
              true,
            );
            renderer.screen.getByRole("textbox", { name: "Message input" });
            const wideHeader = captureBrandRow(renderer, 100);
            // The brand sits on the accent gradient: its text must stay legible there.
            const brandText = wideHeader.filter(
              ({ text: word, startColumn }) => startColumn < 12 && word.trim() !== "",
            );
            assert.ok(
              brandText.some(({ text: word }) => word.includes("◆")),
              "Full header does not render the accent mark",
            );
            for (const { text: word, style } of brandText) {
              const ratio = colorContrastRatio(style.foreground, style.background);
              assert.ok(
                ratio !== undefined && ratio >= 4.5,
                `Full header text ${JSON.stringify(word)} is illegible on its bar (${String(ratio)})`,
              );
            }
            assert.ok(
              brandText.some(({ style }) => style.background !== FULL_PALETTE.canvas),
              "Full header does not render the accent bar",
            );
            const wideControls = captureControls(renderer, 100, 32);
            assertNoControlOverlap(wideControls);
            const selectedStyles =
              wideControls.find(({ name }) => name === "Session")?.styles ?? [];
            assert.ok(
              selectedStyles.some((style) =>
                style.includes(`"background":"${FULL_PALETTE.indigo}"`),
              ),
              "selected Full navigation does not render the selection fill",
            );
            assert.ok(
              selectedStyles.some((style) =>
                style.includes(`"foreground":"${FULL_PALETTE.selectionForeground}"`),
              ),
              "selected Full navigation does not render selection text",
            );
            const markerSpan = renderer.frame.spans.find((span) => span.text.includes("▸"));
            assert.ok(markerSpan, "selected Full navigation marker is not visible");
            const selectedMarker = captureFrameRow(renderer, markerSpan.row).find(
              (span) => span.startColumn === markerSpan.startColumn && span.text.includes("▸"),
            );
            assert.ok(selectedMarker, "selected Full navigation marker has no style evidence");
            assert.equal(selectedMarker.style.foreground, FULL_PALETTE.selectionForeground);
            assert.equal(selectedMarker.style.background, FULL_PALETTE.indigo);
            assert.notEqual(
              selectedMarker.style.foreground,
              selectedMarker.style.background,
              "selected Full navigation marker must contrast with its fill",
            );
            const primaryButton = renderer.screen.getByRole("button", { name: /send/iu });
            const primaryBounds = primaryButton.node?.bounds;
            assert.ok(primaryBounds, "composer Send has no visible bounds");
            const primaryStyles = captureStyles(renderer, primaryBounds);
            assert.ok(
              primaryStyles.some((style) => style.includes(`"background":"${FULL_PALETTE.coral}"`)),
              "composer Send does not render the accent primary action",
            );
            assert.ok(
              primaryStyles.some((style) =>
                style.includes(`"foreground":"${FULL_PALETTE.actionForeground}"`),
              ),
              "composer Send does not render action text on the accent",
            );
            captures.push({
              name: "wide session",
              viewport: { columns: 100, rows: 32 },
              text,
              header: wideHeader,
              controls: wideControls,
              primaryAction: { bounds: primaryBounds, styles: primaryStyles },
              selectedMarker,
            });

            action = "preserve the composer draft through ordinary navigation";
            const composer = renderer.screen.getByRole("textbox", { name: "Message input" });
            assert.equal((await renderer.user.clickTarget(composer)).ok, true);
            assert.equal((await renderer.user.text("Keep this draft")).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
              "Keep this draft",
            );
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Profiles" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Session" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "Message input" }).node?.value,
              "Keep this draft",
            );

            action = "retain the profile draft through resize";
            assert.equal(
              (
                await renderer.user.clickTarget(
                  renderer.screen.getByRole("button", { name: "Profiles" }),
                )
              ).ok,
              true,
            );
            assert.equal((await renderer.user.idle()).ok, true);
            // The guarded draft opens over the runtime transport and keeps the fields disabled
            // until it settles; yield real I/O turns until it does.
            const deadline = Date.now() + 5_000;
            while (!/Save ALL profile changes to publish/u.test(renderer.screen.captureText())) {
              assert.ok(Date.now() < deadline, "profile draft did not open within 5000ms");
              await new Promise<void>((resolve) => setImmediate(resolve));
              assert.equal((await renderer.user.idle()).ok, true);
            }
            const nameInput = renderer.screen.getByRole("textbox", { name: "New profile name" });
            assert.equal((await renderer.user.clickTarget(nameInput)).ok, true);
            assert.equal((await renderer.user.text("Studio draft")).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
              "Studio draft",
            );
            assert.equal((await renderer.user.resize({ columns: 40, rows: 24 })).ok, true);
            assert.equal((await renderer.user.idle()).ok, true);
            assert.equal(renderer.native.applied.columns, 40);
            assert.equal(renderer.native.applied.rows, 24);
            text = renderer.screen.captureText();
            assert.match(text, /◆ SyPi Workspace/u);
            assert.equal(
              renderer.screen.getByRole("textbox", { name: "New profile name" }).node?.value,
              "Studio draft",
            );
            assert.equal(renderer.screen.queryFocused(), nameInput.nodeId);
            const compactControls = captureControls(renderer, 40, 24);
            assertNoControlOverlap(compactControls);
            captures.push({
              name: "compact profile draft",
              viewport: { columns: 40, rows: 24 },
              text,
              header: captureBrandRow(renderer, 40),
              controls: compactControls,
            });
          } catch (cause) {
            const sendButton = renderer.screen.queryByRole("button", { name: /send/iu });
            const sendBounds = sendButton?.node?.bounds;
            context.diagnostic(
              JSON.stringify({
                action,
                viewport: { columns: renderer.frame.columns, rows: renderer.frame.rows },
                styleEnvironment: renderer.output.rendered.styleEnvironment,
                header: captureFrameRow(renderer, 0),
                primaryAction: sendBounds
                  ? {
                      bounds: sendBounds,
                      disabled: sendButton?.node?.state.disabled ?? null,
                      styles: captureStyles(renderer, sendBounds),
                    }
                  : null,
                frame: renderer.screen.captureText(),
                controls: controls.map((name) => {
                  const button = renderer.screen.queryByRole("button", { name });
                  return {
                    name,
                    bounds: button?.node?.bounds ?? null,
                    disabled: button?.node?.state.disabled ?? null,
                  };
                }),
                focused: renderer.screen.queryFocused() !== null,
              }),
            );
            throw cause;
          } finally {
            assert.equal(renderer.dispose().ok, true);
          }

          action = "render with the public monochrome and ASCII capability route";
          const fallbackViewport = { columns: 40, rows: 24 } as const;
          const fallbackStyleEnvironment = {
            ascii: true,
            colorDepth: "monochrome",
            colorScheme: "dark",
            noColor: true,
          } as const;
          let fallback: ReturnType<typeof testRender>;
          try {
            fallback = testRender(createNonOwningRenderSource(workspace.source), {
              viewport: fallbackViewport,
              actions: workspace.actions,
              styleEnvironment: fallbackStyleEnvironment,
            });
          } catch (cause) {
            const error = cause instanceof ComponentTestRendererException ? cause.error : undefined;
            context.diagnostic(
              JSON.stringify({
                action,
                viewport: fallbackViewport,
                styleEnvironment: fallbackStyleEnvironment,
                ...(error
                  ? {
                      error: {
                        code: error.code,
                        operation: error.operation.slice(0, 80),
                        expected: error.expected.slice(0, 4).map((value) => value.slice(0, 120)),
                        received: error.received.slice(0, 4).map((value) => value.slice(0, 120)),
                        remedy: error.remedy.slice(0, 160),
                        redacted: error.redacted,
                        cause:
                          error.cause === null
                            ? null
                            : {
                                kind: error.cause.kind,
                                name: error.cause.name.slice(0, 40),
                              },
                      },
                    }
                  : {
                      exceptionCategory:
                        cause instanceof Error ? cause.name.slice(0, 40) : "unknown",
                    }),
              }),
            );
            throw cause;
          }
          try {
            assert.equal(fallback.native.acknowledgement.accepted, true);
            assert.equal(fallback.native.applied.columns, 40);
            assert.equal(fallback.native.applied.rows, 24);
            let text = fallback.screen.captureText();
            assert.match(text, /◆ SyPi Workspace/u);
            assert.match(text, />Profiles/u);
            const selectedProfiles = fallback.screen.getByRole("button", { name: "Profiles" });
            assert.equal(selectedProfiles.node?.state.selected, true);
            assert.equal(selectedProfiles.node?.state.disabled, false);
            const asciiControls = captureControls(fallback, 40, 24);
            assertNoControlOverlap(asciiControls);
            captures.push({
              name: "ASCII compact profile",
              viewport: { columns: 40, rows: 24 },
              text,
              header: captureBrandRow(fallback, 40),
              controls: asciiControls,
            });

            action = "show text status after a real client disconnect";
            workspace.disconnect();
            assert.equal((await fallback.user.idle()).ok, true);
            assert.equal(
              (
                await fallback.user.clickTarget(
                  fallback.screen.getByRole("button", { name: "Session" }),
                )
              ).ok,
              true,
            );
            assert.equal((await fallback.user.idle()).ok, true);
            text = fallback.screen.captureText();
            assert.match(text, /disconnected|Disconnected/u);
            assert.match(text, />Session/u);
            assert.equal(
              fallback.screen.getByRole("textbox", { name: "Message input" }).node?.value,
              "Keep this draft",
            );
            const disconnectedControls = captureControls(fallback, 40, 24);
            assertNoControlOverlap(disconnectedControls);
            captures.push({
              name: "ASCII compact disconnected",
              viewport: { columns: 40, rows: 24 },
              text,
              header: captureBrandRow(fallback, 40),
              controls: disconnectedControls,
            });
          } catch (cause) {
            context.diagnostic(
              JSON.stringify({
                action,
                viewport: { columns: fallback.frame.columns, rows: fallback.frame.rows },
                frame: fallback.screen.captureText(),
                controls: controls.map((name) => {
                  const button = fallback.screen.queryByRole("button", { name });
                  return {
                    name,
                    bounds: button?.node?.bounds ?? null,
                    disabled: button?.node?.state.disabled ?? null,
                  };
                }),
              }),
            );
            throw cause;
          } finally {
            assert.equal(fallback.dispose().ok, true);
          }
        },
      });

      assert.equal(uiStarts, 1);
      assert.equal(provider.requests(), 0);
      context.diagnostic(JSON.stringify(captures));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
