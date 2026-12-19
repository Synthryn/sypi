#!/usr/bin/env python3
"""PTY host for scripts/perf: runs a command in a real PTY that answers like a Kitty-class terminal.

Node drives it over stdio with JSON lines. In: {"send": text} | {"resize": [cols, rows]} | {"kill": true}.
Out: {"e": "spawn", "pid", "t"} | {"e": "out", "t", "b64"} | {"e": "exit", "code", "signal", "t"}.
`t` is epoch milliseconds, the same clock as Node's `Date.now()` (with a fraction).

usage: pty-host.py [--cols N] [--rows N] [--cell-w PX] [--cell-h PX] [--env K=V ...] -- command args...
"""
import argparse, base64, fcntl, json, os, pty, re, select, signal, struct, sys, termios, time

parser = argparse.ArgumentParser()
parser.add_argument("--cols", type=int, default=120)
parser.add_argument("--rows", type=int, default=36)
parser.add_argument("--cell-w", type=int, default=10)
parser.add_argument("--cell-h", type=int, default=22)
parser.add_argument("--silent", action="store_true", help="a legacy terminal: TERM=xterm-256color and no query is answered")
parser.add_argument("--env", action="append", default=[])
parser.add_argument("command", nargs=argparse.REMAINDER)
options = parser.parse_args()
command = options.command[1:] if options.command[:1] == ["--"] else options.command
cols, rows = options.cols, options.rows


def now():
    return time.time() * 1000


def emit(**event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def set_size(fd):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, cols * options.cell_w, rows * options.cell_h))


pid, fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color" if options.silent else "xterm-kitty"
    os.environ["COLORTERM"] = "truecolor"
    # The caller's own terminal must not leak into the client's detection (rex, tmux, ssh, kitty ...).
    for key in list(os.environ):
        if re.match(r"(TERM_PROGRAM|REX_|TMUX|STY$|ZELLIJ|HERDR_|CMUX_|SYTUI_|KITTY_|GHOSTTY_|WEZTERM_|ITERM_|LC_TERMINAL|ALACRITTY|WT_|KONSOLE|VTE_|SSH_|MOSH_)", key):
            del os.environ[key]
    if not options.silent:
        os.environ["KITTY_WINDOW_ID"] = "1"
    os.environ.pop("NO_COLOR", None)
    for pair in options.env:
        key, _, value = pair.partition("=")
        os.environ[key] = value
    os.execvp(command[0], command)
set_size(fd)
emit(e="spawn", pid=pid, t=now())

QUERY = re.compile(rb"\x1b\[([?>=]?)([0-9;]*)(\$?)([a-zA-Z])")
KITTY = re.compile(rb"\x1b_G([^\x1b]*)\x1b\\")
SAVE = re.compile(rb"\x1b([78])")
OSC = re.compile(rb"\x1b\](\d+);([^\x07\x1b]*)(\x07|\x1b\\)")
cursor, saved = [1, 1], [1, 1]
images = set()


def reply(data):
    try:
        os.write(fd, data)
    except OSError:
        pass


def csi(prefix, params, dollar, final):
    global cursor
    if final == b"H" and prefix == b"":
        f = params.split(b";")
        cursor = [int(f[0] or 1), int((f[1] if len(f) > 1 else b"") or 1)]
    elif final == b"t" and params == b"14":
        reply(b"\x1b[4;%d;%dt" % (rows * options.cell_h, cols * options.cell_w))
    elif final == b"t" and params == b"16":
        reply(b"\x1b[6;%d;%dt" % (options.cell_h, options.cell_w))
    elif final == b"c" and prefix == b"" and params in (b"", b"0"):
        reply(b"\x1b[?62;22c")
    elif final == b"p" and dollar == b"$" and prefix == b"?":
        reply(b"\x1b[?%s;2$y" % params)
    elif final == b"u" and prefix == b"?":
        reply(b"\x1b[?0u")
    elif final == b"n" and params == b"6":
        reply(b"\x1b[%d;%dR" % tuple(cursor))


def answer(data):
    global cursor, saved
    found = []
    for pattern, kind in ((QUERY, "csi"), (KITTY, "kitty"), (OSC, "osc"), (SAVE, "save")):
        found.extend((m.start(), kind, m) for m in pattern.finditer(data))
    found.sort(key=lambda item: item[0])
    end = 0
    for _, kind, m in found:
        end = max(end, m.end())
        if kind == "save":
            if m.group(1) == b"7":
                saved = list(cursor)
            else:
                cursor = list(saved)
        elif kind == "kitty":
            pairs = dict(kv.split(b"=", 1) for kv in m.group(1).split(b";", 1)[0].split(b",") if b"=" in kv)
            action, image, quiet = pairs.get(b"a", b"t"), pairs.get(b"i"), pairs.get(b"q", b"0")
            if image is None or action == b"d":
                continue
            ident = b"i=" + image + (b",p=" + pairs[b"p"] if b"p" in pairs and action != b"q" else b"")
            if action == b"f":  # a frame edit is answered under its frame number
                ident = b"i=" + image + b",r=" + pairs.get(b"r", b"1")
            if action == b"p" and image not in images:
                if quiet != b"2":
                    reply(b"\x1b_G" + ident + b";ENOENT:Image not found\x1b\\")
                continue
            if action in (b"t", b"T"):
                images.add(image)
            if action in (b"q", b"t", b"T", b"p", b"f") and quiet == b"0":
                reply(b"\x1b_G" + ident + b";OK\x1b\\")
        elif kind == "osc":
            if m.group(2).endswith(b"?"):
                reply(b"\x1b]%s;rgb:1e1e/1e1e/2e2e\x1b\\" % m.group(1))
        else:
            csi(*m.groups())
    rest = data[end:]
    apc = rest.rfind(b"\x1b_")
    return rest[apc:] if apc >= 0 and b"\x1b\\" not in rest[apc:] else rest[-64:]


pending = b""
stdin_open = True
buffer = b""
# A graceful stop, as a user's quit would be, so the client flushes its compile cache and the
# next "warm" start measures what a user sees; SIGKILL only if it has not exited in 3 s.
def stop(child):
    os.kill(child, signal.SIGTERM)
    return time.monotonic() + 3.0


kill_at = None
while True:
    watch = [fd] + ([sys.stdin.fileno()] if stdin_open else [])
    ready, _, _ = select.select(watch, [], [], 0.05)
    if fd in ready:
        try:
            data = os.read(fd, 1 << 16)
        except OSError:
            data = b""
        if not data:
            break
        emit(e="out", t=now(), b64=base64.b64encode(data).decode())
        if not options.silent:
            pending = answer(pending + data)
    if sys.stdin.fileno() in ready:
        chunk = os.read(sys.stdin.fileno(), 1 << 16)
        if not chunk:
            stdin_open = False
            kill_at = stop(pid)
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            command_ = json.loads(line)
            if "send" in command_:
                os.write(fd, command_["send"].encode())
            elif "resize" in command_:
                cols, rows = command_["resize"]
                set_size(fd)
                os.kill(pid, signal.SIGWINCH)
            elif command_.get("kill"):
                kill_at = stop(pid)
    if kill_at is not None and time.monotonic() > kill_at:
        os.kill(pid, signal.SIGKILL)
        kill_at = None
    done, status = os.waitpid(pid, os.WNOHANG)
    if done:
        pid = 0
        break
if pid:
    _, status = os.waitpid(pid, 0)
code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else None
sig = signal.Signals(os.WTERMSIG(status)).name if os.WIFSIGNALED(status) else None
emit(e="exit", code=code, signal=sig, t=now())
