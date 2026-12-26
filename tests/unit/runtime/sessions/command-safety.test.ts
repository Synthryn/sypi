import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { privateRuntimeCommandApproval } from "../../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  commandConsentSelectors,
  createGrantService,
} from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { setCommandSafety } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";

const node = realpathSync(process.execPath);
const shell = realpathSync("/bin/sh");
const git = realpathSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim());
const profileId = "profile-command-safety";
const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
const environment = { PATH: dirname(node) };

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Command safety",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
}

const reset = () =>
  setCommandSafety({
    deny: [],
    ask: [],
    splitAnd: false,
    gitGuard: { enabled: false, allow: [], deny: [] },
  });
afterEach(reset);

/** An executor over a fresh workspace; `consent` selects remembered grants over configured ones. */
async function harness(options: {
  readonly mode: "always-ask" | "approve-all";
  readonly consent: boolean;
  readonly configured?: readonly string[];
  /** Argv of node commands remembered before the run is admitted: its grants are captured then. */
  readonly remembered?: readonly (readonly string[])[];
  /** The run is an isolated agent's: its commands run in its own copy (here the workspace itself). */
  readonly isolated?: boolean;
}) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-safety-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const execution = { profileId, runId: "seed", generation: "g", configRevision: "config" };
  for (const argv of options.remembered ?? []) {
    const [selector] = commandConsentSelectors(
      { executable: node, argv, cwd: workspace, environment },
      workspace,
    );
    if (!selector) throw new Error("selector missing");
    await grantConsent(service, execution, { argv }, selector);
  }
  const files = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    profiles: catalog(),
    journal,
    grants: service.enforcement,
    policy: { grants: [] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });
  const admitted = await files.submit({
    scope: { identity, clientId: "client", submissionId: "safety" },
    profileId,
    message: { text: "run" },
  });
  if (admitted.status !== "admitted") throw new Error("admission failed");
  const prompts: { reason: string; rationale: string }[] = [];
  const requests: object[] = [];
  const owner = new RuntimeCommandExecutionOwner({
    workspaceRoot: workspace,
    originalsDirectory: join(temporary, "originals"),
    policy: {
      grants: (options.configured ?? []).map((executable, index) => ({
        id: `configured-${index}`,
        executable,
        directory: ".",
      })),
    },
  });
  const executor = owner.createTurnExecutor({
    admitted: await startAdmitted(journal, admitted),
    journal,
    ...(options.isolated ? { isolatedRoot: workspace } : {}),
    approval: { mode: options.mode },
    ...(options.consent ? { grants: service.enforcement } : {}),
    requestUserApproval: (request) => {
      prompts.push({ reason: request.reason, rationale: request.rationale });
      requests.push(request);
      return { status: "denied", binding: request.bindings.decision };
    },
  });
  let count = 0;
  return {
    prompts,
    requests,
    run: async (call: Partial<CommandToolCall> & Pick<CommandToolCall, "executable" | "argv">) => {
      const id = `call-${++count}`;
      return executor.execute({
        call: { kind: "command", callId: id, cwd: ".", why: "test", environment, ...call },
        requestId: id,
      });
    },
    decide: (personMustDecide: string) =>
      executor.decide?.({
        call: { kind: "command", callId: "ask", executable: node, argv: [], cwd: ".", why: "t" },
        requestId: "ask",
        personMustDecide,
      }),
    close: async () => {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    },
  };
}

it("a critical command asks even in Approve all, while an ordinary command runs without asking", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [node, git] });
  try {
    const ordinary = await h.run({ executable: node, argv: ["-p", "1"] });
    expect(ordinary.status).toBe("completed");
    expect(h.prompts).toEqual([]);
    // The prompt is refused, so nothing runs; the point is that a person was asked.
    const critical = await h.run({ executable: git, argv: ["push", "--force"] });
    expect(critical.status).toBe("denied");
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]?.rationale).toMatch(/^Critical command/u);
    // The same program without the dangerous flag is not critical (it fails outside a repository, harmlessly).
    const plain = await h.run({ executable: git, argv: ["push"] });
    expect(plain.status).toBe("completed");
    expect(h.prompts).toHaveLength(1);
  } finally {
    await h.close();
  }
});

it("a standing deny prefix is refused even in Approve all, and a similar command still runs", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [node, shell] });
  try {
    setCommandSafety({ deny: [`${basename(node)} -e`] });
    const refused = await h.run({ executable: node, argv: ["-e", "1"] });
    expect(refused).toMatchObject({ status: "denied", reason: "policy" });
    expect(refused.status === "denied" ? refused.detail : "").toContain("deny pattern");
    expect(h.prompts).toEqual([]);
    expect((await h.run({ executable: node, argv: ["-p", "1"] })).status).toBe("completed");
    // A script that starts the denied command is refused too.
    const nested = await h.run({ executable: shell, argv: ["-c", `${basename(node)} -e 1`] });
    expect(nested.status === "denied" ? nested.detail : "").toContain("deny pattern");
  } finally {
    await h.close();
  }
});

it("an always-ask prefix asks even in Approve all, also inside a script, and a deny match still refuses", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [node, shell] });
  try {
    setCommandSafety({ ask: [`${basename(node)} -e`] });
    expect((await h.run({ executable: node, argv: ["-e", "1"] })).status).toBe("denied");
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]?.rationale).toContain(`always-ask pattern "${basename(node)} -e"`);
    expect((await h.run({ executable: node, argv: ["-p", "1"] })).status).toBe("completed");
    expect(h.prompts).toHaveLength(1);
    await h.run({ executable: shell, argv: ["-c", `${basename(node)} -e 1`] });
    expect(h.prompts).toHaveLength(2);
    setCommandSafety({ ask: [`${basename(node)} -e`], deny: [`${basename(node)} -e`] });
    const refused = await h.run({ executable: node, argv: ["-e", "1"] });
    expect(refused.status === "denied" ? refused.detail : "").toContain("deny pattern");
    expect(h.prompts).toHaveLength(2);
  } finally {
    await h.close();
  }
});

it("splitAnd lets remembered grants cover each piece of an && chain; any other piece asks", async () => {
  const name = basename(node);
  const chain = (script: string) => ({ executable: shell, argv: ["-c", script] });
  const h = await harness({
    mode: "always-ask",
    consent: true,
    remembered: [
      ["-p", "1"],
      ["-p", "2"],
    ],
  });
  try {
    setCommandSafety({ splitAnd: true });
    expect((await h.run(chain(`${name} -p 1 && ${name} -p "2"`))).status).toBe("completed");
    expect(h.prompts).toHaveLength(0);
    // One piece has no grant: the whole chain asks.
    expect((await h.run(chain(`${name} -p 1 && ${name} -p 3`))).status).toBe("denied");
    expect(h.prompts).toHaveLength(1);
    // Other shell syntax is never split, even when every piece is granted.
    expect((await h.run(chain(`${name} -p 1; ${name} -p 2`))).status).toBe("denied");
    expect((await h.run(chain(`${name} -p 1 && ${name} -p $(echo 2)`))).status).toBe("denied");
    expect(h.prompts).toHaveLength(3);
    // With the setting off the whole argv is all a grant can match.
    setCommandSafety({ splitAnd: false });
    expect((await h.run(chain(`${name} -p 1 && ${name} -p 2`))).status).toBe("denied");
    expect(h.prompts).toHaveLength(4);
  } finally {
    await h.close();
  }
});

it("the git guard probes the repository once before the command and once at spawn, not on every authorization", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [git] });
  const shimDir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-git-shim-"));
  const log = join(shimDir, "calls.log");
  writeFileSync(
    join(shimDir, "git"),
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in *rev-parse*) echo "${shimDir}"; echo "${shimDir}";; esac\n`,
  );
  chmodSync(join(shimDir, "git"), 0o755);
  const path = process.env["PATH"];
  process.env["PATH"] = `${shimDir}:${path ?? ""}`;
  try {
    setCommandSafety({ gitGuard: { enabled: true, allow: [], deny: [] } });
    // The main checkout is clean, so the guarded command is allowed through.
    expect((await h.run({ executable: git, argv: ["reset", "--hard"] })).status).toBe("completed");
    const probes = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.includes("rev-parse"));
    expect(probes.length).toBeGreaterThan(0);
    expect(probes.length).toBeLessThanOrEqual(2);
  } finally {
    if (path === undefined) delete process.env["PATH"];
    else process.env["PATH"] = path;
    rmSync(shimDir, { recursive: true, force: true });
    await h.close();
  }
});

it("a remembered grant never covers an isolated agent's command: it always asks and says where it runs", async () => {
  const remembered = [["-p", "1"]];
  const own = await harness({ mode: "always-ask", consent: true, remembered });
  const isolated = await harness({ mode: "always-ask", consent: true, remembered, isolated: true });
  try {
    expect((await own.run({ executable: node, argv: ["-p", "1"] })).status).toBe("completed");
    expect(own.prompts).toEqual([]);
    expect((await isolated.run({ executable: node, argv: ["-p", "1"] })).status).toBe("denied");
    expect(isolated.prompts).toHaveLength(1);
    expect(isolated.prompts[0]?.rationale).toContain("isolated agent's own copy");
  } finally {
    await own.close();
    await isolated.close();
  }
});

it("a call a person must decide asks even in Approve all, with the reason", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [node] });
  try {
    expect(await h.decide("cannot be read")).toBe(false);
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]?.rationale).toContain("cannot be read");
    // A remote client must accept what the runtime now sends.
    const sent = privateRuntimeCommandApproval({ ...h.requests[0], approvalId: "a" });
    expect(sent?.personMustDecide).toBe("cannot be read");
  } finally {
    await h.close();
  }
});

it("an always-ask match is sent as one only a person decides", async () => {
  const h = await harness({ mode: "approve-all", consent: false, configured: [node] });
  try {
    setCommandSafety({ ask: [`${basename(node)} -p`] });
    expect((await h.run({ executable: node, argv: ["-p", "1"] })).status).toBe("denied");
    expect(h.requests[0]).toMatchObject({
      personMustDecide: expect.stringContaining("always-ask pattern"),
    });
  } finally {
    setCommandSafety({ ask: [] });
    await h.close();
  }
});
