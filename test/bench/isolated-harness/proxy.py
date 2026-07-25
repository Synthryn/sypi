#!/usr/bin/env python3
"""
proxy.py - a local capture proxy so token/cost/cache accounting is IDENTICAL for
every harness, regardless of what its own CLI prints.

Each harness is pointed at http://127.0.0.1:$PROXY_PORT (plain HTTP - no TLS, so
no CA-trust issues across node/python/go/rust). The proxy forwards every request
to OpenRouter over HTTPS, streams the response straight back unbuffered (so the
harness's TTFT is unaffected), and tees a copy to pull the EXACT usage OpenRouter
reports. One JSON line per upstream call is appended to $PROXY_USAGE_LOG:

    {"t": <mono ms>, "inputTokens", "outputTokens", "cachedTokens", "cost", "model"}

Handles both wire formats: OpenAI/OpenRouter (usage.prompt_tokens/completion_tokens
/prompt_tokens_details.cached_tokens/cost) and Anthropic (usage.input_tokens/
output_tokens/cache_read_input_tokens), streamed (SSE) or single-blob.
"""

import http.client
import http.server
import json
import os
import re
import socketserver
import sys
import time

UPSTREAM_HOST = os.environ.get("PROXY_UPSTREAM", "openrouter.ai")
USAGE_LOG = os.environ.get("PROXY_USAGE_LOG", "/work/proxy-usage.jsonl")
PORT = int(os.environ.get("PROXY_PORT", "8080"))
HOP_BY_HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
              "te", "trailers", "transfer-encoding", "upgrade", "host"}


def find_usage(body: str):
    """Return the LAST usage object in the body (final chunk wins), normalized."""
    found = None
    # Parse every JSON object we can: SSE 'data:' lines, or the whole body.
    candidates = []
    for line in body.splitlines():
        line = line.strip()
        if line.startswith("data:"):
            line = line[5:].strip()
        if line.startswith("{"):
            candidates.append(line)
    if not candidates and body.strip().startswith("{"):
        candidates.append(body.strip())
    for c in candidates:
        try:
            obj = json.loads(c)
        except json.JSONDecodeError:
            continue
        u = obj.get("usage") if isinstance(obj, dict) else None
        if u is None and isinstance(obj, dict):
            # Responses API streams its totals as
            # {"type":"response.completed","response":{...,"usage":{...}}} -
            # one level down. Looking only at the top level found nothing, so
            # codex captured no usage and fell back to its own self-report.
            resp = obj.get("response")
            if isinstance(resp, dict):
                u = resp.get("usage")
        if isinstance(u, dict):
            found = (u, obj)
    if found is None:
        return None
    u, obj = found
    # chat-completions calls it prompt_tokens_details, the Responses API (codex
    # runs wire_api = "responses") calls it input_tokens_details.
    details = u.get("prompt_tokens_details") or u.get("input_tokens_details") or {}
    cache_read = u.get("cache_read_input_tokens")
    cache_write = u.get("cache_creation_input_tokens")
    if cache_read is not None or cache_write is not None:
        # Anthropic wire format (/v1/messages): input_tokens counts ONLY the
        # uncached prompt - cache reads and cache writes sit BESIDE it, not
        # inside it. Sum them so inputTokens means the same thing as it does for
        # the OpenAI shape, where prompt_tokens is already the whole prompt.
        # Unnormalized, cachedTokens exceeds inputTokens (Claude Code reported a
        # 489% cache hit rate) and every cached token is priced as uncached.
        inp = (u.get("input_tokens") or 0) + (cache_read or 0) + (cache_write or 0)
        cached = cache_read or 0
    else:
        # OpenAI chat-completions says prompt_tokens, the Responses API says
        # input_tokens; both already count cached tokens inside that total, so
        # neither gets the Anthropic summing above. Keep the input_tokens
        # fallback: without it every Responses-API harness records no input at
        # all and silently drops back to its own self-report.
        inp = u.get("prompt_tokens")
        if inp is None:
            inp = u.get("input_tokens")
        # Default at the END, not inside .get(): the details dict can exist
        # without a cached_tokens key, and a default there would swallow that.
        cached = details.get("cached_tokens") or 0
    out = u.get("completion_tokens", u.get("output_tokens"))
    cost = u.get("cost")
    if cost is None:
        cost = obj.get("total_cost_usd")
    return {
        "inputTokens": inp,
        "outputTokens": out,
        "cachedTokens": cached,
        "cost": cost,
        "model": obj.get("model"),
    }


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # noqa: A002 - silence default logging
        pass

    def _proxy(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        body = self.rfile.read(length) if length else b""
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP_BY_HOP}
        headers["Host"] = UPSTREAM_HOST
        # Ask upstream for an uncompressed body. We tee the raw bytes and decode
        # them as text to read usage; a gzip body decodes to garbage, yields no
        # JSON, and the harness silently falls back to its own self-report. This
        # hits any harness that doesn't stream (aider --no-stream reported
        # src=cli with ~600 tokens while everyone else showed 20k-150k). SSE
        # replies were unaffected, which is why it looked like an aider problem.
        headers["Accept-Encoding"] = "identity"

        conn = http.client.HTTPSConnection(UPSTREAM_HOST, timeout=180)
        try:
            conn.request(self.command, self.path, body=body, headers=headers)
            resp = conn.getresponse()
        except OSError as e:
            self.send_error(502, f"upstream error: {e}")
            conn.close()
            return

        self.send_response(resp.status)
        for k, v in resp.getheaders():
            if k.lower() in HOP_BY_HOP or k.lower() == "content-length":
                continue
            self.send_header(k, v)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        captured = bytearray()
        while True:
            chunk = resp.read(8192)
            if not chunk:
                break
            captured.extend(chunk)
            # Stream through as an HTTP chunk, flushed immediately (keeps TTFT real).
            self.wfile.write(b"%X\r\n%s\r\n" % (len(chunk), chunk))
            self.wfile.flush()
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        conn.close()

        usage = find_usage(captured.decode("utf-8", "replace"))
        if usage:
            usage["t"] = round(time.monotonic() * 1000)
            try:
                with open(USAGE_LOG, "a", encoding="utf-8") as f:
                    f.write(json.dumps(usage) + "\n")
            except OSError:
                pass

    do_POST = _proxy
    do_GET = _proxy


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def main() -> int:
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"[proxy] capturing to {USAGE_LOG}, :{PORT} -> https://{UPSTREAM_HOST}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
