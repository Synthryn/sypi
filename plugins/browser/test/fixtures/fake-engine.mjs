// A stand-in Chromium: prints a DevTools address and answers the few methods the plugin uses.
// The first line of the generated launcher sets LOG, the file every command is appended to.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

const log = (entry) => appendFileSync(process.env.FAKE_ENGINE_LOG, `${JSON.stringify(entry)}\n`);
const frame = (text) => {
  const payload = Buffer.from(text);
  const head =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : payload.length < 65536
        ? Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
        : Buffer.concat([Buffer.from([0x81, 127]), Buffer.alloc(8)]);
  if (payload.length >= 65536) head.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([head, payload]);
};
const server = createServer();
server.on("upgrade", (request, socket) => {
  const key = request.headers["sec-websocket-key"];
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const send = (value) => socket.write(frame(JSON.stringify(value)));
  let current = "S1";
  let targets = 0;
  const event = (method, params) => send({ method, params, sessionId: current });
  let url = "about:blank";
  let held;
  const loaded = (id) => {
    event("Network.requestWillBeSent", {
      requestId: "R1",
      timestamp: 1,
      wallTime: 1700000000,
      request: { url, method: "GET", headers: { Cookie: "secret=1", Accept: "text/html" } },
    });
    event("Network.responseReceived", {
      requestId: "R1",
      response: {
        status: 200,
        statusText: "OK",
        headers: { "Set-Cookie": "s=1", "Content-Type": "text/html" },
        mimeType: "text/html",
        protocol: "h2",
      },
    });
    event("Network.loadingFinished", { requestId: "R1", timestamp: 1.25, encodedDataLength: 321 });
    send({ id, result: { frameId: "F1" } });
    event("Page.loadEventFired", { timestamp: 2 });
  };
  const handle = ({ id, method, params, sessionId }) => {
    log({ method, params, sessionId });
    current = sessionId ?? current;
    switch (method) {
      case "Target.createTarget":
        // Like Chromium with browser-level auto-attach: every new page attaches paused.
        ++targets;
        send({
          method: "Target.attachedToTarget",
          params: {
            sessionId: `A${targets}`,
            targetInfo: { targetId: `T${targets}`, type: "page", url: "" },
            waitingForDebugger: true,
          },
        });
        return send({ id, result: { targetId: `T${targets}` } });
      case "Input.dispatchMouseEvent":
        if (params.type === "mousePressed") {
          // /popup opens a new window; /drift navigates the page itself to another host.
          if (url.includes("/popup"))
            send({
              method: "Target.attachedToTarget",
              params: {
                sessionId: "SP",
                targetInfo: { targetId: "TP", type: "page", url: "" },
                waitingForDebugger: true,
              },
            });
          if (url.includes("/drift")) url = url.replace("127.0.0.1", "localhost");
        }
        return send({ id, result: {} });
      case "Target.attachToTarget":
        return send({ id, result: { sessionId: `S${targets}` } });
      case "Page.navigate":
        url = params.url;
        if (!url.includes("/hop")) return loaded(id);
        // A server redirect to another host: the page decides after the plugin answers.
        held = id;
        return event("Fetch.requestPaused", {
          requestId: "P1",
          resourceType: "Document",
          request: { url: url.replace("127.0.0.1", "localhost").replace("/hop", "/landed") },
        });
      case "Fetch.continueRequest":
        send({ id, result: {} });
        return held !== undefined && loaded(held);
      case "Fetch.failRequest":
        send({ id, result: {} });
        return send({
          id: held,
          result: { frameId: "F1", errorText: "net::ERR_BLOCKED_BY_CLIENT" },
        });
      case "Runtime.evaluate": {
        const state = params.expression.includes("location.href,title");
        if (params.expression.includes("function locateClick"))
          return send({
            id,
            result: {
              result: {
                type: "string",
                value: JSON.stringify({ x: 5, y: 5, count: 1, what: "<button> Go" }),
              },
            },
          });
        if (params.expression.includes("BIG"))
          return send({ id, result: { result: { type: "string", value: "x".repeat(9000) } } });
        if (params.expression.includes("BAD"))
          return send({ id, result: { result: { type: "object", objectId: "o1" } } });
        const value = state
          ? JSON.stringify({ url, title: "Fake Page" })
          : JSON.stringify({
              title: "Fake Page",
              url,
              text: "# Fake\n\nHello [link](http://x.test/)",
              truncated: false,
              links: [{ text: "link", url: "http://x.test/" }],
            });
        return send({ id, result: { result: { type: "string", value } } });
      }
      case "Page.getLayoutMetrics":
        return send({
          id,
          result: {
            cssContentSize: { width: 1024, height: 2000 },
            cssVisualViewport: { clientWidth: 1024, clientHeight: 768 },
          },
        });
      case "Page.captureScreenshot":
        // Only strongly compressed shots fit one host frame: the plugin must step the quality down.
        return send({ id, result: { data: params.quality > 55 ? "A".repeat(60000) : "/9j/4AAQ" } });
      default:
        return send({ id, result: {} });
    }
  };
  let buffer = Buffer.alloc(0);
  socket.on("data", (bytes) => {
    buffer = Buffer.concat([buffer, bytes]);
    for (;;) {
      if (buffer.length < 2) return;
      let length = buffer[1] & 127;
      let offset = 2;
      if (length === 126) [length, offset] = [buffer.readUInt16BE(2), 4];
      else if (length === 127) [length, offset] = [Number(buffer.readBigUInt64BE(2)), 10];
      if (buffer.length < offset + 4 + length) return;
      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      const opcode = buffer[0] & 15;
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 8) return socket.end();
      if (opcode === 1) handle(JSON.parse(payload.toString()));
    }
  });
  socket.on("error", () => undefined);
});
server.listen(0, "127.0.0.1", () => {
  log({ method: "launch", pid: process.pid, args: process.argv.slice(2) });
  process.stderr.write(
    `DevTools listening on ws://127.0.0.1:${server.address().port}/devtools/browser/fake\n`,
  );
});
process.on("SIGTERM", () => process.exit(0));
