import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect, isIP } from "node:net";
import { resolvePublicTarget } from "./guard.js";
const CONNECT_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 30_000;
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
function proxyResponse(response, status, message) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    connection: "close",
  });
  response.end(`${message}\n`);
}
function tunnelResponse(socket, status, message) {
  if (socket.destroyed) return;
  const reason = status === 400 ? "Bad Request" : status === 403 ? "Forbidden" : "Bad Gateway";
  const body = `${message}\n`;
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}
function targetPort(url) {
  const fallback = url.protocol === "https:" ? 443 : 80;
  const port = url.port === "" ? fallback : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`invalid target port: ${url.port}`);
  }
  return port;
}
function connectAddress(address, port) {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: address, port, family: isIP(address) });
    const timer = setTimeout(() => {
      socket.destroy(new Error(`connection timed out after ${CONNECT_TIMEOUT_MS}ms`));
    }, CONNECT_TIMEOUT_MS);
    timer.unref?.();
    const cleanup = () => clearTimeout(timer);
    socket.once("connect", () => {
      cleanup();
      socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
      resolve(socket);
    });
    socket.once("error", (error) => {
      cleanup();
      reject(error);
    });
  });
}
async function connectChecked(url, resolve) {
  const addresses = await resolvePublicTarget(url, resolve);
  const port = targetPort(url);
  let failure;
  for (const address of addresses) {
    try {
      return await connectAddress(address, port);
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(`could not connect to ${url.host}: ${errorText(failure)}`);
}
function forwardHeaders(headers, host) {
  const forwarded = { ...headers, host };
  delete forwarded["proxy-authorization"];
  delete forwarded["proxy-connection"];
  return forwarded;
}
async function forwardHttp(incoming, response, resolve, sockets) {
  let target;
  try {
    target = new URL(incoming.url ?? "");
  } catch {
    proxyResponse(response, 400, "browser proxy: expected an absolute URL");
    return;
  }
  if (target.protocol !== "http:") {
    proxyResponse(response, 403, "browser proxy: only HTTP requests or HTTPS tunnels are allowed");
    return;
  }
  const addresses = await resolvePublicTarget(target, resolve);
  const address = addresses[0];
  if (address === undefined) throw new Error(`${target.hostname} resolved to no addresses`);
  const outgoing = httpRequest({
    hostname: address,
    family: isIP(address),
    port: targetPort(target),
    method: incoming.method,
    path: `${target.pathname}${target.search}`,
    headers: forwardHeaders(incoming.headers, target.host),
    agent: false,
  });
  outgoing.on("socket", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
  });
  outgoing.once("error", (error) => {
    proxyResponse(response, 502, `browser proxy: ${error.message}`);
  });
  outgoing.once("response", (upstream) => {
    response.writeHead(upstream.statusCode ?? 502, upstream.statusMessage, upstream.headers);
    upstream.pipe(response);
  });
  incoming.once("aborted", () => outgoing.destroy());
  incoming.pipe(outgoing);
}
async function openTunnel(incoming, client, head, resolve, sockets) {
  const authority = incoming.url ?? "";
  if (authority === "" || /[\\/?#\s]/u.test(authority)) {
    tunnelResponse(client, 400, "browser proxy: invalid CONNECT target");
    return;
  }
  let target;
  try {
    target = new URL(`https://${authority}/`);
  } catch {
    tunnelResponse(client, 400, "browser proxy: invalid CONNECT target");
    return;
  }
  if (target.username !== "" || target.password !== "") {
    tunnelResponse(client, 400, "browser proxy: credentials are not allowed in CONNECT targets");
    return;
  }
  try {
    const upstream = await connectChecked(target, resolve);
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  } catch (error) {
    tunnelResponse(client, 403, `browser proxy: ${errorText(error)}`);
  }
}
/**
 * Loopback-only proxy used by browser runtimes. Every HTTP request, redirect,
 * subresource, and HTTPS tunnel resolves through the same private-address
 * classifier as the host fetch guard, then connects to the checked IP itself.
 */
export async function startBrowserProxy(resolve) {
  const sockets = new Set();
  const server = createServer((incoming, response) => {
    void forwardHttp(incoming, response, resolve, sockets).catch((error) => {
      proxyResponse(response, 403, `browser proxy: ${errorText(error)}`);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("connect", (incoming, socket, head) => {
    void openTunnel(incoming, socket, head, resolve, sockets);
  });
  server.on("upgrade", (_incoming, socket) => {
    tunnelResponse(socket, 403, "browser proxy: cleartext protocol upgrades are disabled");
  });
  await new Promise((resolveListen, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolveListen();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("browser proxy: could not acquire a loopback port");
  }
  const { port } = address;
  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
