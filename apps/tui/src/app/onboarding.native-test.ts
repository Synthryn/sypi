import { inspect } from "node:util";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { testRender } from "../../../../tests/helpers/sypi-test-render.ts";
import { runPrivateNativeApplication } from "../main.tsx";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  PrivateRuntimeRpcError,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { borrowRoot, renderView } from "../../../../tests/helpers/react-view.ts";
import { waitForNativeWorkspace } from "../../../../tests/helpers/native-workspace.ts";
import { recordedServiceFixture } from "../../../../tests/helpers/recorded-service.ts";
import { createOnboarding } from "./onboarding.tsx";

for (const presentation of ["full", "minimal"] as const) {
  void test(
    `${presentation} guided first run selects model references settings grants and remembers profile`,
    { timeout: 160_000 },
    async () => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-native-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      let selectedId = "";
      const provider = {
        kind: "responses" as const,
        label: "Configured account",
        credentialReference: "onboarding-account",
        modelReference: "onboarding-model",
        selection: {
          accountId: "onboarding-account",
          apiKey: "synthetic-onboarding-secret",
          model: "onboarding-model",
        },
        fetcher: async () => {
          throw new Error("No provider request expected during setup");
        },
      };
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 32 },
              actionRegistry: workspace.source.actionRegistry,
            });
            const text = () => renderer.screen.captureText().replace(/\s+/gu, " ");
            const wait = (predicate: () => boolean, label: string) =>
              waitForNativeWorkspace(workspace, renderer, predicate, label);
            async function click(name: string, role: "button" | "radio" = "button") {
              await wait(() => {
                const target = renderer.screen.getByRole(role, { name }).node;
                return !!target && !target.state.disabled;
              }, `${name} ready`);
              const result = await renderer.user.clickTarget(
                renderer.screen.getByRole(role, { name }),
              );
              assert.ok(result.ok, `Native click failed: ${name} ${inspect(result)}\n${text()}`);
              await renderer.user.idle();
            }
            try {
              await renderer.user.idle();
              assert.match(text(), /Choose your first profile/u);
              for (const label of ["General", "Review", "Planning", "Blank"])
                assert.ok(renderer.screen.getByRole("radio", { name: label }).node);
              for (const label of ["Import file", "Jump right in"])
                assert.ok(renderer.screen.getByRole("button", { name: label }).node);
              await click("General", "radio");
              await wait(
                () => text().includes("Choose model to open the model browser"),
                "model step",
              );
              await click("Choose model");
              await wait(() => text().includes("Configured account"), "configured models");
              await click("Next destination");
              await click("Use destination in draft");
              await wait(
                () =>
                  text().includes("draft") &&
                  !renderer.screen.getByRole("button", { name: "Use destination in draft" }).node
                    ?.state.disabled,
                "model draft acknowledgement",
              );
              await click("Close");
              await click("Continue to credentials");
              assert.match(text(), /Credentials stay in the runtime, never in a profile export/u);
              assert.match(text(), /CLI --provider-key-env bindings remain memory-only/u);
              assert.match(text(), /private 0600 JSON file/u);
              assert.doesNotMatch(text(), /synthetic-onboarding-secret/u);
              await click("Continue to common settings");
              await click("Always ask");
              await wait(() => text().includes("Approval mode: Always ask"), "approval mode");
              await click("Dark theme");
              await wait(() => text().includes("Theme: dark"), "theme selection");
              await click("Continue to starter grants");
              assert.match(text(), /Risk:/u);
              assert.match(text(), /Effective local grants: none until explicit confirmation/u);
              const connection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const peer = createRemoteProfilePeer(connection);
                selectedId = (await peer.openWorkspace()).runtime.profile.id;
                assert.deepEqual((await peer.listProfileGrants(selectedId)).grants, []);
                await click("Confirm starter grants");
                await wait(() => text().includes("Starter grants confirmed"), "grant confirmation");
                assert.equal((await peer.listProfileGrants(selectedId)).grants.length, 2);
                await click("Finish setup");
                await wait(() => text().includes("Optional packages"), "optional package step");
                await click("Continue without more packages");
                await wait(() => !text().includes("Welcome to SyPi"), "session entry");
                const draft = await peer.loadDraft(selectedId);
                assert.equal(draft.sections.appearance.values["theme"], "dark");
                assert.equal(
                  draft.sections.authReferences.values["credentialReference"],
                  "onboarding-account",
                );
                assert.equal((await peer.getCommandState()).settings.mode, "always-ask");
              } finally {
                await connection.close();
              }
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace) => {
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 32 },
              actionRegistry: workspace.source.actionRegistry,
            });
            try {
              await renderer.user.idle();
              assert.doesNotMatch(renderer.screen.captureText(), /Welcome to SyPi/u);
              assert.match(renderer.screen.captureText(), /General/u);
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
        assert.ok(
          openPrivateProfileStore({ stateDirectory, workspaceDirectory }).delete(selectedId),
        );
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider,
          runUi: async (workspace) => {
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 32 },
              actionRegistry: workspace.source.actionRegistry,
            });
            try {
              await renderer.user.idle();
              assert.match(renderer.screen.captureText(), /last-used profile was deleted/u);
              assert.match(renderer.screen.captureText(), /no credential binding/u);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("radio", { name: "Blank" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () =>
                  renderer.screen.captureText().includes("Choose model to open the model browser"),
                "fallback choice",
              );
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Jump right in" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => !renderer.screen.captureText().includes("Welcome to SyPi"),
                "fallback entry",
              );
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

void test(
  "first run imports an independent file copy and reports invalid imports in both presentations",
  { timeout: 160_000 },
  async () => {
    for (const presentation of ["full", "minimal"] as const) {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-import-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace"),
        file = join(root, "profile.json");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const document = JSON.stringify({
        format: "sypi-core-profile",
        version: 1,
        appearance: { theme: "dark" },
        instructions: { text: "Imported independent instructions" },
        skills: {},
      });
      writeFileSync(file, document);
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 100, rows: 32 },
              actionRegistry: workspace.source.actionRegistry,
            });
            try {
              await renderer.user.idle();
              assert.match(
                renderer.screen.captureText().replace(/\s+/gu, " "),
                /not OS filesystem isolation/u,
              );
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Import file" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Import failed"),
                "invalid import error",
              );
              assert.match(
                renderer.screen.captureText().replace(/\s+/gu, ""),
                /sypi-core-profileversion1/u,
              );
              const input = renderer.screen.getByRole("textbox", { name: "Import file path" });
              assert.ok((await renderer.user.clickTarget(input)).ok);
              assert.ok((await renderer.user.fill(file)).ok);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Import file" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Nothing committed"),
                "import preview",
              );
              assert.match(renderer.screen.captureText(), /Imported independent instructions/u);
              assert.equal(readFileSync(file, "utf8"), document);
              const previewConnection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const before = createRemoteProfilePeer(previewConnection);
                await before.openWorkspace();
                assert.equal(before.listProfiles().length, 1);
              } finally {
                await previewConnection.close();
              }
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Confirm import" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => renderer.screen.captureText().includes("Choose model"),
                "import success",
              );
              for (let index = 0; index < 4; index++) {
                assert.ok(
                  (
                    await renderer.user.clickTarget(
                      renderer.screen.getByRole("button", { name: "Skip this step" }),
                    )
                  ).ok,
                );
                await renderer.user.idle();
              }
              assert.match(renderer.screen.captureText(), /Optional packages/u);
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("button", { name: "Continue without more packages" }),
                  )
                ).ok,
              );
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => !renderer.screen.captureText().includes("Welcome to SyPi"),
                "skip setup",
              );
              const connection = await connectPrivateLocalService({
                socketPath: runtime.socketPath,
                credentialPath: runtime.credentialPaths.user,
              });
              try {
                const peer = createRemoteProfilePeer(connection),
                  selected = (await peer.openWorkspace()).runtime.profile.id;
                assert.equal(
                  (await peer.loadDraft(selected)).sections.instructions.values["text"],
                  "Imported independent instructions",
                );
                assert.deepEqual((await peer.listProfileGrants(selected)).grants, []);
              } finally {
                await connection.close();
              }
              assert.equal(readFileSync(file, "utf8"), document);
            } finally {
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

void test(
  "deleted-profile recovery distinguishes duplicate names and later steps recover uncertain model drafts",
  { timeout: 160_000 },
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-recovery-"));
    const stateDirectory = join(root, "state"),
      workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    try {
      await runPrivateNativeApplication({
        stateDirectory,
        workspaceDirectory,
        provider: {
          kind: "responses",
          label: "Recovery account",
          credentialReference: "recovery-account",
          modelReference: "recovery-model",
          selection: {
            accountId: "recovery-account",
            apiKey: "synthetic-secret",
            model: "recovery-model",
          },
          fetcher: async () => {
            throw new Error("No model execution during setup");
          },
        },
        runUi: async (_workspace, runtime) => {
          assert.ok(runtime);
          const connection = await connectPrivateLocalService({
            socketPath: runtime.socketPath,
            credentialPath: runtime.credentialPaths.user,
          });
          try {
            const peer = createRemoteProfilePeer(connection);
            const initial = await peer.openWorkspace();
            const first = await peer.createProfile("Duplicate");
            const second = await peer.createProfile("Duplicate");
            assert.equal(first.status, "created");
            assert.equal(second.status, "created");
            if (first.status !== "created" || second.status !== "created")
              throw new Error("profiles");
            let finished = false;
            let loseResponse = true;
            for (const profile of [first.profile, second.profile]) {
              const onboarding = createOnboarding({
                initial: { ...initial, onboarding: "profile-deleted" },
                peer: {
                  ...peer,
                  selectProviderBinding: async (...args) => {
                    const result = await peer.selectProviderBinding(...args);
                    if (loseResponse) throw new Error("Destination response lost");
                    return result;
                  },
                },
                commandPeer: peer,
                onFinish: () => {
                  finished = true;
                },
              });
              const renderer = renderView(onboarding.source, {
                viewport: { columns: 120, rows: 40 },
              });
              const text = () => renderer.screen.captureText().replace(/\s+/gu, " ");
              const wait = (ready: () => boolean, label: string) =>
                waitForNativeWorkspace(onboarding.source, renderer, ready, label);
              const click = async (name: string) => {
                await wait(() => {
                  const node = renderer.screen.getByRole("button", { name }).node;
                  return !!node && !node.state.disabled;
                }, name);
                assert.ok(
                  (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name })))
                    .ok,
                );
                await renderer.user.idle();
              };
              try {
                await renderer.user.idle();
                assert.ok(
                  renderer.screen.getByRole("button", {
                    name: `Use Duplicate (${first.profile.id})`,
                  }).node,
                );
                assert.ok(
                  renderer.screen.getByRole("button", {
                    name: `Use Duplicate (${second.profile.id})`,
                  }).node,
                );
                assert.notEqual(
                  renderer.screen.getByRole("button", {
                    name: `Use Duplicate (${first.profile.id})`,
                  }).node?.id,
                  renderer.screen.getByRole("button", {
                    name: `Use Duplicate (${second.profile.id})`,
                  }).node?.id,
                );
                await click(`Use Duplicate (${profile.id})`);
                await wait(
                  () => text().includes("Choose model to open the model browser"),
                  "selected profile",
                );
                assert.equal((await peer.openWorkspace()).runtime.profile.id, profile.id);
                if (profile.id === first.profile.id) continue;
                await click("Choose model");
                await wait(() => text().includes("Recovery account"), "model bindings");
                await click("Next destination");
                await click("Use destination in draft");
                await wait(() => text().includes("outcome unknown"), "lost response");
                await click("Close");
                await click("Continue to credentials");
                await click("Continue to common settings");
                assert.ok(
                  renderer.screen.getByRole("button", { name: "Review model selection" }).node,
                );
                await click("Continue to starter grants");
                await click("Finish setup");
                await wait(() => text().includes("still pending or unconfirmed"), "finish guard");
                assert.equal(finished, false);
                await click("Jump right in");
                assert.equal(finished, false);
                await click("Review model selection");
                await click("Choose model");
                await wait(
                  () => !!renderer.screen.getByRole("button", { name: "Read back draft" }).node,
                  "recovery reachable",
                );
                loseResponse = false;
                await click("Read back draft");
                await wait(() => text().includes("read back"), "draft recovered");
                await click("Close");
                await click("Jump right in");
                await wait(() => finished, "confirmed completion");
                assert.equal(
                  (await peer.loadDraft(profile.id)).sections.authReferences.values[
                    "credentialReference"
                  ],
                  "recovery-account",
                );
              } finally {
                assert.ok(renderer.dispose().ok);
                onboarding.dispose();
              }
            }
          } finally {
            await connection.close();
          }
        },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const presentation of ["full", "minimal"] as const) {
  void test(
    `${presentation} onboarding browses optional packages after setup and skips without installation`,
    { timeout: 160_000 },
    async () => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-package-onboarding-"));
      const stateDirectory = join(root, "state");
      const workspaceDirectory = join(root, "workspace");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory);
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 110, rows: 40 },
              actionRegistry: workspace.source.actionRegistry,
            });
            const text = () => renderer.screen.captureText();
            const wait = (predicate: () => boolean, label: string) =>
              waitForNativeWorkspace(workspace, renderer, predicate, label);
            async function click(name: string, role: "button" | "radio" = "button") {
              await wait(
                () =>
                  !!renderer.screen.getByRole(role, { name }).node &&
                  !renderer.screen.getByRole(role, { name }).node?.state.disabled,
                `${name} ready`,
              );
              assert.ok(
                (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
              );
              await renderer.user.idle();
            }
            const connection = await connectPrivateLocalService({
              socketPath: runtime.socketPath,
              credentialPath: runtime.credentialPaths.user,
            });
            try {
              const peer = createRemoteProfilePeer(connection);
              assert.ok(peer.listPlugins);
              await renderer.user.idle();
              await click("Blank", "radio");
              await click("Continue to credentials");
              await click("Continue to common settings");
              await click("Continue to starter grants");
              await click("Finish setup");
              await wait(() => text().includes("Optional packages"), "optional selection");
              await click("Browse optional packages");
              await wait(
                () =>
                  !!renderer.screen.queryByRole("button", {
                    name: "goal@0.1.0 · Official (bundled catalog) — unsigned",
                  })?.node,
                "bundled browse",
              );
              await click("goal@0.1.0 · Official (bundled catalog) — unsigned");
              assert.match(text(), /Exact source:/u);
              assert.equal(
                (await peer.listPlugins()).packages.length,
                0,
                "Selecting an optional package cannot install it",
              );
              await click("Close");
              await click("Continue without more packages");
              await wait(() => !text().includes("Welcome to SyPi"), "setup completed");
              assert.equal((await peer.listPlugins()).packages.length, 0);
            } finally {
              await connection.close();
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

const source = (argument: string) =>
  JSON.stringify({
    mcpServers: { local: { command: "/usr/bin/example", args: [argument] } },
  });
void test(
  "external MCP import rejects opaque runtime credentials and commits ordinary disabled transport in both presentations",
  { timeout: 160_000 },
  async () => {
    for (const presentation of ["full", "minimal"] as const) {
      const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-import-"));
      const stateDirectory = join(root, "state"),
        workspaceDirectory = join(root, "workspace"),
        file = join(root, "mcp.json");
      mkdirSync(stateDirectory, { mode: 0o700 });
      mkdirSync(workspaceDirectory, { mode: 0o700 });
      const apiKey = "opaque-runtime-value-2749";
      writeFileSync(file, source(apiKey));
      try {
        await runPrivateNativeApplication({
          stateDirectory,
          workspaceDirectory,
          presentation,
          provider: {
            kind: "responses",
            label: "Synthetic",
            credentialReference: "account",
            modelReference: "model",
            selection: { accountId: "account", apiKey, model: "model" },
            fetcher: async () => {
              throw new Error("unexpected provider request");
            },
          },
          runUi: async (workspace, runtime) => {
            assert.ok(runtime);
            const renderer = testRender(borrowRoot(workspace.source), {
              viewport: { columns: 120, rows: 45 },
              actionRegistry: workspace.source.actionRegistry,
            });
            const text = () => renderer.screen.captureText();
            const click = async (name: string) => {
              assert.ok(
                (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
              );
              await renderer.user.idle();
            };
            const connection = await connectPrivateLocalService({
              socketPath: runtime.socketPath,
              credentialPath: runtime.credentialPaths.user,
            });
            try {
              const peer = createRemoteProfilePeer(connection);
              await peer.openWorkspace();
              const count = peer.listProfiles().length;
              await renderer.user.idle();
              assert.ok(
                (
                  await renderer.user.clickTarget(
                    renderer.screen.getByRole("textbox", { name: "Import file path" }),
                  )
                ).ok,
              );
              assert.ok((await renderer.user.fill(file)).ok);
              await click("Preview external configuration");
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => text().includes("invalid portable core profile"),
                "credential refusal",
              );
              assert.ok(!text().replace(/\s/gu, "").includes(apiKey));
              assert.ok(!text().includes("Confirm import"));
              await peer.openWorkspace();
              assert.equal(peer.listProfiles().length, count);
              assert.equal(readFileSync(file, "utf8"), source(apiKey));
              writeFileSync(file, source("ordinary-project"));
              await click("Preview external configuration");
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => text().includes("Confirm import"),
                "ordinary transport preview",
              );
              assert.match(text().replace(/\s/gu, ""), /ordinary-project/u);
              await click("Confirm import");
              await waitForNativeWorkspace(
                workspace,
                renderer,
                () => text().includes("Choose model"),
                "ordinary import",
              );
              const selected = (await peer.openWorkspace()).runtime.profile.id;
              assert.equal(peer.listProfiles().length, count + 1);
              assert.deepEqual((await peer.getMcpSettings(selected)).servers["local"]?.definition, {
                id: "local",
                name: "local",
                enabled: false,
                transport: {
                  kind: "stdio",
                  command: "/usr/bin/example",
                  argv: ["ordinary-project"],
                },
              });
              assert.equal(readFileSync(file, "utf8"), source("ordinary-project"));
            } finally {
              await connection.close();
              assert.ok(renderer.dispose().ok);
            }
          },
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

void test(
  "first run never repeats a profile creation whose outcome is unknown",
  { timeout: 80_000 },
  async () => {
    const service = await recordedServiceFixture("onboarding-unknown", "client.runtime.open");
    let onboarding: ReturnType<typeof createOnboarding> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    try {
      const initial = await service.peer.openWorkspace();
      let creates = 0;
      const createProfile = service.peer.createProfile.bind(service.peer);
      const peer = Object.assign(Object.create(service.peer) as typeof service.peer, {
        async createProfile(...args: Parameters<typeof createProfile>) {
          creates++;
          await createProfile(...args);
          // The runtime created it, but the acknowledgment is lost.
          throw new Error("transport closed");
        },
      });
      onboarding = createOnboarding({
        initial,
        peer,
        commandPeer: {
          setCommandApprovalMode: async () => {
            throw new Error("unexpected");
          },
        },
        onFinish: () => {},
      });
      renderer = renderView(onboarding.source, { viewport: { columns: 100, rows: 40 } });
      const view = renderer;
      await view.user.idle();
      assert.ok(
        (await view.user.clickTarget(view.screen.getByRole("radio", { name: "General" }))).ok,
      );
      await waitForNativeWorkspace(
        onboarding.source,
        view,
        () => view.screen.captureText().includes("outcome unknown"),
        "unknown creation outcome",
      );
      assert.equal(creates, 1);
      for (const name of ["General", "Review", "Planning", "Blank"])
        assert.equal(view.screen.queryByRole("radio", { name }), null, name);
      assert.equal(view.screen.queryByRole("button", { name: "Import file" }), null);
      assert.ok(view.screen.queryByRole("button", { name: /^Use / }));
      assert.ok(view.screen.getByRole("button", { name: "Skip this step" }));
      assert.equal(creates, 1);
    } finally {
      if (renderer) assert.equal(renderer.dispose().ok, true);
      onboarding?.dispose();
      await service.close();
    }
  },
);

void test(
  "first run keeps a definitive import refusal actionable",
  { timeout: 80_000 },
  async () => {
    const service = await recordedServiceFixture("onboarding-refused", "client.runtime.open");
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-onboarding-refused-"));
    let onboarding: ReturnType<typeof createOnboarding> | undefined;
    let renderer: ReturnType<typeof testRender> | undefined;
    try {
      const file = join(root, "profile.json");
      writeFileSync(
        file,
        JSON.stringify({
          format: "sypi-core-profile",
          version: 1,
          appearance: { theme: "dark" },
          instructions: { text: "Refused import" },
          skills: {},
        }),
      );
      const initial = await service.peer.openWorkspace();
      let imports = 0;
      const peer = Object.assign(Object.create(service.peer) as typeof service.peer, {
        async importProfile() {
          imports++;
          throw new PrivateRuntimeRpcError("profile import revalidation failed", -32602);
        },
      });
      onboarding = createOnboarding({
        initial,
        peer,
        commandPeer: {
          setCommandApprovalMode: async () => {
            throw new Error("unexpected");
          },
        },
        onFinish: () => {},
      });
      renderer = renderView(onboarding.source, { viewport: { columns: 100, rows: 40 } });
      const view = renderer;
      const click = async (name: string) =>
        assert.ok(
          (await view.user.clickTarget(view.screen.getByRole("button", { name }))).ok,
          name,
        );
      await view.user.idle();
      assert.ok(
        (
          await view.user.clickTarget(
            view.screen.getByRole("textbox", { name: "Import file path" }),
          )
        ).ok,
      );
      assert.ok((await view.user.fill(file)).ok);
      await click("Import file");
      await waitForNativeWorkspace(
        onboarding.source,
        view,
        () => view.screen.captureText().includes("Nothing committed"),
        "import preview",
      );
      await click("Confirm import");
      await waitForNativeWorkspace(
        onboarding.source,
        view,
        () => view.screen.captureText().includes("Import refused"),
        "import refusal",
      );
      assert.doesNotMatch(view.screen.captureText(), /outcome unknown/u);
      await click("Cancel import");
      await waitForNativeWorkspace(
        onboarding.source,
        view,
        () => !!view.screen.queryByRole("radio", { name: "General" }),
        "choices restored",
      );
      assert.ok(view.screen.getByRole("radio", { name: "Blank" }));
      assert.ok(view.screen.getByRole("button", { name: "Import file" }));
      assert.equal(imports, 1);
    } finally {
      if (renderer) assert.equal(renderer.dispose().ok, true);
      onboarding?.dispose();
      await service.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
