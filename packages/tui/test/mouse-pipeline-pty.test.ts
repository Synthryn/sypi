import assert from "node:assert";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";
import { spawn } from "node-pty";
import { POINTER_TRACKING_CLICK, POINTER_TRACKING_FULL, POINTER_TRACKING_OFF } from "../src/tui.ts";

const PRESS = "\x1b[<0;1;1M";
const MOVE = "\x1b[<32;1;1M";
const RELEASE = "\x1b[<0;1;1m";
const CLICK_RELEASE_OUTSIDE = "\x1b[<0;1;2m";

function stringEnvironment(): Record<string, string> {
  const entries = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  return Object.fromEntries(entries);
}

void describe("real PTY mouse pipeline", () => {
  void it(
    "keeps a captured drag coherent across mixed input, resize, and batched release",
    { skip: process.platform === "win32", timeout: 10_000 },
    async () => {
      const tuiUrl = pathToFileURL(path.resolve("src/tui.ts")).href;
      const terminalUrl = pathToFileURL(path.resolve("src/terminal.ts")).href;
      const childSource = `
        import { TUI } from ${JSON.stringify(tuiUrl)};
        import { ProcessTerminal } from ${JSON.stringify(terminalUrl)};

        const events = [];
        let ui;
        let renderedWidth = 0;
        let initialFrameReported = false;
        let resizedFrameReported = false;
        const surface = {
          pointerPolicy: "full",
          render(width, context) {
            renderedWidth = width;
            context?.publish({
              id: "pty-drag",
              column: 0,
              row: 0,
              width,
              height: 1,
              supportsDrag: true,
              handlePointer(intent) {
                events.push({ ...intent, frameWidth: renderedWidth });
                if (intent.kind === "drag" && intent.phase === "end") {
                  queueMicrotask(() => {
                    ui.stop();
                    const encoded = Buffer.from(JSON.stringify(events)).toString("base64");
                    process.stderr.write("PTY_RESULT:" + encoded + "\\n");
                    setTimeout(() => process.exit(0), 10);
                  });
                }
              },
            });
            if (width === 20 && !initialFrameReported) {
              initialFrameReported = true;
              queueMicrotask(() => process.stderr.write("PTY_FRAME:20\\n"));
            }
            if (width === 30 && !resizedFrameReported) {
              resizedFrameReported = true;
              queueMicrotask(() => process.stderr.write("PTY_FRAME:30\\n"));
            }
            return ["drag target"];
          },
          handleInput(data) {
            events.push({ kind: "key", data });
          },
          invalidate() {},
        };

        ui = new TUI(new ProcessTerminal());
        ui.addChild(surface);
        ui.setFocus(surface);
        ui.start();
        process.stdout.on("resize", () => process.stderr.write("PTY_RESIZE\\n"));
      `;
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", "--input-type=module", "--eval", childSource],
        {
          name: "xterm-256color",
          cols: 20,
          rows: 8,
          cwd: process.cwd(),
          env: {
            ...stringEnvironment(),
            TERM: "xterm-256color",
            SYPI_TUI_SAFE_MODE: "1",
          },
        },
      );

      let output = "";
      let stage: "start" | "resize" | "frame" | "done" = "start";
      let exited = false;
      let interactionError: Error | undefined;
      const exit = new Promise<{ exitCode: number; signal?: number }>((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill();
          reject(new Error(`PTY mouse fixture timed out at ${stage}`));
        }, 8_000);

        child.onData((data) => {
          output += data;
          try {
            if (
              stage === "start" &&
              output.includes(POINTER_TRACKING_FULL) &&
              output.includes("PTY_FRAME:20")
            ) {
              stage = "resize";
              child.write(`x${PRESS}`);
              child.resize(30, 10);
            }
            if (stage === "resize" && output.includes("PTY_RESIZE")) {
              stage = "frame";
              child.write(MOVE);
            }
            if (stage === "frame" && output.includes("PTY_FRAME:30")) {
              stage = "done";
              child.write(`${MOVE}${RELEASE}`);
            }
          } catch (error: unknown) {
            interactionError = error instanceof Error ? error : new Error(String(error));
            child.kill();
          }
        });
        child.onExit((event) => {
          exited = true;
          clearTimeout(timeout);
          resolve(event);
        });
      });

      try {
        const result = await exit;
        if (interactionError !== undefined) throw interactionError;
        assert.equal(result.exitCode, 0, output);
        assert.equal(stage, "done", output);
        const encoded = /PTY_RESULT:([A-Za-z0-9+/=]+)/.exec(output)?.[1];
        assert.ok(encoded, output);
        type ReceivedEvent = {
          readonly kind: string;
          readonly data?: string;
          readonly phase?: string;
          readonly column?: number;
          readonly row?: number;
          readonly frameWidth?: number;
        };
        const events = JSON.parse(
          Buffer.from(encoded, "base64").toString("utf8"),
        ) as ReceivedEvent[];
        assert.deepStrictEqual(events[0], { kind: "key", data: "x" });
        assert.deepStrictEqual(events[1], {
          kind: "activate",
          column: 0,
          row: 0,
          frameWidth: 20,
        });
        const dragEvents = events.slice(2);
        assert.ok(dragEvents.length >= 2, output);
        assert.deepStrictEqual(dragEvents.at(-1), {
          kind: "drag",
          phase: "end",
          column: 0,
          row: 0,
          frameWidth: 30,
        });
        for (const event of dragEvents) {
          assert.equal(event.frameWidth, 30, output);
        }
        assert.ok(output.includes(POINTER_TRACKING_OFF), output);
        assert.equal(output.includes(PRESS), false, output);
        assert.equal(output.includes(MOVE), false, output);
        assert.equal(output.includes(RELEASE), false, output);
      } finally {
        if (!exited) child.kill();
      }
    },
  );

  void it(
    "commits a click only when batched release returns to its target",
    { skip: process.platform === "win32", timeout: 10_000 },
    async () => {
      const tuiUrl = pathToFileURL(path.resolve("src/tui.ts")).href;
      const terminalUrl = pathToFileURL(path.resolve("src/terminal.ts")).href;
      const childSource = `
        import { TUI } from ${JSON.stringify(tuiUrl)};
        import { ProcessTerminal } from ${JSON.stringify(terminalUrl)};

        const events = [];
        let ui;
        let frameReported = false;
        const surface = {
          pointerPolicy: "click-only",
          render(width, context) {
            context?.publish({
              id: "pty-click",
              column: 0,
              row: 0,
              width,
              height: 1,
              clickOnly: true,
              handlePointer(intent) {
                events.push({ ...intent });
              },
            });
            if (!frameReported) {
              frameReported = true;
              queueMicrotask(() => process.stderr.write("PTY_FRAME:20\\n"));
            }
            return ["click target"];
          },
          handleInput(data) {
            if (data !== "x") return;
            ui.stop();
            const encoded = Buffer.from(JSON.stringify(events)).toString("base64");
            process.stderr.write("PTY_RESULT:" + encoded + "\\n");
            setTimeout(() => process.exit(0), 10);
          },
          invalidate() {},
        };

        ui = new TUI(new ProcessTerminal());
        ui.addChild(surface);
        ui.setFocus(surface);
        ui.start();
      `;
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", "--input-type=module", "--eval", childSource],
        {
          name: "xterm-256color",
          cols: 20,
          rows: 8,
          cwd: process.cwd(),
          env: {
            ...stringEnvironment(),
            TERM: "xterm-256color",
            SYPI_TUI_SAFE_MODE: "1",
          },
        },
      );

      let output = "";
      let stage: "start" | "done" = "start";
      let exited = false;
      let interactionError: Error | undefined;
      const exit = new Promise<{ exitCode: number; signal?: number }>((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill();
          reject(new Error(`PTY click fixture timed out at ${stage}`));
        }, 8_000);

        child.onData((data) => {
          output += data;
          try {
            if (
              stage === "start" &&
              output.includes(POINTER_TRACKING_CLICK) &&
              output.includes("PTY_FRAME:20")
            ) {
              stage = "done";
              child.write(`${PRESS}${CLICK_RELEASE_OUTSIDE}${PRESS}${RELEASE}x`);
            }
          } catch (error: unknown) {
            interactionError = error instanceof Error ? error : new Error(String(error));
            child.kill();
          }
        });
        child.onExit((event) => {
          exited = true;
          clearTimeout(timeout);
          resolve(event);
        });
      });

      try {
        const result = await exit;
        if (interactionError !== undefined) throw interactionError;
        assert.equal(result.exitCode, 0, output);
        assert.equal(stage, "done", output);
        const encoded = /PTY_RESULT:([A-Za-z0-9+/=]+)/.exec(output)?.[1];
        assert.ok(encoded, output);
        const events = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Array<{
          readonly kind: string;
          readonly column?: number;
          readonly row?: number;
        }>;
        assert.deepStrictEqual(events, [{ kind: "activate", column: 0, row: 0 }]);
        assert.ok(output.includes(POINTER_TRACKING_OFF), output);
        assert.equal(output.includes(PRESS), false, output);
        assert.equal(output.includes(RELEASE), false, output);
      } finally {
        if (!exited) child.kill();
      }
    },
  );
});
