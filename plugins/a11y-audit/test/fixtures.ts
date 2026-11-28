/**
 * A fake browser: records its arguments, listens like the real one for DevTools (a WebSocket whose address
 * it writes into the profile folder), and answers the evaluate call with the canned page result in
 * `<log>.result` (its "HREF" becomes the address last navigated to). `<log>.fail` makes it exit,
 * `<log>.slow` makes it never answer, `<log>.moves` sends the page to that address.
 */
export const ENGINE = (log: string) => `#!${process.execPath}
const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
const LOG = ${JSON.stringify(log)};
fs.appendFileSync(LOG, JSON.stringify(args) + "\\n");
if (fs.existsSync(LOG + ".fail")) { console.error("boom: no display"); process.exit(3); }
let url = "about:blank";
const frame = (text) => {
  const body = Buffer.from(text);
  const head = body.length < 126 ? Buffer.from([0x81, body.length])
    : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
    : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([body.length >>> 24, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255])]);
  return Buffer.concat([head, body]);
};
const unframe = (buf) => {
  if (buf.length < 2) return null;
  let length = buf[1] & 127, at = 2;
  if (length === 126) { length = buf.readUInt16BE(2); at = 4; }
  if (buf.length < at + 4 + length) return null;
  const mask = buf.subarray(at, at + 4);
  const data = Buffer.from(buf.subarray(at + 4, at + 4 + length));
  for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return { text: data.toString("utf8"), used: at + 4 + length, opcode: buf[0] & 15 };
};
const server = http.createServer();
server.on("upgrade", (req, socket) => {
  const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  let buffer = Buffer.alloc(0);
  const send = (value) => socket.write(frame(JSON.stringify(value)));
  const handle = (message) => {
    const { id, method, params, sessionId } = message;
    fs.appendFileSync(LOG + ".calls", JSON.stringify({ method, params }) + "\\n");
    if (method === "Target.createTarget") send({ id, result: { targetId: "t1" } });
    else if (method === "Target.attachToTarget") send({ id, result: { sessionId: "s1" } });
    else if (method === "Page.navigate") {
      url = params.url;
      if (url.includes("refused.test")) return send({ id, result: { errorText: "net::ERR_CONNECTION_REFUSED" } });
      send({ id, result: { frameId: "f1" } });
      send({ method: "Page.loadEventFired", params: {}, sessionId });
    } else if (method === "Runtime.evaluate") {
      if (fs.existsSync(LOG + ".slow")) return;
      const moved = fs.existsSync(LOG + ".moves") ? fs.readFileSync(LOG + ".moves", "utf8") : url;
      const value = fs.readFileSync(LOG + ".result", "utf8").replace("HREF", moved);
      send({ id, result: { result: { type: "string", value } } });
    } else send({ id, result: {} });
  };
  socket.on("data", (data) => {
    buffer = Buffer.concat([buffer, data]);
    for (let next = unframe(buffer); next; next = unframe(buffer)) {
      buffer = buffer.subarray(next.used);
      if (next.opcode === 1) handle(JSON.parse(next.text));
    }
  });
  socket.on("error", () => {});
});
server.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(flag("--user-data-dir") + "/DevToolsActivePort", server.address().port + "\\n/devtools/browser/fake\\n");
});
setInterval(() => {}, 1000);
`;

/** A page result as the page code would report it: findings keyed by rule id. */
export interface Planted {
  readonly title?: string;
  readonly elements?: number;
  readonly failed?: readonly string[];
  readonly rules: Record<
    string,
    { count: number; nodes: { selector: string; snippet: string; detail?: string }[] }
  >;
}

export const node = (selector: string, snippet = `<div class="x"></div>`, detail = "") => ({
  selector,
  snippet,
  detail,
});

/** Two findings of different impact, the common case. */
export const SAMPLE: Planted = {
  title: "Shop",
  elements: 321,
  rules: {
    "image-alt": {
      count: 4,
      nodes: [
        node("#logo", '<img id="logo" src="logo.png">'),
        node("body > img:nth-of-type(2)", '<img src="b.png">'),
      ],
    },
    "color-contrast": {
      count: 1,
      nodes: [
        node("p.faint", '<p class="faint">Low</p>', "#aaaaaa on #ffffff is 2.32:1, needs 4.5:1"),
      ],
    },
    "duplicate-id": { count: 2, nodes: [node("#dup", '<div id="dup"></div>')] },
  },
};
