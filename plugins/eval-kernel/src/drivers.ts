/**
 * The programs each kernel runs. A cell arrives as one JSON line on fd 3 and its result leaves the
 * same way, so whatever the cell prints (or its child processes print) can never be taken for the
 * protocol. After a cell the driver writes an end marker to stdout and stderr; the host reads
 * those streams up to the marker.
 *
 * Neither source contains a backtick or a dollar-brace, so both are safe inside String.raw.
 */

/** Written to stdout and stderr after every cell; `<id>` is the cell's id. */
export const MARK = "\u0000SYPI-END:";

export const PYTHON_DRIVER = String.raw`
import sys, os, io, json, ast, base64, signal, time, traceback, linecache, threading

# The command tool takes only canonical paths; merged-usr Linux links /bin to usr/bin.
_SH = os.path.realpath("/bin/sh")

_rd = os.fdopen(3, "r", encoding="utf-8", newline="\n")
_wr = os.fdopen(os.dup(3), "w", encoding="utf-8", newline="\n")
_PNG = b"\x89PNG\r\n\x1a\n"
_ns = {"__name__": "__main__"}
_shown = []
_lim = {"rows": 50, "cols": 20}


def _emit(obj):
    _wr.write(json.dumps(obj) + "\n")
    _wr.flush()


def _image(data):
    return {"kind": "image", "data": base64.b64encode(data).decode("ascii")}


def _table(columns, rows, total):
    cols = [str(c) for c in columns][: _lim["cols"]]
    body = [["" if v is None else str(v) for v in list(r)[: _lim["cols"]]] for r in rows]
    return {"kind": "table", "columns": cols, "rows": body, "total": total}


def _convert(o, repl):
    if o is None:
        return {"kind": "text", "text": "None"} if repl else None
    if isinstance(o, (bytes, bytearray)) and bytes(o[:8]) == _PNG:
        return _image(bytes(o))
    if hasattr(o, "savefig"):
        buf = io.BytesIO()
        o.savefig(buf, format="png", bbox_inches="tight")
        return _image(buf.getvalue())
    if hasattr(o, "_repr_png_"):
        data = o._repr_png_()
        if data:
            return _image(data if isinstance(data, bytes) else base64.b64decode(data))
    if hasattr(o, "to_dict") and hasattr(o, "columns") and hasattr(o, "head"):
        head = o.head(_lim["rows"])
        return _table(list(head.columns), head.values.tolist(), len(o))
    if isinstance(o, (list, tuple)) and o and all(isinstance(r, dict) for r in o):
        part = o[: _lim["rows"]]
        cols = list(dict.fromkeys(k for r in part for k in r))
        return _table(cols, [[r.get(c) for c in cols] for r in part], len(o))
    if isinstance(o, (list, tuple)) and o and all(isinstance(r, (list, tuple)) for r in o):
        part = o[: _lim["rows"]]
        width = max(len(r) for r in part)
        return _table(range(width), [list(r) + [None] * (width - len(r)) for r in part], len(o))
    if isinstance(o, str):
        return {"kind": "text", "text": repr(o) if repl else o}
    if isinstance(o, (int, float, bool)):
        return {"kind": "text", "text": repr(o)}
    if isinstance(o, (dict, list, tuple)):
        try:
            return {"kind": "text", "text": json.dumps(o, indent=2, ensure_ascii=False)}
        except (TypeError, ValueError):
            pass
    return {"kind": "text", "text": repr(o)}


def _show(o, repl):
    item = _convert(o, repl)
    if item is not None:
        _shown.append(item)


def display(*objects):
    for o in objects:
        _show(o, False)


_ns["display"] = display

_open = set()
_serial = [0]
_gate = threading.Lock()


class BridgeError(RuntimeError):
    pass


def _call(op, args):
    # The cell waits here while the host runs the call; replies carry the call's number.
    if op not in _open:
        raise BridgeError(op + " is off: bridges are enabled in the Code kernels package settings")
    with _gate:
        _serial[0] += 1
        n = _serial[0]
        _emit({"call": n, "op": op, "args": args})
        while True:
            line = _rd.readline()
            if not line:
                raise BridgeError("the kernel channel closed")
            msg = json.loads(line)
            if msg.get("reply") == n:
                break
    if not msg["ok"]:
        raise BridgeError(msg["error"])
    return msg["value"]


class _Tools:
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return self[name]

    def __getitem__(self, name):
        def run(arguments=None, **kw):
            return _call("tool", {"name": name, "arguments": {**(arguments or {}), **kw}})
        return run


def agent(prompt, role=None):
    return _call("agent", {"prompt": prompt, "role": role})


def workpool(tasks, concurrency=None, role=None):
    return _call("workpool", {"tasks": list(tasks), "concurrency": concurrency, "role": role})


def judge(question, subject, role=None):
    return _call("judge", {"question": question, "subject": subject, "role": role})


def judge_batch(items, role=None):
    return _call("judge_batch", {"items": list(items), "role": role})


def completion(prompt, role=None, max_tokens=None):
    return _call("completion", {"prompt": prompt, "role": role, "maxTokens": max_tokens})


def _tool(name, **arguments):
    return _call("tool", {"name": name, "arguments": arguments})


def sh(command, timeout=None):
    # Same call as tool.command: the grant and approval of the session's command tool apply.
    return _tool("command", executable=_SH, argv=["-c", command], cwd=".", why="cell sh()", background=None, interactive=None, timeoutSeconds=timeout, nonInteractive=None)


def read(path, offset=0, limit=None):
    # offset and limit are bytes, like the read tool's range.
    window = None if offset == 0 and limit is None else {"offset": offset, "length": limit or 65536}
    return _tool("read", path=path, range=window)


def write(path, content, revision=None):
    # Creates the file; pass the current revision (from read) to replace one.
    return _tool("write", path=path, mode="create" if revision is None else "replace", expectedRevision=revision or "target-absent", content=content)


def output(job, stream=None):
    return _tool("read", path="@jobs/" + str(job) + ("/streams/" + stream if stream else ""), range=None)


def wait(jobs=None, timeout=None, until=None):
    return _tool("wait", jobs=None if jobs is None else list(jobs), timeoutSeconds=timeout, until=until)


_ns.update(tool=_Tools(), sh=sh, read=read, write=write, output=output, wait=wait, agent=agent, workpool=workpool, judge=judge, judge_batch=judge_batch, completion=completion, BridgeError=BridgeError)


def _figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    for n in plt.get_fignums():
        buf = io.BytesIO()
        plt.figure(n).savefig(buf, format="png", bbox_inches="tight")
        _shown.append(_image(buf.getvalue()))
    plt.close("all")


def _run(code):
    tree = ast.parse(code, "<cell>", "exec")
    last = None
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        last = ast.Expression(tree.body.pop().value)
    exec(compile(tree, "<cell>", "exec"), _ns)
    if last is not None:
        _show(eval(compile(last, "<cell>", "eval"), _ns), True)


def _format(e):
    tb = e.__traceback__
    while tb is not None and tb.tb_frame.f_code.co_filename != "<cell>":
        tb = tb.tb_next
    return "".join(traceback.format_exception(type(e), e, tb))


def _watch():
    # A cell that never reads the channel must still end with the plugin that started it.
    parent = os.getppid()
    while True:
        time.sleep(2)
        if os.getppid() != parent:
            os._exit(0)


threading.Thread(target=_watch, daemon=True).start()
signal.signal(signal.SIGINT, signal.SIG_IGN)
_emit({"ready": True, "version": sys.version.split()[0]})
while True:
    line = _rd.readline()
    if not line:
        break
    msg = json.loads(line)
    _lim["rows"], _lim["cols"] = msg["maxRows"], msg["maxCols"]
    _shown.clear()
    _open.clear()
    _open.update(msg.get("bridges", []))
    code = msg["code"]
    linecache.cache["<cell>"] = (len(code), None, code.splitlines(True), "<cell>")
    started = time.time()
    error = ""
    signal.signal(signal.SIGINT, signal.default_int_handler)
    try:
        _run(code)
        _figures()
    except BaseException as e:
        error = _format(e)
    finally:
        signal.signal(signal.SIGINT, signal.SIG_IGN)
    for stream in (sys.stdout, sys.stderr, sys.__stdout__, sys.__stderr__):
        try:
            stream.flush()
        except Exception:
            pass
    mark = "\x00SYPI-END:%s\n" % msg["id"]
    sys.__stdout__.write(mark)
    sys.__stdout__.flush()
    sys.__stderr__.write(mark)
    sys.__stderr__.flush()
    _emit({"id": msg["id"], "error": error, "displays": list(_shown), "ms": int((time.time() - started) * 1000)})
`;

export const NODE_DRIVER = String.raw`
const net = require("net");
const vm = require("vm");
const util = require("util");
const { createRequire } = require("module");
// The command tool takes only canonical paths; merged-usr Linux links /bin to usr/bin.
const SH = require("fs").realpathSync("/bin/sh");
const sock = new net.Socket({ fd: 3, readable: true, writable: true });
sock.setEncoding("utf8");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const lim = { rows: 50, cols: 20 };
let shown = [];
const emit = (o) => sock.write(JSON.stringify(o) + "\n");
const plain = (o) => Object.prototype.toString.call(o) === "[object Object]";
const inspect = (o) => util.inspect(o, { depth: 6, maxArrayLength: 100, breakLength: 100 });
const cell = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const table = (columns, rows, total) => ({
  kind: "table",
  columns: columns.map(String).slice(0, lim.cols),
  rows: rows.map((r) => r.slice(0, lim.cols).map(cell)),
  total,
});

function convert(o, repl) {
  if (o === undefined) return undefined;
  if (o === null) return { kind: "text", text: "null" };
  if (ArrayBuffer.isView(o)) {
    const bytes = Buffer.from(o.buffer, o.byteOffset, o.byteLength);
    if (bytes.subarray(0, 8).equals(PNG)) return { kind: "image", data: bytes.toString("base64") };
  }
  if (Array.isArray(o) && o.length > 0 && o.every(plain)) {
    const part = o.slice(0, lim.rows);
    const cols = [...new Set(part.flatMap((r) => Object.keys(r)))];
    return table(cols, part.map((r) => cols.map((c) => r[c])), o.length);
  }
  if (Array.isArray(o) && o.length > 0 && o.every((r) => Array.isArray(r))) {
    const part = o.slice(0, lim.rows);
    const width = Math.max(...part.map((r) => r.length));
    return table([...Array(width).keys()], part.map((r) => Array.from({ length: width }, (_, i) => r[i])), o.length);
  }
  if (typeof o === "string") return { kind: "text", text: repl ? inspect(o) : o };
  if (typeof o === "number" || typeof o === "boolean" || Array.isArray(o) || plain(o)) {
    try {
      const text = JSON.stringify(o, null, 2);
      if (text !== undefined) return { kind: "text", text };
    } catch {
      // JSON cannot hold a cycle or a BigInt; inspect() below prints those.
    }
  }
  return { kind: "text", text: inspect(o) };
}
function show(o, repl) {
  const item = convert(o, repl);
  if (item !== undefined) shown.push(item);
}
function display(...objects) {
  for (const o of objects) show(o, false);
}

const open = new Set();
const waiting = new Map();
let serial = 0;
class BridgeError extends Error {}
function call(op, args) {
  // The cell awaits this while the host runs the call; replies carry the call's number.
  if (!open.has(op)) return Promise.reject(new BridgeError(op + " is off: bridges are enabled in the Code kernels package settings"));
  const n = ++serial;
  return new Promise((resolve, reject) => {
    waiting.set(n, { resolve, reject });
    emit({ call: n, op, args });
  });
}
const tool = new Proxy({}, {
  get: (_, name) => (typeof name !== "string" || name === "then" ? undefined : (args) => call("tool", { name, arguments: args || {} })),
});
const runTool = (name, arguments_) => call("tool", { name, arguments: arguments_ });
const bridges = {
  tool,
  // Same calls as tool.command, read, write and wait; offset and limit are bytes.
  sh: (command, opts = {}) =>
    runTool("command", { executable: SH, argv: ["-c", command], cwd: ".", why: "cell sh()", background: null, interactive: null, timeoutSeconds: opts.timeout ?? null, nonInteractive: null }),
  read: (path, opts = {}) => {
    const { offset = 0, limit } = opts;
    return runTool("read", { path, range: offset === 0 && limit === undefined ? null : { offset, length: limit ?? 65536 } });
  },
  write: (path, content, opts = {}) =>
    runTool("write", { path, mode: opts.revision ? "replace" : "create", expectedRevision: opts.revision || "target-absent", content }),
  output: (job, opts = {}) => runTool("read", { path: "@jobs/" + job + (opts.stream ? "/streams/" + opts.stream : ""), range: null }),
  wait: (opts = {}) => runTool("wait", { jobs: opts.jobs ?? null, timeoutSeconds: opts.timeout ?? null, until: opts.until ?? null }),
  BridgeError,
  agent: (prompt, opts = {}) => call("agent", { prompt, role: opts.role }),
  workpool: (tasks, opts = {}) => call("workpool", { tasks, concurrency: opts.concurrency, role: opts.role }),
  judge: (question, subject, opts = {}) => call("judge", { question, subject, role: opts.role }),
  judge_batch: (items, opts = {}) => call("judge_batch", { items, role: opts.role }),
  completion: (prompt, opts = {}) => call("completion", { prompt, role: opts.role, maxTokens: opts.maxTokens }),
};
const context = vm.createContext({
  ...bridges,
  console, process, Buffer, display, fetch, structuredClone, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
  setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, queueMicrotask,
  require: createRequire(process.cwd() + "/"),
});
const lost = (e) => process.stderr.write(String((e && e.stack) || e) + "\n");
process.on("unhandledRejection", lost);
process.on("uncaughtException", lost);

function format(e) {
  const text = e instanceof Error ? e.stack || String(e) : inspect(e);
  const lines = text.split("\n").filter((l) => !/^\s+at .*(\[eval\]|node:|evalmachine)/.test(l));
  return lines.join("\n");
}
async function run(code) {
  let value = new vm.Script(code, { filename: "<cell>" }).runInContext(context);
  if (value && typeof value.then === "function") value = await value;
  show(value, true);
}

let buffer = "";
sock.on("data", (chunk) => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    const msg = JSON.parse(line);
    if (msg.reply === undefined) {
      queue = queue.then(() => handle(msg));
      continue;
    }
    const pending = waiting.get(msg.reply);
    waiting.delete(msg.reply);
    if (pending) msg.ok ? pending.resolve(msg.value) : pending.reject(new BridgeError(msg.error));
  }
});
let queue = Promise.resolve();
const flush = (stream, text) => new Promise((done) => stream.write(text, () => done()));
async function handle(msg) {
  lim.rows = msg.maxRows;
  lim.cols = msg.maxCols;
  shown = [];
  open.clear();
  for (const op of msg.bridges || []) open.add(op);
  const started = Date.now();
  let error = "";
  try {
    await run(msg.code);
  } catch (e) {
    error = format(e);
  }
  const mark = "\u0000SYPI-END:" + msg.id + "\n";
  await flush(process.stdout, mark);
  await flush(process.stderr, mark);
  emit({ id: msg.id, error, displays: shown, ms: Date.now() - started });
}
sock.on("end", () => process.exit(0));
sock.on("close", () => process.exit(0));
sock.on("error", () => process.exit(0));
const parent = process.ppid;
setInterval(() => process.ppid !== parent && process.exit(0), 2000).unref();
emit({ ready: true, version: process.versions.node });
`;
