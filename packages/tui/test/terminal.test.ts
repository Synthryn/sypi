import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, mock } from "node:test";
import { setKittyProtocolActive } from "../src/keys.ts";
import { normalizeAppleTerminalInput, ProcessTerminal } from "../src/terminal.ts";

void describe("normalizeAppleTerminalInput", () => {
  void it("rewrites Apple Terminal Return to CSI-u Shift+Enter when Shift is pressed", () => {
    assert.equal(normalizeAppleTerminalInput("\r", true, true), "\x1b[13;2u");
  });

  void it("rewrites legacy Option+Enter to CSI-u Alt+Enter", () => {
    assert.equal(normalizeAppleTerminalInput("\x1b\r", false, false, true), "\x1b[13;3u");
  });

  void it("keeps legacy Shift+Enter distinct from Option+Enter", () => {
    assert.equal(normalizeAppleTerminalInput("\x1b\r", false, true, false), "\x1b\r");
    assert.equal(normalizeAppleTerminalInput("\x1b\r", false, true, true), "\x1b\r");
  });

  void it("leaves Apple Terminal Return unchanged when Shift is not pressed", () => {
    assert.equal(normalizeAppleTerminalInput("\r", true, false), "\r");
  });

  void it("leaves non-Apple Terminal Return unchanged when Shift is pressed", () => {
    assert.equal(normalizeAppleTerminalInput("\r", false, true), "\r");
  });

  void it("leaves non-Return input unchanged", () => {
    assert.equal(normalizeAppleTerminalInput("\x1b[13;2u", true, true), "\x1b[13;2u");
    assert.equal(normalizeAppleTerminalInput("a", true, true), "a");
  });
});

type NegotiationHarness = {
  terminal: ProcessTerminal;
  writes: string[];
  send(data: string): void;
  getInput(): string | undefined;
  cleanup(): void;
};

function setupNegotiation(): NegotiationHarness {
  const terminal = new ProcessTerminal();
  const writes: string[] = [];
  let input: string | undefined;
  let dataHandler: ((data: string) => void) | undefined;
  let cleaned = false;
  // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
  const previousWrite = process.stdout.write;
  // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
  const previousOn = process.stdin.on;

  process.stdout.write = ((chunk: string | Uint8Array) => {
    writes.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stdin.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
    if (event === "data") dataHandler = listener as (data: string) => void;
    return process.stdin;
  }) as typeof process.stdin.on;

  (
    terminal as unknown as {
      inputHandler?: (data: string) => void;
      queryAndEnableKittyProtocol(): void;
    }
  ).inputHandler = (data) => {
    input = data;
  };
  (terminal as unknown as { queryAndEnableKittyProtocol(): void }).queryAndEnableKittyProtocol();

  return {
    terminal,
    writes,
    send(data: string): void {
      dataHandler?.(data);
    },
    getInput(): string | undefined {
      return input;
    },
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      try {
        terminal.stop();
      } finally {
        process.stdout.write = previousWrite;
        process.stdin.on = previousOn;
        setKittyProtocolActive(false);
      }
    },
  };
}

void describe("ProcessTerminal Kitty keyboard protocol negotiation", () => {
  void it("queries Kitty mode before enabling modifyOtherKeys fallback", () => {
    const harness = setupNegotiation();
    try {
      assert.equal(harness.writes[0], "\x1b[>7u\x1b[?u\x1b[c");
      assert.equal(harness.writes.includes("\x1b[>4;2m"), false);
      assert.equal(harness.terminal.kittyProtocolActive, false);
    } finally {
      harness.cleanup();
    }
  });

  void it("activates Kitty mode for non-zero negotiated flags", () => {
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[?7u");

      assert.equal(harness.getInput(), undefined);
      assert.equal(harness.terminal.kittyProtocolActive, true);
      assert.equal(harness.writes.includes("\x1b[>4;2m"), false);
      assert.equal(harness.writes.includes("\x1b[>4;0m"), false);

      harness.cleanup();
      assert.equal(harness.writes.filter((write) => write === "\x1b[<u").length, 1);
      assert.equal(harness.writes.includes("\x1b[>4;0m"), false);
    } finally {
      harness.cleanup();
    }
  });

  void it("defers Kitty mode teardown until terminal stop", async () => {
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[?7u");

      await harness.terminal.drainInput(100, 0);

      assert.equal(harness.writes.filter((write) => write === "\x1b[<u").length, 0);

      harness.cleanup();
      assert.equal(harness.writes.filter((write) => write === "\x1b[<u").length, 1);
    } finally {
      harness.cleanup();
    }
  });

  void it("falls back to modifyOtherKeys for zero Kitty flags", () => {
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[?0u");

      assert.equal(harness.getInput(), undefined);
      assert.equal(harness.terminal.kittyProtocolActive, false);
      assert.equal(harness.writes.filter((write) => write === "\x1b[>4;2m").length, 1);

      harness.cleanup();
      assert.equal(harness.writes.filter((write) => write === "\x1b[>4;0m").length, 1);
    } finally {
      harness.cleanup();
    }
  });

  void it("falls back to modifyOtherKeys for device attributes without Kitty flags", () => {
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[?62;4;52c");

      assert.equal(harness.getInput(), undefined);
      assert.equal(harness.terminal.kittyProtocolActive, false);
      assert.equal(harness.writes.filter((write) => write === "\x1b[>4;2m").length, 1);
    } finally {
      harness.cleanup();
    }
  });

  void it("forwards normal input while waiting for Kitty response", () => {
    const harness = setupNegotiation();
    try {
      harness.send("a");

      assert.equal(harness.getInput(), "a");
      assert.equal(harness.terminal.kittyProtocolActive, false);
    } finally {
      harness.cleanup();
    }
  });

  void it("tracks split Kitty confirmation", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[?7");
      mock.timers.tick(10);

      assert.equal(harness.getInput(), undefined);

      harness.send("u");

      assert.equal(harness.terminal.kittyProtocolActive, true);
      assert.equal(harness.writes.includes("\x1b[>4;2m"), false);
    } finally {
      harness.cleanup();
      mock.timers.reset();
    }
  });

  void it("replays buffered CSI-prefix input when it is not a Kitty response", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const harness = setupNegotiation();
    try {
      harness.send("\x1b[");
      mock.timers.tick(10);

      assert.equal(harness.getInput(), undefined);

      mock.timers.tick(150);

      assert.equal(harness.getInput(), "\x1b[");
    } finally {
      harness.cleanup();
      mock.timers.reset();
    }
  });
});

void describe("ProcessTerminal dimensions", () => {
  void it("falls back to COLUMNS and LINES before default dimensions", () => {
    const previousColumnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    const previousRowsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    const previousColumns = process.env.COLUMNS;
    const previousLines = process.env.LINES;

    try {
      Object.defineProperty(process.stdout, "columns", { value: undefined, configurable: true });
      Object.defineProperty(process.stdout, "rows", { value: undefined, configurable: true });
      process.env.COLUMNS = "123";
      process.env.LINES = "45";

      const terminal = new ProcessTerminal();

      assert.equal(terminal.columns, 123);
      assert.equal(terminal.rows, 45);
    } finally {
      if (previousColumnsDescriptor) {
        Object.defineProperty(process.stdout, "columns", previousColumnsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "columns");
      }
      if (previousRowsDescriptor) {
        Object.defineProperty(process.stdout, "rows", previousRowsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "rows");
      }
      if (previousColumns === undefined) {
        delete process.env.COLUMNS;
      } else {
        process.env.COLUMNS = previousColumns;
      }
      if (previousLines === undefined) {
        delete process.env.LINES;
      } else {
        process.env.LINES = previousLines;
      }
    }
  });

  void it("ignores invalid stdout dimensions before environment fallbacks", () => {
    const previousColumnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    const previousRowsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    const previousColumns = process.env.COLUMNS;
    const previousLines = process.env.LINES;

    try {
      Object.defineProperty(process.stdout, "columns", { value: -120, configurable: true });
      Object.defineProperty(process.stdout, "rows", {
        value: Number.POSITIVE_INFINITY,
        configurable: true,
      });
      process.env.COLUMNS = "123";
      process.env.LINES = "45";

      const terminal = new ProcessTerminal();

      assert.equal(terminal.columns, 123);
      assert.equal(terminal.rows, 45);
    } finally {
      if (previousColumnsDescriptor) {
        Object.defineProperty(process.stdout, "columns", previousColumnsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "columns");
      }
      if (previousRowsDescriptor) {
        Object.defineProperty(process.stdout, "rows", previousRowsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "rows");
      }
      if (previousColumns === undefined) {
        delete process.env.COLUMNS;
      } else {
        process.env.COLUMNS = previousColumns;
      }
      if (previousLines === undefined) {
        delete process.env.LINES;
      } else {
        process.env.LINES = previousLines;
      }
    }
  });

  void it("uses defaults for invalid environment dimensions", () => {
    const previousColumnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    const previousRowsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    const previousColumns = process.env.COLUMNS;
    const previousLines = process.env.LINES;

    try {
      Object.defineProperty(process.stdout, "columns", { value: undefined, configurable: true });
      Object.defineProperty(process.stdout, "rows", { value: undefined, configurable: true });
      const invalidDimensions = ["", "0", "-1", "1.5", "Infinity", "NaN"];
      const terminal = new ProcessTerminal();

      for (const invalidDimension of invalidDimensions) {
        process.env.COLUMNS = invalidDimension;
        process.env.LINES = invalidDimension;

        assert.equal(terminal.columns, 80);
        assert.equal(terminal.rows, 24);
      }
    } finally {
      if (previousColumnsDescriptor) {
        Object.defineProperty(process.stdout, "columns", previousColumnsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "columns");
      }
      if (previousRowsDescriptor) {
        Object.defineProperty(process.stdout, "rows", previousRowsDescriptor);
      } else {
        Reflect.deleteProperty(process.stdout, "rows");
      }
      if (previousColumns === undefined) {
        delete process.env.COLUMNS;
      } else {
        process.env.COLUMNS = previousColumns;
      }
      if (previousLines === undefined) {
        delete process.env.LINES;
      } else {
        process.env.LINES = previousLines;
      }
    }
  });
});

/**
 * Run `body` with the write log pointed at `logPath`. The path is read once
 * when a ProcessTerminal is constructed, so the terminal must be built inside.
 */
function withWriteLog(logPath: string, body: () => void): void {
  const previousLog = process.env.SYPI_TUI_WRITE_LOG;
  // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
  const previousWrite = process.stdout.write;
  process.env.SYPI_TUI_WRITE_LOG = logPath;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    body();
  } finally {
    process.stdout.write = previousWrite;
    if (previousLog === undefined) delete process.env.SYPI_TUI_WRITE_LOG;
    else process.env.SYPI_TUI_WRITE_LOG = previousLog;
  }
}

void describe("ProcessTerminal write log", () => {
  // The log replays every byte the TUI rendered, secrets typed at a prompt
  // included, so it must never be group- or world-readable.
  void it("creates the log owner-only", { skip: process.platform === "win32" }, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-tui-write-log-"));
    const logPath = path.join(directory, "fresh.log");
    try {
      withWriteLog(logPath, () => new ProcessTerminal().write("sk-secret\n"));
      assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  void it(
    "narrows a log left behind by an earlier run",
    { skip: process.platform === "win32" },
    () => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-tui-write-log-"));
      const logPath = path.join(directory, "stale.log");
      try {
        fs.writeFileSync(logPath, "earlier run\n", { mode: 0o644 });
        fs.chmodSync(logPath, 0o644);
        withWriteLog(logPath, () => new ProcessTerminal().write("sk-secret\n"));
        assert.equal(fs.statSync(logPath).mode & 0o777, 0o600);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
