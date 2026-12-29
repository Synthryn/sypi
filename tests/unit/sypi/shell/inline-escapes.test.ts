import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** The inline shell's two outputs: a text node written to scrollback and one drawn in the footer. */
const APP = `
import { createElement as h } from "react";
import { run, Scrollback } from "@synthryn/sytui";
const hostile = JSON.parse(process.argv[1]);
const written = h(Scrollback, { items: ["ABOVE " + hostile] }, (text, at) => h("span", { key: at }, text));
const committed = Promise.withResolvers();
const handle = run(h("div", null, written, h("span", null, "BELOW " + hostile)), {
  onCommitted: () => committed.resolve(),
  advanced: { screenMode: "split-footer", footerHeight: "auto" },
});
await committed.promise;
await handle.whenIdle();
handle.exit();
await handle.waitUntilExit();
`;

// The writer refuses a split footer on anything but a terminal, so the app gets a real one.
const PTY = `
import fcntl, os, pty, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 200, 0, 0))
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    try:
        data = os.read(fd, 65536)
    except OSError:
        break
    if not data:
        break
    sys.stdout.buffer.write(data)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

async function bytesWritten(text: string): Promise<string> {
  const child = spawn(
    "python3",
    ["-c", PTY, process.execPath, "--input-type=module", "-e", APP, JSON.stringify(text)],
    {
      cwd: fileURLToPath(new URL("../../../../apps/sypi", import.meta.url)),
      env: { PATH: process.env["PATH"], TERM: "xterm-256color" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(out);
  return out;
}

it.skipIf(process.platform === "win32")(
  "writes no escape sequence or carriage return of a text node to the terminal inline",
  async () => {
    const bytes = await bytesWritten(
      "\u001b]52;c;aGk=\u0007\u001b[31;5mX\u001b]0;owned\u0007 KEEP\rGONE",
    );
    // The control: both outputs reached the terminal.
    for (const word of ["ABOVE ", "BELOW "]) expect(bytes).toContain(word);
    for (const sequence of ["\u001b]52", "\u001b]0;owned", "\u001b[31;5m", "KEEP\r"])
      expect(bytes).not.toContain(sequence);
  },
);
