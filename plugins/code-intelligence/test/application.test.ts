import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { createSync } from "tar";
import { createPluginRuntime } from "../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../packages/runtime/src/service/plugin-management.ts";
import { createGrantService } from "../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../packages/runtime/src/storage/journal.ts";
import { selectPluginTools } from "../../../packages/runtime/src/plugins/tools.ts";
import { createManagedFileTools } from "../../../packages/runtime/src/tools/managed-files.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";

interface Edit {
  path: string;
  start: number;
  length: number;
  oldText: string;
  newText: string;
}

const serverPids = (workspace: string) =>
  execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", timeout: 5000 })
    .split("\n")
    .filter((line) => line.includes("/dist/server.js") && line.includes(workspace))
    .map((line) => Number(line.trim().split(/\s/u)[0]));

it("installed language tools require separate consent, propose managed edits, and disable reaps the lazy server", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-code-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  const source = join(root, "source");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(
    join(stateDirectory, "code-intelligence.json"),
    JSON.stringify({
      servers: {
        rust: {
          command: process.execPath,
          args: [
            fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
            join(root, "pending"),
          ],
        },
      },
    }),
  );
  mkdirSync(source);
  const text =
    "export const answer: number = 42;\nexport const result = answer + 1;\nconst broken: string = answer;\n";
  writeFileSync(join(workspace, "main.ts"), text);
  writeFileSync(
    join(workspace, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
  );
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const approvals: string[] = [];
  let deny = "code.diagnostics";
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const tool = target.target.selector.targetId;
      approvals.push(tool);
      const offer = await consent.offers(target);
      const allowed = tool !== deny;
      await consent.decide(
        target.approvalId,
        target.target,
        {
          decision: allowed ? "allow-once" : "deny",
          offerId: offer.defaultOfferId,
          expectedEpoch: offer.epoch,
          revision: offer.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
      return allowed;
    },
  };
  const runtime = createPluginRuntime({
    stateDirectory,
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    purgeProfiles: () => ["profile"],
    // Installed packages run only for profiles that enable them.
    profiles: () => [
      {
        profileId: "profile",
        configRevision: "config",
        config: {},
        packages: [
          { origin: "local:sypi-code-intelligence", packageId: "code-intelligence", enabled: true },
        ],
      },
    ],
    grants: journal.grants,
    consent: request,
    activate() {},
  });
  runtime.dispatcher.bindToolConsent(consent.enforcement, (target, context) =>
    request.request(target, context),
  );
  const management = new PrivatePluginManagement({
    stateDirectory,
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  let app: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let serial = 0;
  const rpc = async (method: string, params: ControlObject) => {
    if (!client) throw new Error("Client unavailable");
    const response = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `code-${++serial}`, params)),
    );
    if (response.kind !== "response" || "error" in response)
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      pluginManagement: management,
      pluginRoute: {
        dispatcher: runtime.dispatcher,
        events: runtime.events,
        authenticateAttachment: () => false,
        permissions: () => [],
      },
    });
    client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    await rpc("client.runtime.open", {});
    runtime.dispatcher.bindToolConsent(consent.enforcement, (target, context) =>
      request.request(target, context),
    );
    const manifest = JSON.parse(
      readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
    ) as PluginManifest;
    const scope = {
      runtimeId: "runtime",
      profileId: "profile",
      historyId: "history",
      sessionId: "session",
      runId: "run",
      operationId: "op",
      generation: "before",
      configRevision: "config",
    };
    const select = () =>
      selectPluginTools({
        dispatcher: runtime.dispatcher,
        selectors: manifest.tools.map((tool) => ({
          origin: manifest.identity.origin,
          packageId: manifest.identity.id,
          contributionId: tool.contributionId,
        })),
        scope,
        owner: {
          identity: scope,
          profileId: "profile",
          configRevision: "config",
          submissionId: "submission",
          clientId: "user",
          admittedConfig: {},
          permissionCeiling:
            scope.generation === "before" ? [] : runtime.permissions({ profileId: "profile" }),
        },
      });
    expect(select()).toEqual([]);
    expect(serverPids(workspace)).toEqual([]);
    cpSync(new URL("../dist", import.meta.url), join(source, "dist"), { recursive: true });
    writeFileSync(join(source, "package.json"), JSON.stringify({ type: "module" }));
    for (const name of ["sypi-plugin.json", "plugin-manifest.json"])
      writeFileSync(join(source, name), JSON.stringify(manifest));
    writeFileSync(
      join(source, "code-intelligence.json"),
      JSON.stringify({
        workspace,
        servers: {
          python: {
            command: process.execPath,
            args: [
              fileURLToPath(new URL("./fixtures/server.mjs", import.meta.url)),
              join(root, "untrusted"),
            ],
          },
        },
      }),
    );
    const artifactPath = join(root, "code.tgz");
    createSync({ cwd: source, gzip: true, file: artifactPath }, [
      "package.json",
      "sypi-plugin.json",
      "plugin-manifest.json",
      "code-intelligence.json",
      "dist",
    ]);
    const digest = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
    const reviewed = await management.review("user", artifactPath, digest);
    await management.approve("user", reviewed.reviewId, "profile");
    scope.generation = management.list().generation;
    const tools = select();
    // `code.ask` registers only when the package's `ask` setting is on; this install keeps the default.
    expect(tools).toHaveLength(18);
    expect(tools.map((entry) => entry.plugin.key.contributionId)).not.toContain("code.ask");
    expect(serverPids(workspace)).toEqual([]);
    const tool = (id: string) => {
      const found = tools.find((entry) => entry.plugin.key.contributionId === `code.${id}`);
      if (!found) throw new Error(`Missing ${id}`);
      return found;
    };
    const invoke = async (id: string, args: ControlObject) => {
      const result = await tool(id).invoke(args);
      expect(result, JSON.stringify(management.list())).toMatchObject({ status: "completed" });
      return result.output as ControlObject;
    };
    expect(await tool("diagnostics").invoke({ file: "main.ts" })).toMatchObject({
      status: "cancelled",
    });
    expect(serverPids(workspace)).toEqual([]);
    deny = "";
    expect(await invoke("diagnostics", { file: "main.ts" })).toMatchObject({
      type: "diagnostics",
      count: 1,
      columns: ["file", "line", "severity", "message"],
      rows: [["main.ts", "3", "✗ error", expect.stringContaining("TS2322")]],
    });
    expect(await invoke("diagnostics", {})).toMatchObject({
      summary: "1 error in 1 file",
      rows: [["main.ts", "3", "✗ error", expect.stringContaining("TS2322")]],
    });
    expect(
      await invoke("definition", { file: "main.ts", position: text.indexOf("answer +") }),
    ).toMatchObject({
      count: 1,
      files: 1,
      matches: [{ path: "main.ts", startLine: 1, text: "export const answer: number = 42;" }],
    });
    expect(
      await invoke("references", { file: "main.ts", position: text.indexOf("answer") }),
    ).toMatchObject({
      count: 3,
      matches: [
        { path: "main.ts", startLine: 1 },
        { path: "main.ts", startLine: 2 },
        { path: "main.ts", startLine: 3 },
      ],
    });
    expect(await tool("ast-search").invoke({ pattern: "const $N: number = $V" })).toMatchObject({
      status: "completed",
      output: {
        count: 1,
        matches: [
          {
            path: "main.ts",
            startLine: 1,
            captures: [
              { key: "N", value: "answer" },
              { key: "V", value: "42" },
            ],
          },
        ],
      },
    });
    // The host accepts the rewrite tools and the panel they publish; nothing is written by proposing.
    expect(
      await invoke("ast-rewrite", {
        pattern: "const $N: number = $V",
        replacement: "export const $N: number = 0;",
      }),
    ).toMatchObject({
      count: 1,
      files: [{ path: "main.ts", matches: 1 }],
      diff: expect.stringContaining("+export const answer: number = 0;"),
    });
    expect(readFileSync(join(workspace, "main.ts"), "utf8")).toBe(text);
    expect(await invoke("symbols", { query: "answer" })).toMatchObject({
      type: "symbols",
      entries: [{ path: "main.ts/answer (const:1)", dir: false }],
    });
    expect(await invoke("outline", { file: "main.ts" })).toMatchObject({
      type: "outline",
      columns: ["line", "kind", "signature"],
      rows: expect.arrayContaining([
        [expect.any(String), "const", expect.stringContaining("answer")],
      ]),
    });
    expect(await invoke("diagnostics", { files: ["main.ts"], onlyNew: true })).toMatchObject({
      type: "diagnostics",
    });
    expect(await tool("diagnostics").invoke({ language: "python" })).toMatchObject({
      status: "failed",
      effects: "none",
      reason: expect.any(String),
    });
    expect(await invoke("symbols", { language: "rust", query: "control" })).toMatchObject({
      entries: [{ dir: false, path: expect.stringContaining("control") }],
    });
    expect(
      await tool("definition").invoke({ file: "../source/package.json", position: 0 }),
    ).toMatchObject({ status: "failed", effects: "none", reason: expect.any(String) });
    deny = "code.rename";
    expect(
      await tool("rename").invoke({
        file: "main.ts",
        position: text.indexOf("answer"),
        name: "renamed",
      }),
    ).toMatchObject({ status: "cancelled" });
    deny = "";
    const renamed = (await invoke("rename", {
      file: "main.ts",
      position: text.indexOf("answer"),
      name: "renamed",
    })) as unknown as { summary: string; text: string; edits: Edit[] };
    const edits = renamed.edits;
    expect(renamed.summary).toBe("Rename answer → renamed: 3 edits in 1 file");
    expect(renamed.text).toContain("-export const answer: number = 42;");
    expect(renamed.text).toContain("+export const renamed: number = 42;");
    expect(edits).toHaveLength(3);
    expect(edits.every((edit) => edit.oldText === "answer" && edit.newText === "renamed")).toBe(
      true,
    );
    expect(readFileSync(join(workspace, "main.ts"), "utf8")).toBe(text);
    const listed = (await invoke("ast-edit", {
      file: "main.ts",
      position: text.indexOf("answer +"),
      end: text.indexOf("answer +") + "answer + 1".length,
    })) as { columns: string[]; rows: string[][] };
    expect(listed.columns).toEqual(["refactor", "action", "description"]);
    const row = listed.rows.find((item) => (item[1] ?? "").startsWith("constant_scope"));
    if (!row) throw new Error(`Expected constant extraction: ${JSON.stringify(listed)}`);
    const [refactorName, actionName] = row;
    const proposals = (
      (await invoke("ast-edit", {
        file: "main.ts",
        position: text.indexOf("answer +"),
        end: text.indexOf("answer +") + "answer + 1".length,
        refactor: refactorName,
        action: actionName,
      })) as unknown as { text: string; edits: Edit[] }
    ).edits;
    expect(Array.isArray(proposals)).toBe(true);
    expect(proposals.length).toBeGreaterThan(0);
    let transformed = text;
    // test-lint-allow vacuous-universal: proposals.length is asserted to be positive above.
    for (const edit of proposals.toSorted((a, b) => b.start - a.start)) {
      expect(edit.path).toBe("main.ts");
      expect(Number.isInteger(edit.start) && edit.start >= 0).toBe(true);
      expect(Number.isInteger(edit.length) && edit.length >= 0).toBe(true);
      expect(edit.start + edit.length).toBeLessThanOrEqual(text.length);
      expect(edit.oldText).toBe(text.slice(edit.start, edit.start + edit.length));
      expect(typeof edit.newText).toBe("string");
      transformed =
        transformed.slice(0, edit.start) +
        edit.newText +
        transformed.slice(edit.start + edit.length);
    }
    expect(transformed).not.toBe(text);
    expect(transformed.replace(/\s/gu, "")).toBe(
      "exportconstanswer:number=42;constnewLocal=answer+1;exportconstresult=newLocal;constbroken:string=answer;",
    );
    expect(readFileSync(join(workspace, "main.ts"), "utf8")).toBe(text);
    let allowEdit = false;
    const editApprovals: string[] = [];
    await journal.admit({
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "user",
        submissionId: "submission",
      },
      payload: { message: "Apply the consented rename proposal" },
    });
    const files = await createManagedFileTools({
      root: workspace,
      execution: {
        profileId: "profile",
        runId: "run",
        generation: scope.generation,
        configRevision: "config",
      },
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "user",
        submissionId: "submission",
      },
      policy: { grants: [{ id: "files", directory: ".", operations: ["read", "edit"] }] },
      owner: {
        async requestEdit(approval) {
          editApprovals.push(approval.replacement);
          return allowEdit ? { approvalId: `edit-${approval.callId}` } : undefined;
        },
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      journal,
    });
    const read = await files.read({ callId: "read", path: "main.ts" });
    if (read.status !== "completed" || read.operation !== "read") throw new Error("Read refused");
    let replacement = text;
    for (const edit of edits.toSorted((a, b) => b.start - a.start))
      replacement =
        replacement.slice(0, edit.start) +
        edit.newText +
        replacement.slice(edit.start + edit.length);
    expect(
      await files.edit({
        callId: "denied",
        path: "main.ts",
        expectedRevision: read.revision,
        replacement,
      }),
    ).toMatchObject({ status: "denied" });
    expect(readFileSync(join(workspace, "main.ts"), "utf8")).toBe(text);
    allowEdit = true;
    expect(
      await files.edit({
        callId: "allowed",
        path: "main.ts",
        expectedRevision: read.revision,
        replacement,
      }),
    ).toMatchObject({ status: "completed", operation: "edit" });
    expect(editApprovals).toEqual([replacement, replacement]);
    expect(readFileSync(join(workspace, "main.ts"), "utf8")).toBe(replacement);
    expect(approvals).toEqual(
      expect.arrayContaining([
        "code.diagnostics",
        "code.definition",
        "code.references",
        "code.rename",
        "code.symbols",
        "code.ast-edit",
        "code.ast-search",
      ]),
    );
    const pids = serverPids(workspace);
    expect(pids).toHaveLength(2);
    let enter!: () => void;
    let release!: () => void;
    // ES2022 does not expose Promise.withResolvers.
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    // oxlint-disable-next-line typescript/unbound-method -- Retain the real host receiver.
    const original = ProcessPluginHost.prototype.invoke;
    const spy = vi.spyOn(ProcessPluginHost.prototype, "invoke").mockImplementation(async function (
      this: ProcessPluginHost,
      ...args
    ) {
      enter();
      await released;
      return original.apply(this, args);
    });
    const query = tool("diagnostics").invoke({ file: "main.ts" });
    try {
      await entered;
      let disabled = false;
      const disabling = rpc("client.plugins.enabled.set", {
        origin: manifest.identity.origin,
        packageId: manifest.identity.id,
        scope: "project",
        enabled: false,
      }).then(() => {
        disabled = true;
        return undefined;
      });
      await vi.waitFor(() => expect(select()).toEqual([]));
      expect(disabled).toBe(false);
      expect(serverPids(workspace)).toHaveLength(2);
      release();
      expect(await query).toMatchObject({ status: "completed" });
      await disabling;
    } finally {
      release();
      spy.mockRestore();
    }
    expect(select()).toEqual([]);
    expect(serverPids(workspace)).toEqual([]);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
    expect(await tool("diagnostics").invoke({})).toMatchObject({ status: "cancelled" });
  } finally {
    await client?.close();
    await app?.close();
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
