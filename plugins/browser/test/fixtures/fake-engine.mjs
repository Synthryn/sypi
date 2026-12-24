// A stand-in Chromium: prints a DevTools address and answers the few methods the plugin uses.
// The generated launcher sets FAKE_ENGINE_LOG, the file every command is appended to.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

const log = (entry) => appendFileSync(process.env.FAKE_ENGINE_LOG, `${JSON.stringify(entry)}\n`);
/** The same page on another host, as a redirect or a self-navigation would land. */
const otherHost = (url) =>
  url.replace("127.0.0.1", "localhost").replace("docs.example.test", "other.example.test");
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
const node = (nodeId, role, name, rest = {}) => ({
  nodeId,
  ignored: false,
  role: { value: role },
  name: { value: name },
  ...rest,
});
const server = createServer((request, response) => {
  // The person's own browser answers DevTools discovery over plain HTTP.
  if (request.url === "/json/version")
    response.end(
      JSON.stringify({
        webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/fake`,
      }),
    );
  else response.writeHead(404).end();
});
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
  let dialogHold;
  const loaded = (id) => {
    event("Page.frameNavigated", { frame: { id: "F1", url } });
    if (url.includes("/console")) {
      event("Runtime.consoleAPICalled", {
        type: "log",
        args: [
          { type: "string", value: "hello" },
          { type: "number", value: 42 },
        ],
      });
      event("Runtime.consoleAPICalled", {
        type: "warning",
        args: [{ type: "object", description: "Object" }],
      });
      event("Runtime.exceptionThrown", {
        exceptionDetails: {
          text: "Uncaught",
          url,
          lineNumber: 3,
          exception: { description: "Error: boom\n    at x" },
        },
      });
      event("Log.entryAdded", { entry: { level: "error", text: "Failed to load resource" } });
    }
    if (url.includes("/flood"))
      for (let n = 1; n <= 30; n++)
        event("Runtime.consoleAPICalled", { type: "log", args: [{ type: "number", value: n }] });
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
          if (url.includes("/drift")) url = otherHost(url);
          // Like Chromium, a click that raises a dialog is not answered until the dialog is.
          if (url.includes("/dialog")) {
            dialogHold = id;
            return event("Page.javascriptDialogOpening", {
              type: "confirm",
              message: "Delete everything?",
              url,
              defaultPrompt: "",
            });
          }
        }
        return send({ id, result: {} });
      case "Runtime.runIfWaitingForDebugger":
        send({ id, result: {} });
        // A resumed pop-up asks for its document, reported by the browser-wide gate (no session).
        return (
          sessionId === "SP" &&
          send({
            method: "Fetch.requestPaused",
            params: { requestId: "PP", frameId: "TP", request: { url: `${url}/away` } },
          })
        );
      case "Page.handleJavaScriptDialog":
        send({ id, result: {} });
        if (dialogHold !== undefined) send({ id: dialogHold, result: {} });
        dialogHold = undefined;
        return event("Page.javascriptDialogClosed", { result: params.accept });
      case "Accessibility.getFullAXTree": {
        return send({
          id,
          result: {
            nodes: params.frameId
              ? [
                  node("1", "WebArea", "Inner", { childIds: ["2"] }),
                  node("2", "button", "Inside", { backendDOMNodeId: 21 }),
                ]
              : [
                  node("1", "WebArea", "Fake Page", { childIds: ["2", "3", "4", "5"] }),
                  node("2", "button", "Go", { backendDOMNodeId: 11 }),
                  node("3", "textbox", "Your name", { backendDOMNodeId: 12 }),
                  node("4", "generic", "", { childIds: ["6"] }),
                  node("5", "link", "Docs", { backendDOMNodeId: 13 }),
                  node("6", "StaticText", "Plain words"),
                ],
          },
        });
      }
      case "DOM.resolveNode":
        if (params.backendNodeId === 99) return send({ id, error: { message: "No node found" } });
        return send({ id, result: { object: { objectId: `O${params.backendNodeId}` } } });
      case "DOM.getContentQuads":
        return send({ id, result: { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] } });
      case "Page.getFrameTree":
        return send({
          id,
          result: {
            frameTree: {
              frame: { id: "F1", url, name: "" },
              childFrames: [
                { frame: { id: "F2", parentId: "F1", url: `${url}/inner`, name: "inner" } },
              ],
            },
          },
        });
      case "Page.createIsolatedWorld":
        return send({ id, result: { executionContextId: 7 } });
      case "Runtime.callFunctionOn": {
        const code = params.functionDeclaration;
        const answer = (value) => send({ id, result: { result: { type: "string", value } } });
        if (code.includes("type==='file'"))
          return send({
            id,
            result: { result: { type: "boolean", value: params.objectId === "OFILE" } },
          });
        if (code.includes("function locateClick"))
          return answer(JSON.stringify({ x: 1, y: 1, count: 1, what: "<button> Go" }));
        if (code.includes("function focusField"))
          return answer(JSON.stringify({ count: 1, what: "<input> name" }));
        if (code.includes("function pickOption"))
          return answer(JSON.stringify({ what: "<select> c", chosen: "Beta" }));
        return answer(JSON.stringify({ y: 0 }));
      }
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
          request: { url: otherHost(url).replace("/hop", "/landed") },
        });
      case "Fetch.continueRequest":
        send({ id, result: {} });
        return held !== undefined && loaded(held);
      case "Fetch.failRequest":
        send({ id, result: {} });
        if (params.requestId === "PP") return;
        return send({
          id: held,
          result: { frameId: "F1", errorText: "net::ERR_BLOCKED_BY_CLIENT" },
        });
      case "Runtime.evaluate": {
        if (params.returnByValue === false)
          return send({
            id,
            result: {
              result: params.expression.includes("FILE")
                ? { type: "object", objectId: "OFILE" }
                : { type: "object", objectId: "OFRAME" },
            },
          });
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
