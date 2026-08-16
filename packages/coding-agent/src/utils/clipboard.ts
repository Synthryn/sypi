import { execSync, spawn } from "node:child_process";
import { platform } from "node:os";
import { isWaylandSession } from "./clipboard-image.ts";
import { clipboard } from "./clipboard-native.ts";

type NativeClipboardExecOptions = {
  input: string;
  timeout: number;
  stdio: ["pipe", "ignore", "ignore"];
};

function copyToX11Clipboard(options: NativeClipboardExecOptions): void {
  try {
    execSync("xclip -selection clipboard", options);
  } catch {
    execSync("xsel --clipboard --input", options);
  }
}

const MAX_OSC52_ENCODED_LENGTH = 100_000;

function isRemoteSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env["SSH_CONNECTION"] || env["SSH_CLIENT"] || env["MOSH_CONNECTION"]);
}

// OSC 52 is fire-and-forget: there is no reply, and terminals commonly
// ignore the sequence outright unless the user has opted in. A `true`
// return means the sequence was written, not that a clipboard was
// populated — callers must not treat it as confirmation.
function emitOsc52(text: string): boolean {
  const encoded = Buffer.from(text).toString("base64");
  if (encoded.length > MAX_OSC52_ENCODED_LENGTH) {
    return false;
  }
  process.stdout.write(`\x1b]52;c;${encoded}\x07`);
  return true;
}

/** Read plain text from the system clipboard, if native clipboard access is available. */
export async function readClipboardText(): Promise<string | null> {
  if (!clipboard) {
    return null;
  }

  try {
    const text = await clipboard.getText();
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Copies text to the clipboard. Resolves once some channel accepted the
 * write; rejects only if every channel failed. Callers that need to know
 * whether the write is actually confirmed (rather than sent via the
 * unacknowledged OSC 52 fallback) should use {@link copyToClipboardVerified}.
 */
export async function copyToClipboard(text: string): Promise<void> {
  await copyToClipboardVerified(text);
}

/**
 * Same as {@link copyToClipboard}, but resolves to whether the write was
 * verified: `true` when a native API or platform tool confirmed it, `false`
 * when the only channel that accepted it was the OSC 52 escape sequence,
 * which terminals never acknowledge. Still rejects if every channel failed.
 */
export async function copyToClipboardVerified(text: string): Promise<boolean> {
  let copied = false;

  const p = platform();

  // Prefer direct clipboard writes. Emitting OSC 52 first can make terminals
  // write the same native clipboard concurrently with the addon, and very large
  // OSC 52 payloads can desynchronize terminal rendering.
  //
  // On Linux, skip the native addon. The underlying `clipboard-rs` crate is
  // X11-only and does not retain selection ownership after `set_text`
  // resolves, so on Wayland-only compositors (Hyprland, Niri, ...) and even
  // some X11 sessions the call resolves successfully without populating the
  // clipboard. The platform tools below (wl-copy, xclip, xsel) properly
  // daemonize and keep ownership.
  try {
    if (clipboard && p !== "linux") {
      await clipboard.setText(text);
      copied = true;
    }
  } catch {
    // Fall through to platform-specific clipboard tools.
  }

  const remote = isRemoteSession();
  if (copied && !remote) {
    return true;
  }

  const options: NativeClipboardExecOptions = {
    input: text,
    timeout: 5000,
    stdio: ["pipe", "ignore", "ignore"],
  };

  if (!copied) {
    try {
      if (p === "darwin") {
        execSync("pbcopy", options);
        copied = true;
      } else if (p === "win32") {
        execSync("clip", options);
        copied = true;
      } else {
        // Linux. Try Termux, Wayland, or X11 clipboard tools.
        if (process.env["TERMUX_VERSION"]) {
          try {
            execSync("termux-clipboard-set", options);
            copied = true;
          } catch {
            // Fall back to Wayland or X11 tools.
          }
        }

        if (!copied) {
          const hasWaylandDisplay = Boolean(process.env["WAYLAND_DISPLAY"]);
          const hasX11Display = Boolean(process.env["DISPLAY"]);
          const isWayland = isWaylandSession();
          if (isWayland && hasWaylandDisplay) {
            try {
              // Verify wl-copy exists (spawn errors are async and won't be caught)
              execSync("which wl-copy", { stdio: "ignore" });
              // wl-copy with execSync hangs due to fork behavior; use spawn instead.
              // Await the exit code and only claim success on a clean exit, so a
              // failed wl-copy falls through to the xclip/OSC 52 fallbacks.
              const wlCopyExit = await new Promise<number>((resolve) => {
                const proc = spawn("wl-copy", [], { stdio: ["pipe", "ignore", "ignore"] });
                proc.on("error", () => resolve(1));
                proc.on("close", (code) => resolve(code ?? 1));
                proc.stdin.on("error", () => {
                  // Ignore EPIPE errors if wl-copy exits early
                });
                proc.stdin.write(text);
                proc.stdin.end();
              });
              if (wlCopyExit === 0) {
                copied = true;
              } else if (hasX11Display) {
                copyToX11Clipboard(options);
                copied = true;
              }
            } catch {
              if (hasX11Display) {
                copyToX11Clipboard(options);
                copied = true;
              }
            }
          } else if (hasX11Display) {
            copyToX11Clipboard(options);
            copied = true;
          }
        }
      }
    } catch {
      // Fall through to OSC 52 fallback.
    }
  }

  // Capture confirmation status before the OSC 52 fallback: it is the only
  // channel here that cannot be verified, so a copy that reaches this point
  // unconfirmed stays unconfirmed even if OSC 52 also fires (e.g. remote
  // sessions emit it alongside an already-confirmed native write).
  const verified = copied;

  if (remote || !copied) {
    const osc52Copied = emitOsc52(text);
    copied = copied || osc52Copied;
  }

  if (!copied) {
    throw new Error("Failed to copy to clipboard");
  }

  return verified;
}
