import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const RUNTIME_PACKAGES = [
  "@sytui/controllers",
  "@sytui/core",
  "@sytui/extension-host",
  "@sytui/extension-sdk",
  "@sytui/host-node",
  "@sytui/jsx",
  "@sytui/spec",
  "@sytui/ui",
  "eventsource-parser",
  "sytui",
];

test("private pack imports the client and admits a profile from its runtime closure", async () => {
  const archive = process.env["SYPI_PACKED_PACKAGE"];
  assert.ok(archive, "SYPI_PACKED_PACKAGE must name the prepared npm pack archive");
  const packedArchive = resolve(ROOT, archive);
  assert.ok(existsSync(packedArchive), `packed artifact missing: ${packedArchive}`);

  const scratch = mkdtempSync(join(tmpdir(), "sypi-packed-package-"));
  const packageRoot = join(scratch, "package");
  let journal;
  try {
    execFileSync("tar", ["-xzf", packedArchive, "-C", scratch], {
      stdio: "pipe",
      timeout: 10_000,
    });
    assert.ok(existsSync(join(packageRoot, "dist/apps/tui/src/app/client-app.js")));
    assert.ok(existsSync(join(packageRoot, "dist/packages/client/src/session.js")));

    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
    assert.deepEqual([...manifest.bundleDependencies].toSorted(), [...RUNTIME_PACKAGES].toSorted());
    for (const name of RUNTIME_PACKAGES) {
      const dependency = join(packageRoot, "node_modules", ...name.split("/"));
      assert.ok(existsSync(join(dependency, "package.json")), `missing bundled dependency ${name}`);
      if (name.startsWith("@sytui/")) {
        assert.ok(existsSync(join(dependency, "LICENSE")), `missing ${name} license`);
        assert.ok(existsSync(join(dependency, "THIRD-PARTY-NOTICES")), `missing ${name} notices`);
      }
    }
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/testing")), false);
    assert.equal(existsSync(join(packageRoot, "node_modules/@sytui/primitives")), false);

    const client = await import(
      pathToFileURL(join(packageRoot, "dist/apps/tui/src/app/client-app.js")).href
    );
    assert.equal(typeof client.createClientWorkspace, "function");

    const { ProfileDraftCatalog } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/profiles/drafts.js")).href
    );
    const { RuntimeSubmissionAdmission } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/sessions/admission.js")).href
    );
    const { openJournal } = await import(
      pathToFileURL(join(packageRoot, "dist/packages/runtime/src/storage/journal.js")).href
    );
    const profileId = "profile-a";
    const profiles = new ProfileDraftCatalog({
      profiles: new Map([
        [
          profileId,
          {
            status: "available",
            definition: {
              id: profileId,
              displayName: "Profile A",
              revision: "saved:1",
              sections: { appearance: { local: { theme: "day" } } },
            },
          },
        ],
      ]),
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
    const scope = {
      identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
      clientId: "client-1",
      submissionId: "request-1",
    };
    journal = await openJournal(join(scratch, "journal.sqlite"));
    assert.equal(journal.build.sqliteVersion, "3.51.3");
    const result = await new RuntimeSubmissionAdmission({ profiles, journal }).admit({
      scope,
      profileId,
      message: { text: "packed core" },
    });
    assert.equal(result.status, "admitted");
    assert.equal(result.admission.profile.profile.sections.appearance.values.theme, "day");
    assert.equal(result.admission.sequence, "1");
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
});
