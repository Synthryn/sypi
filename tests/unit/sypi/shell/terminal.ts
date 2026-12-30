import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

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

/**
 * What `app`, a module run from apps/sypi with `argument` as JSON in `process.argv[1]`, writes to the
 * real terminal it is given. SyTUI refuses a split footer on anything else.
 */
export async function bytesInTerminal(app: string, argument: unknown): Promise<string> {
  const child = spawn(
    "python3",
    ["-c", PTY, process.execPath, "--input-type=module", "-e", app, JSON.stringify(argument)],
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
