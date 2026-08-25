import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HerdrAgentReporter,
  type HerdrRequest,
  resolveHerdrSocketEndpoint,
} from "../src/core/herdr.ts";

const socketPaths = new Set<string>();

afterEach(async () => {
  await Promise.all([...socketPaths].map(async (path) => rm(path, { force: true })));
  socketPaths.clear();
});

function reporterEnvironment(socketPath = "test.sock"): NodeJS.ProcessEnv {
  return {
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p1",
    HERDR_SOCKET_PATH: socketPath,
  };
}

describe("HerdrAgentReporter", () => {
  it("stays inert outside a Herdr pane", async () => {
    const requests: HerdrRequest[] = [];
    const reporter = new HerdrAgentReporter({
      environment: {},
      now: () => 10,
      sendRequest: async (request) => {
        requests.push(request);
      },
    });

    reporter.bindSession({ sessionId: "session-1" }, false, "startup");
    reporter.setAgentActive(true);
    reporter.setAttention({ active: true, message: "sypi: waiting for input" });
    await reporter.dispose();

    expect(reporter.enabled).toBe(false);
    expect(requests).toEqual([]);
  });

  it("reports session, working, blocked, idle, and release states", async () => {
    const requests: HerdrRequest[] = [];
    const reporter = new HerdrAgentReporter({
      environment: reporterEnvironment(),
      now: () => 10,
      sendRequest: async (request) => {
        requests.push(request);
      },
    });

    reporter.bindSession(
      { sessionId: "session-1", sessionPath: "/tmp/session-1.jsonl" },
      false,
      "startup",
    );
    await reporter.flush();
    reporter.setAgentActive(true);
    await reporter.flush();
    reporter.setAttention({ active: true, message: "sypi: waiting for selection" });
    await reporter.flush();
    reporter.setAttention({ active: false });
    await reporter.flush();
    reporter.setAgentActive(false);
    await reporter.flush();
    await reporter.dispose();

    expect(requests.map((request) => request.method)).toEqual([
      "pane.report_agent_session",
      "pane.report_agent",
      "pane.report_agent",
      "pane.report_agent",
      "pane.report_agent",
      "pane.report_agent",
      "pane.release_agent",
    ]);
    const states = requests.flatMap((request) =>
      request.method === "pane.report_agent"
        ? [{ state: request.params.state, message: request.params.message }]
        : [],
    );
    expect(states).toEqual([
      { state: "idle", message: undefined },
      { state: "working", message: undefined },
      { state: "blocked", message: "sypi: waiting for selection" },
      { state: "working", message: undefined },
      { state: "idle", message: undefined },
    ]);
    expect(requests[0]).toMatchObject({
      method: "pane.report_agent_session",
      params: {
        pane_id: "w1:p1",
        source: "sypi:core",
        agent: "sypi",
        agent_session_path: "/tmp/session-1.jsonl",
        session_start_source: "startup",
      },
    });
    const sequences = requests.map((request) => request.params.seq);
    expect(sequences).toEqual(sequences.toSorted((left, right) => left - right));
    expect(new Set(sequences).size).toBe(sequences.length);
  });

  it("coalesces pending state changes while a request is in flight", async () => {
    const requests: HerdrRequest[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstRequest = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const reporter = new HerdrAgentReporter({
      environment: reporterEnvironment(),
      sendRequest: async (request) => {
        requests.push(request);
        if (requests.length === 1) await firstRequest;
      },
    });

    reporter.bindSession({ sessionId: "session-1" }, false);
    reporter.setAgentActive(true);
    reporter.setAttention({ active: true, message: "sypi: waiting for input" });
    reporter.setAttention({ active: false });
    releaseFirst?.();
    await reporter.flush();

    expect(requests.map((request) => request.method)).toEqual([
      "pane.report_agent_session",
      "pane.report_agent",
    ]);
    expect(requests[1]).toMatchObject({
      method: "pane.report_agent",
      params: { state: "working" },
    });
    await reporter.dispose();
  });

  it("maps Herdr's Windows socket marker to a named pipe", () => {
    expect(resolveHerdrSocketEndpoint("herdr-test.sock", "win32")).toBe(
      "\\\\.\\pipe\\herdr-test.sock",
    );
    expect(resolveHerdrSocketEndpoint("/tmp/herdr.sock", "linux")).toBe("/tmp/herdr.sock");
    expect(resolveHerdrSocketEndpoint("\\\\.\\pipe\\herdr-test", "win32")).toBe(
      "\\\\.\\pipe\\herdr-test",
    );
  });

  it.skipIf(process.platform === "win32")(
    "delivers newline-delimited requests over the inherited socket",
    async () => {
      const socketPath = join(tmpdir(), `sypi-herdr-${process.pid}.sock`);
      socketPaths.add(socketPath);
      await rm(socketPath, { force: true });
      const requests: HerdrRequest[] = [];
      const server = createServer((socket) => {
        let input = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk) => {
          input += String(chunk);
          const newline = input.indexOf("\n");
          if (newline === -1) return;
          requests.push(JSON.parse(input.slice(0, newline)) as HerdrRequest);
          socket.end('{"id":"ack","result":{}}\n');
        });
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });

      try {
        const reporter = new HerdrAgentReporter({
          environment: reporterEnvironment(socketPath),
        });
        reporter.bindSession({ sessionId: "session-1" }, true, "startup");
        await reporter.flush();
        await reporter.dispose();
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        });
      }

      expect(requests.map((request) => request.method)).toEqual([
        "pane.report_agent_session",
        "pane.report_agent",
        "pane.release_agent",
      ]);
    },
  );
});
