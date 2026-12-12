#!/usr/bin/env python3
"""E2E terminal driver: runs a command in a real PTY that answers like a Kitty-class terminal and keeps
the live screen in a pyte model. Node talks to it with JSON lines.

In : {"id": n, "cmd": name, ...args}        Out: {"id": n, "ok": true, "result": ...} | {"id": n, "ok": false, "error": ...}
Unsolicited out: {"event": "spawn", "pid"} | {"event": "exit", "code", "signal"}.

Commands: send{data} resize{cols,rows} screen{cells?} find{pattern,flags,regex,region,all} seen{pattern,...,since}
          mark state tail{bytes} shot{path} signal{name,group} kill

Mirror mode (`--mirror --control SOCK`, run inside a real terminal window): the command's output is also written to
this process's own terminal (so the window shows exactly what the client drew), terminal probes are answered by that
terminal instead of here (Kitty graphics commands are withheld from it with `--cells-only`, so the client stays on the cell route and the window shows the same cells), its input is forwarded to the command, its size is followed, and the JSON lines go over the
unix socket SOCK instead of stdin/stdout.

usage: driver.py [--mirror --control SOCK] [--cols N] [--rows N] [--cell-w PX] [--cell-h PX] [--cells-only] [--cwd DIR] [--env K=V ...] -- cmd args...
"""
import argparse, base64, fcntl, io, json, os, pty, re, select, signal, socket, struct, sys, termios, time, tty

import pyte

parser = argparse.ArgumentParser()
parser.add_argument("--cols", type=int, default=150)
parser.add_argument("--rows", type=int, default=44)
parser.add_argument("--cell-w", type=int, default=10)
parser.add_argument("--cell-h", type=int, default=22)
parser.add_argument("--cells-only", action="store_true", help="stay silent to Kitty graphics queries (cell fallback route)")
parser.add_argument("--mirror", action="store_true", help="run inside a real terminal window and mirror the command's output to it")
parser.add_argument("--control", help="unix socket path for the JSON lines (mirror mode)")
parser.add_argument("--cwd", default=os.getcwd())
parser.add_argument("--env", action="append", default=[])
parser.add_argument("command", nargs=argparse.REMAINDER)
opt = parser.parse_args()
command = opt.command[1:] if opt.command[:1] == ["--"] else opt.command
cols, rows = opt.cols, opt.rows


def now():
    return time.time() * 1000


ctl_in, ctl_out = sys.stdin.fileno(), sys.stdout
if opt.mirror:
    # The control connection first (the harness connects once the window is up), then the real terminal in raw mode.
    # The harness connects as soon as the path exists, and bind creates it before listen: bind a private
    # name and move it into place once it accepts, or an early connect is refused.
    server = socket.socket(socket.AF_UNIX)
    server.bind(opt.control + ".bind")
    server.listen(1)
    os.rename(opt.control + ".bind", opt.control)
    server.settimeout(60)
    conn, _ = server.accept()
    ctl_in, ctl_out = conn.fileno(), conn.makefile("w")
    tty.setraw(0)


def emit(**message):
    try:
        ctl_out.write(json.dumps(message) + "\n")
        ctl_out.flush()
    except BrokenPipeError:  # the harness hung up first (it is closing the session)
        pass


def set_size(fd):
    global cols, rows
    if opt.mirror:  # the terminal window's size, pixels included
        rows, cols, xpix, ypix = struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8))
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, xpix, ypix))
        return
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, cols * opt.cell_w, rows * opt.cell_h))


pid, fd = pty.fork()
if pid == 0:
    os.chdir(opt.cwd)
    if opt.mirror:  # the window's own identity (TERM, TERMINFO, KITTY_*), nothing else of the launcher's environment
        keep = {k: v for k, v in os.environ.items() if k in ("PATH", "TERM", "TERMINFO", "COLORTERM", "TERM_PROGRAM") or k.startswith("KITTY_")}
        os.environ.clear()
        os.environ.update(keep)
    else:
        os.environ["TERM"] = "xterm-kitty"
        os.environ["COLORTERM"] = "truecolor"
    for name in ("NO_COLOR", "CI", "FORCE_COLOR"):
        os.environ.pop(name, None)
    for pair in opt.env:
        key, _, value = pair.partition("=")
        os.environ[key] = value
    os.execvp(command[0], command)
set_size(fd)
winch = False
if opt.mirror:
    def on_winch(*_):
        global winch
        winch = True

    signal.signal(signal.SIGWINCH, on_winch)
emit(event="spawn", pid=pid)

screen = pyte.Screen(cols, rows)
stream = pyte.ByteStream(screen)

# Terminal probes the app sends at startup. Same answers as scripts/perf/pty-host.py.
QUERY = re.compile(rb"\x1b\[([?>=]?)([0-9;]*)(\$?)([a-zA-Z])")
KITTY = re.compile(rb"\x1b_G([^\x1b]*)\x1b\\")
OSCQ = re.compile(rb"\x1b\](\d+);([^\x07\x1b]*)(\x07|\x1b\\)")
APC = re.compile(rb"\x1b_[^\x1b]*\x1b\\")
TOKEN = re.compile(QUERY.pattern + b"|" + KITTY.pattern + b"|" + OSCQ.pattern + b"|" + APC.pattern)
MOUSE = re.compile(rb"\x1b\[\?(100[0-6]|1015)([hl])")
SYNC = re.compile(rb"\x1b\[\?2026([hl])")
images = set()
mouse_modes = set()
in_sync = False


GRAPHICS_APC = re.compile(rb"\x1b_G[^\x1b]*\x1b\\")
withheld = b""


def to_terminal(data):
    """Passes output to the real terminal; with --cells-only Kitty graphics commands never reach it."""
    global withheld
    if not opt.cells_only:
        os.write(1, data)
        return
    data = withheld + data
    # An unfinished (or just started) graphics command waits for the next chunk.
    start = data.rfind(b"\x1b_G")
    if start >= 0 and b"\x1b\\" not in data[start:]:
        data, withheld = data[:start], data[start:]
    elif data.endswith(b"\x1b_"):
        data, withheld = data[:-2], data[-2:]
    elif data.endswith(b"\x1b"):
        data, withheld = data[:-1], data[-1:]
    else:
        withheld = b""
    if data:
        os.write(1, GRAPHICS_APC.sub(b"", data))


def reply(data):
    if opt.mirror:  # the real terminal answers
        return
    try:
        os.write(fd, data)
    except OSError:
        pass


def answer_csi(prefix, params, dollar, final):
    if final == b"t" and params == b"14":
        reply(b"\x1b[4;%d;%dt" % (rows * opt.cell_h, cols * opt.cell_w))
    elif final == b"t" and params == b"16":
        reply(b"\x1b[6;%d;%dt" % (opt.cell_h, opt.cell_w))
    elif final == b"c" and prefix == b"" and params in (b"", b"0"):
        reply(b"\x1b[?62;22c")
    elif final == b"p" and dollar == b"$" and prefix == b"?":
        reply(b"\x1b[?%s;2$y" % params)
    elif final == b"u" and prefix == b"?":
        reply(b"\x1b[?0u")
    elif final == b"n" and params == b"6":
        reply(b"\x1b[%d;%dR" % (screen.cursor.y + 1, screen.cursor.x + 1))


def answer_graphics(control):
    if opt.cells_only:
        return
    pairs = dict(kv.split(b"=", 1) for kv in control.split(b";", 1)[0].split(b",") if b"=" in kv)
    action, image, quiet = pairs.get(b"a", b"t"), pairs.get(b"i"), pairs.get(b"q", b"0")
    if action == b"d":
        # Lowercase targets drop placements only; uppercase also frees the image data.
        # Only id/all targets change what this driver can answer; the client uses just these.
        target = pairs.get(b"d", b"a")
        if target == b"I" and image is not None:
            images.discard(image)
        elif target == b"A":
            images.clear()
        return
    if image is None:
        return
    ident = b"i=" + image + (b",p=" + pairs[b"p"] if b"p" in pairs and action != b"q" else b"")
    if action == b"f":
        ident = b"i=" + image + b",r=" + pairs.get(b"r", b"1")
    if action == b"p" and image not in images:
        if quiet != b"2":
            reply(b"\x1b_G" + ident + b";ENOENT:Image not found\x1b\\")
        return
    if action in (b"t", b"T"):
        images.add(image)
    if action in (b"q", b"t", b"T", b"p", b"f") and quiet == b"0":
        reply(b"\x1b_G" + ident + b";OK\x1b\\")


carry = b""


def ingest(data):
    """Feeds output to the screen, answering each probe with the screen as of that point in the stream."""
    global carry, in_sync, out_total
    out_total += len(data)
    data = carry + data
    carry = b""
    for m in MOUSE.finditer(data):
        (mouse_modes.add if m.group(2) == b"h" else mouse_modes.discard)(m.group(1))
    for m in SYNC.finditer(data):
        in_sync = m.group(1) == b"h"
    # An unfinished APC/OSC or CSI at the end waits for the next chunk.
    cut = max(data.rfind(b"\x1b_"), data.rfind(b"\x1b]"))
    if cut >= 0 and not re.search(rb"\x1b\\|\x07", data[cut:]):
        data, carry = data[:cut], data[cut:]
    csi = data.rfind(b"\x1b[")
    if csi >= 0 and re.fullmatch(rb"\x1b\[[0-9;?>=$]*", data[csi:]):
        data, carry = data[:csi], data[csi:] + carry
    elif data.endswith(b"\x1b"):  # a read can end between ESC and "[": the mode scan above never sees that sequence whole
        data, carry = data[:-1], b"\x1b" + carry
    pos = 0
    for m in TOKEN.finditer(data):
        text = m.group(0)
        stream.feed(data[pos:m.start()])
        pos = m.end()
        if text.startswith(b"\x1b_G"):
            answer_graphics(text[3:-2])
        elif text.startswith(b"\x1b_"):
            pass  # other APC: swallowed, as a terminal would
        elif text.startswith(b"\x1b]"):
            if text.endswith(b"?\x07") or text.endswith(b"?\x1b\\"):
                reply(b"\x1b]%s;rgb:1e1e/1e1e/2e2e\x1b\\" % m.group(0)[2:].split(b";", 1)[0])
            stream.feed(text)
        else:
            # pyte has no "CSI = ... u" (keyboard flags): fed to it, the parameters print as text.
            if not text.startswith(b"\x1b[="):
                stream.feed(text)
            mm = QUERY.match(text)
            answer_csi(*mm.groups())
    stream.feed(data[pos:])


# ---- screen access ---------------------------------------------------------------------------

def row_text(y):
    line = screen.buffer[y]
    return "".join(line[x].data for x in range(screen.columns)).rstrip()


def row_map(y):
    """The row's text plus, for each character, the first cell column it occupies and its cell width."""
    line = screen.buffer[y]
    text, cells = [], []
    x = 0
    while x < screen.columns:
        data = line[x].data
        width = 1
        while x + width < screen.columns and line[x + width].data == "" and data != "":
            width += 1
        for i, ch in enumerate(data or " "):
            text.append(ch)
            cells.append((x, width))
        x += width
    return "".join(text), cells


def attrs(ch):
    out = ""
    for flag, mark in ((ch.bold, "b"), (ch.italics, "i"), (ch.underscore, "u"), (ch.reverse, "r"), (ch.strikethrough, "s")):
        if flag:
            out += mark
    return out


def cell_runs(y):
    """Row as runs of identical style: [x, length, fg, bg, attrs, text]."""
    line = screen.buffer[y]
    runs = []
    for x in range(screen.columns):
        c = line[x]
        key = (c.fg, c.bg, attrs(c))
        if runs and runs[-1][0] == key:
            runs[-1][1] += 1
            runs[-1][2].append(c.data)
        else:
            runs.append([key, 1, [c.data], x])
    return [[r[3], r[1], r[0][0], r[0][1], r[0][2], "".join(r[2])] for r in runs]


def snapshot_rows():
    return [row_text(y) for y in range(screen.lines)]


history = []  # (seq, time, rows)
seq = 0
dirty = False
dirty_since = 0.0
raw_tail = b""
out_total = 0  # bytes the client has ever written: a resize is handled once this moves past its reply


looks = None  # every cell's colours and attributes in the last snapshot


def snapshot():
    """A new seq for any visible change: a highlight that moves over unchanged text is a new frame too."""
    global seq, dirty, looks
    rows_now = snapshot_rows()
    looks_now = [
        [(c.fg, c.bg, attrs(c)) for c in (screen.buffer[y][x] for x in range(screen.columns))]
        for y in range(screen.lines)
    ]
    dirty = False
    if not history or history[-1][2] != rows_now or looks != looks_now:
        seq += 1
        history.append((seq, now(), rows_now))
        del history[:-400]
    looks = looks_now


def compile_pattern(c):
    flags = re.I if "i" in c.get("flags", "") else 0
    return re.compile(c["pattern"] if c.get("regex") else re.escape(c["pattern"]), flags)


def region_rows(c):
    region = c.get("region") or {}
    top, bottom = region.get("top", 0), region.get("bottom", screen.lines)
    left, right = region.get("left", 0), region.get("right", screen.columns)
    return top, min(bottom, screen.lines), left, right


def find(c):
    pat = compile_pattern(c)
    top, bottom, left, right = region_rows(c)
    found = []
    for y in range(top, bottom):
        text, cells = row_map(y)
        for m in pat.finditer(text):
            if m.start() == m.end():
                continue
            x0 = cells[m.start()][0]
            x1 = cells[m.end() - 1][0] + cells[m.end() - 1][1]
            if x0 < left or x1 > right:
                continue
            found.append({"row": y, "col": x0, "width": x1 - x0, "text": m.group(0)})
    return found


def seen(c):
    pat = compile_pattern(c)
    for s, t, rows_ in history:
        if s <= c.get("since", 0):
            continue
        if pat.search("\n".join(rows_)):
            return {"seq": s, "t": t}
    return None


def screen_result(c):
    out = {
        "cols": screen.columns, "rows": screen.lines, "seq": seq, "live": dirty,
        "cursor": {"x": screen.cursor.x, "y": screen.cursor.y, "hidden": screen.cursor.hidden},
        "text": snapshot_rows(), "mouse": sorted(m.decode() for m in mouse_modes),
    }
    if c.get("cells"):
        out["cells"] = [cell_runs(y) for y in range(screen.lines)]
    return out


# ---- shot ------------------------------------------------------------------------------------

def shot(path):
    from PIL import Image, ImageDraw, ImageFont
    cw, ch_ = 18, 38
    lib = os.path.expanduser("~/Library/Fonts")

    def font_file(bold):
        for name in ("JetBrainsMonoNLNerdFont-", "JetBrainsMonoNerdFont-"):
            p = os.path.join(lib, name + ("Bold" if bold else "Regular") + ".ttf")
            if os.path.exists(p):
                return p
        return next(p for p in ("/System/Library/Fonts/SFNSMono.ttf", "/System/Library/Fonts/Menlo.ttc") if os.path.exists(p))

    size = int(cw / 0.6)
    while size > 6 and ImageFont.truetype(font_file(False), size).getlength("M") > cw:
        size -= 1
    regular, bold = ImageFont.truetype(font_file(False), size), ImageFont.truetype(font_file(True), size)
    fallback = ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", size)
    named = {"black": "000000", "red": "cc0403", "green": "19cb00", "brown": "cecb00", "yellow": "cecb00",
             "blue": "0d73cc", "magenta": "cb1ed1", "cyan": "0dcdcd", "white": "dddddd", "brightblack": "767676",
             "brightred": "f2201f", "brightgreen": "23fd00", "brightyellow": "fffd00", "brightblue": "1a8fff",
             "brightmagenta": "fd28ff", "brightcyan": "14ffff", "brightwhite": "ffffff"}

    def rgb(v, default):
        if v == "default":
            return default
        h = named.get(v, v)
        try:
            return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
        except ValueError:
            return default

    default_fg, default_bg = (221, 221, 221), (0, 0, 0)
    img = Image.new("RGB", (screen.columns * cw, screen.lines * ch_), default_bg)
    d = ImageDraw.Draw(img)
    ascent, descent = regular.getmetrics()
    base = (ch_ - (ascent + descent)) // 2
    for y in range(screen.lines):
        line = screen.buffer[y]
        for x in range(screen.columns):
            c = line[x]
            bg, fg = (c.fg, c.bg) if c.reverse else (c.bg, c.fg)
            if bg != "default" or c.reverse:
                d.rectangle((x * cw, y * ch_, (x + 1) * cw - 1, (y + 1) * ch_ - 1), fill=rgb(bg, default_fg if c.reverse else default_bg))
        for x in range(screen.columns):
            c = line[x]
            if not c.data or c.data == " ":
                continue
            fg = c.bg if c.reverse else c.fg
            f = bold if c.bold else regular
            if not f.getmask(c.data).getbbox() and c.data.strip():
                f = fallback
            d.text((x * cw, y * ch_ + base), c.data, font=f, fill=rgb(fg, (default_bg if c.reverse else default_fg)))
            if c.underscore:
                d.line((x * cw, (y + 1) * ch_ - 3, (x + 1) * cw - 1, (y + 1) * ch_ - 3), fill=rgb(fg, default_fg), width=2)
    if not screen.cursor.hidden:
        cx, cy = screen.cursor.x, screen.cursor.y
        d.rectangle((cx * cw, cy * ch_, (cx + 1) * cw - 1, (cy + 1) * ch_ - 1), outline=(255, 160, 0), width=2)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    img.save(path)
    return path


# ---- control loop ----------------------------------------------------------------------------

exited = None
child = pid


def group_signal(name, group=True):
    try:
        (os.killpg if group else os.kill)(child, getattr(signal, name))
    except (ProcessLookupError, PermissionError):
        pass


def handle(c):
    global cols, rows
    cmd = c["cmd"]
    if cmd == "send":
        os.write(fd, c["data"].encode())
        return True
    if cmd == "resize" and opt.mirror:
        return True  # the harness resizes the window; SIGWINCH brings the new size here
    if cmd == "resize":
        cols, rows = c["cols"], c["rows"]
        set_size(fd)
        screen.resize(rows, cols)
        group_signal("SIGWINCH")
        return out_total
    if cmd == "screen":
        return screen_result(c)
    if cmd == "find":
        return find(c)
    if cmd == "seen":
        return seen(c)
    if cmd == "mark":
        snapshot()
        return seq
    if cmd == "frames":
        return [{"seq": s, "t": t, "rows": rows_} for s, t, rows_ in history if s > c.get("since", 0)]
    if cmd == "state":
        return {"exited": exited, "pid": child, "seq": seq, "bytes": len(raw_tail), "out": out_total}
    if cmd == "tail":
        return raw_tail[-c.get("bytes", 4000):].decode("utf8", "replace")
    if cmd == "shot":
        return shot(c["path"])
    if cmd == "signal":
        group_signal(c["name"], c.get("group", True))
        return True
    if cmd == "kill":
        group_signal("SIGKILL")
        return True
    raise ValueError(f"unknown command {cmd}")


buffer = b""
stdin_open = True
stdin_fd = ctl_in
tty_open = opt.mirror
while True:
    watch = ([fd] if exited is None else []) + ([stdin_fd] if stdin_open else []) + ([0] if tty_open else [])
    if not watch:
        break
    ready, _, _ = select.select(watch, [], [], 0.005)
    if fd in ready:
        try:
            data = os.read(fd, 1 << 16)
        except OSError:
            data = b""
        if data:
            raw_tail = (raw_tail + data)[-1 << 16:]
            if opt.mirror:
                to_terminal(data)
            ingest(data)
            if not dirty:
                dirty, dirty_since = True, time.monotonic()
    if exited is None:
        done, status = os.waitpid(child, os.WNOHANG)
        if done:
            exited = {
                "code": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
                "signal": signal.Signals(os.WTERMSIG(status)).name if os.WIFSIGNALED(status) else None,
            }
            while select.select([fd], [], [], 0.05)[0]:  # output written just before the exit
                try:
                    data = os.read(fd, 1 << 16)
                except OSError:
                    break
                if not data:
                    break
                raw_tail = (raw_tail + data)[-1 << 16:]
                if opt.mirror:
                    to_terminal(data)
                ingest(data)
            snapshot()
            emit(event="exit", **exited)
    if winch:
        winch = False
        set_size(fd)
        screen.resize(rows, cols)
        group_signal("SIGWINCH")
    if tty_open and 0 in ready:
        typed = os.read(0, 1 << 16)
        if not typed:
            tty_open = False
        elif exited is None:
            os.write(fd, typed)
    # A frame is complete once output pauses (or a synchronized update ends); a flood is cut every 60 ms.
    if dirty and not in_sync and (fd not in ready or time.monotonic() - dirty_since > 0.06):
        snapshot()
    if stdin_fd in ready:
        chunk = os.read(stdin_fd, 1 << 16)
        if not chunk:
            stdin_open = False
            group_signal("SIGKILL")
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            c = json.loads(line)
            try:
                emit(id=c["id"], ok=True, result=handle(c))
            except Exception as error:  # reported to the caller, which names the failing step
                emit(id=c["id"], ok=False, error=f"{type(error).__name__}: {error}")
    if exited is not None and not stdin_open:
        break
