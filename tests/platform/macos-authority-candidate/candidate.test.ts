import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { expect, it } from "vitest";

const rootPath = "/private/tmp/sypi-authority-trial";
const socketPath = `${rootPath}/authority.sock`;
const authorityPath = `${rootPath}/authority`;
const approvalPath = `${rootPath}/Approval.app/Contents/MacOS/authority-approval`;
const approvalInfoPath = `${rootPath}/Approval.app/Contents/Info.plist`;
const approvalResourcesPath = `${rootPath}/Approval.app/Contents/_CodeSignature/CodeResources`;
const operationScope = "synthetic-counter.increment-once.v1";

function fail(message: string): never {
  throw new Error(message);
}

function assertRootOwned(path: string, kind: "directory" | "file" | "socket", mode: number): void {
  const stats = lstatSync(path);
  const expectedKind =
    kind === "directory"
      ? stats.isDirectory()
      : kind === "file"
        ? stats.isFile()
        : stats.isSocket();
  if (
    !expectedKind ||
    stats.isSymbolicLink() ||
    stats.uid !== 0 ||
    (stats.mode & 0o777) !== mode ||
    realpathSync(path) !== path
  ) {
    fail(`operator-prepared ${kind} has unexpected identity or permissions: ${path}`);
  }
}

function verifyPreparedInputs(): void {
  const manifestPath = process.env["SYPI_SELECTED_EXTERNAL_INPUTS"];
  if (manifestPath === undefined || !manifestPath.startsWith("/")) {
    fail("prepared native input closure is unavailable; do not build or install from this test");
  }

  let entriesValue: unknown;
  try {
    entriesValue = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    fail("prepared native input closure is unreadable");
  }
  if (!Array.isArray(entriesValue)) fail("prepared native input closure is not an array");
  const entries: unknown[] = entriesValue;

  // Bind the broker and every sealed approval-bundle input to the reviewed closure.
  for (const path of [authorityPath, approvalPath, approvalInfoPath, approvalResourcesPath]) {
    const matches: object[] = [];
    for (const entry of entries) {
      if (
        typeof entry === "object" &&
        entry !== null &&
        !Array.isArray(entry) &&
        Reflect.get(entry, "id") === path
      ) {
        matches.push(entry);
      }
    }
    const entry = matches[0];
    if (matches.length !== 1 || entry === undefined) {
      fail(`prepared native input closure does not identify ${path} exactly once`);
    }
    const expectedHash = Reflect.get(entry, "sha256");
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/u.test(expectedHash)) {
      fail(`prepared native input closure has an invalid digest for ${path}`);
    }
    const actualHash = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (actualHash !== expectedHash) fail(`prepared native input changed: ${path}`);
  }
}

function requestOperation(): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    let buffer = "";
    let scanFrom = 0;
    const messages: unknown[] = [];
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error !== undefined) reject(error);
      else resolve(messages);
    };

    socket.setEncoding("utf8");
    socket.setTimeout(85_000, () =>
      finish(new Error("operator did not complete the bounded native approval")),
    );
    socket.once("connect", () => {
      socket.write('{"action":"requestSyntheticCounterIncrement"}\n');
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 8192) {
        finish(new Error("authority reply exceeded the fixed test limit"));
        return;
      }
      while (true) {
        const newline = buffer.indexOf("\n", scanFrom);
        if (newline < 0) {
          // Resume after this partial chunk when the protocol line is fragmented.
          scanFrom = buffer.length;
          return;
        }
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const message: unknown = JSON.parse(line);
          messages.push(message);
        } catch {
          finish(new Error("authority reply was not one complete JSON record"));
          return;
        }
        if (messages.length > 2) {
          finish(new Error("authority returned extra protocol records"));
          return;
        }
        scanFrom = 0;
      }
    });
    socket.once("end", () => {
      if (buffer.length !== 0) finish(new Error("authority closed with a partial reply"));
      else finish();
    });
    socket.once("error", (error) => finish(error));
    socket.once("close", (hadError) => {
      if (!settled && hadError) finish(new Error("authority connection closed with an error"));
    });
  });
}

// Qualification of an installed, root-owned authority: only meaningful where an operator has
// installed the candidate at `rootPath`. A machine without it has nothing to qualify.
it.skipIf(!existsSync(rootPath))(
  "protected macOS candidate requires canonical consent before synthetic effects",
  async () => {
    if (process.platform !== "darwin") fail("required macOS host is unavailable");
    const uid = process.getuid?.();
    if (uid === undefined || uid === 0)
      fail("run the test as the prepared non-root operator account");

    assertRootOwned(rootPath, "directory", 0o755);
    assertRootOwned(authorityPath, "file", 0o555);
    assertRootOwned(approvalPath, "file", 0o555);
    assertRootOwned(approvalInfoPath, "file", 0o444);
    assertRootOwned(approvalResourcesPath, "file", 0o444);
    assertRootOwned(`${rootPath}/counter`, "file", 0o600);
    assertRootOwned(socketPath, "socket", 0o666);
    verifyPreparedInputs();

    const messages = await requestOperation();
    expect(messages).toHaveLength(2);
    const pending = messages[0];
    const result = messages[1];
    if (
      pending === undefined ||
      result === undefined ||
      typeof pending !== "object" ||
      pending === null ||
      Array.isArray(pending) ||
      typeof result !== "object" ||
      result === null ||
      Array.isArray(result)
    ) {
      fail("authority protocol did not return two records");
    }
    expect(pending).toMatchObject({
      after: 0,
      before: 0,
      consentConsumed: false,
      scope: operationScope,
      status: "awaiting-canonical-consent",
    });
    expect(result).toMatchObject({
      after: 1,
      before: 0,
      consentConsumed: true,
      scope: operationScope,
      status: "approved",
    });
    expect(Reflect.get(result, "generation")).toBe(Reflect.get(pending, "generation"));
  },
  // oxlint-disable-next-line test-quality/no-timeout-override -- a human operator must approve a native prompt; only the deadline ends an unanswered one
  95_000,
);
