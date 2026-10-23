import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { previewExternalImport } from "./external-import.ts";
import { parsePortableCoreProfile } from "./import-export.ts";
import { resolveProfile, type ResolutionInput } from "./resolve.ts";

it("offline format fixtures preview independent instructions skills and disabled MCP without secrets or source mutation", async () => {
  const root = await mkdtemp(join(tmpdir(), "sypi-migration-"));
  try {
    const file = join(root, "servers.json");
    const fixture = JSON.stringify({
      mcpServers: {
        local: {
          command: "/usr/bin/example",
          args: ["--read-only"],
          env: { API_KEY: "synthetic-private-value" },
          extra: true,
        },
        remote: {
          url: "https://example.invalid/mcp",
          headers: { Authorization: "synthetic-private-header" },
        },
        unsafe: { url: "https://example.invalid/mcp?token=synthetic-private-query" },
      },
      hooks: { command: "never run" },
    });
    await writeFile(file, fixture);
    const preview = await previewExternalImport(file);
    expect(preview.servers.map((server) => [server.id, server.enabled])).toEqual([
      ["local", false],
      ["remote", false],
    ]);
    expect(preview.mapped).toHaveLength(2);
    expect(preview.unsupported).toEqual(["hooks", "mcpServers.local.extra"]);
    expect(preview.secretReferences).toEqual([
      "mcpServers.local.env.API_KEY: referenced only, never imported",
      "mcpServers.remote.headers.Authorization: referenced only, never imported",
      "mcpServers.unsafe: secret-like transport omitted; configure it separately",
    ]);
    expect(JSON.stringify(preview)).not.toContain("synthetic-private");
    expect(await readFile(file, "utf8")).toBe(fixture);
    const text = join(root, "instructions.md");
    await writeFile(text, "Explain changes clearly.");
    expect((await previewExternalImport(text)).document.instructions.text).toBe(
      "Explain changes clearly.",
    );
    expect(await readFile(text, "utf8")).toBe("Explain changes clearly.");
    const skills = join(root, "skills");
    await mkdir(join(skills, "review"), { recursive: true });
    const skill = "---\nname: review\ndescription: Review changes\n---\nRead changes carefully.";
    await writeFile(join(skills, "review", "SKILL.md"), skill);
    const skillPreview = await previewExternalImport(skills);
    expect(skillPreview.document.instructions.text.trim()).toBe("Read changes carefully.");
    expect(skillPreview.document.instructions.text).not.toContain("description:");
    expect(skillPreview.unsupported[0]).toContain(
      "scripts, assets and tool permissions are not imported",
    );
    expect(await readFile(join(skills, "review", "SKILL.md"), "utf8")).toBe(skill);
    await writeFile(text, "API_KEY=synthetic-private-value");
    const secret = await previewExternalImport(text);
    expect(secret.document.instructions.text).toBe("");
    expect(secret.secretReferences).toHaveLength(1);
    expect(JSON.stringify(secret)).not.toContain("synthetic-private-value");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("omits credential assignments and provider keys from instruction and skill previews", async () => {
  const root = await mkdtemp(join(tmpdir(), "sypi-private-import-"));
  try {
    const text = join(root, "instructions.md");
    const skills = join(root, "skills");
    await mkdir(join(skills, "review"), { recursive: true });
    for (const secret of [
      "refresh_token=opaque123",
      'token: "opaque123"',
      "CLIENT_SECRET='opaque123'",
      "password = opaque123",
      "ghp_abcdefghijklmnopqrstuv",
      "sk-abcdefghijklmnopqrstuv",
      "AIzaabcdefghijklmnopqrstuv",
    ]) {
      await writeFile(text, secret);
      await writeFile(
        join(skills, "review", "SKILL.md"),
        `---\nname: review\ndescription: Review changes\n---\n${secret}`,
      );
      for (const source of [text, skills]) {
        const preview = await previewExternalImport(source);
        expect(preview.document.instructions.text).toBe("");
        expect(JSON.stringify(preview)).not.toContain(secret);
        expect(preview.secretReferences.length).toBeGreaterThan(0);
      }
    }
    await writeFile(text, "Explain token limits and refresh the documentation.");
    expect((await previewExternalImport(text)).document.instructions.text).toBe(
      "Explain token limits and refresh the documentation.",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("distinguishes oversized and unreadable sources from malformed JSON", async () => {
  const root = await mkdtemp(join(tmpdir(), "sypi-import-errors-"));
  try {
    const file = join(root, "servers.json");
    await writeFile(file, " ".repeat(1_048_577));
    await expect(previewExternalImport(file)).rejects.toThrow("at most 1 MiB");
    await rm(file);
    await expect(previewExternalImport(file)).rejects.toThrow("readable");
    await writeFile(file, "{");
    await expect(previewExternalImport(file)).rejects.toThrow("fix JSON syntax");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("portable import errors name the invalid field and a correction", () => {
  const document = {
    format: "sypi-core-profile",
    version: 1,
    appearance: { theme: "dark" },
    instructions: { text: "safe" },
    skills: {},
  };
  expect(() => parsePortableCoreProfile({ ...document, appearance: { theme: "invalid" } })).toThrow(
    "appearance.theme: choose light or dark",
  );
  expect(() => parsePortableCoreProfile({ ...document, instructions: { text: 42 } })).toThrow(
    "instructions.text: use text",
  );
  expect(() =>
    parsePortableCoreProfile({ ...document, skills: { selectedSkillIds: ["same", "same"] } }),
  ).toThrow("skills.selectedSkillIds: remove duplicates");
});

it("blank resolution excludes configured authority and plugin state while explicit follow permits sharing", () => {
  const input: ResolutionInput = {
    profileId: "blank",
    profiles: new Map([
      [
        "blank",
        {
          status: "available",
          definition: { id: "blank", displayName: "Blank", revision: "1", sections: {} },
        },
      ],
      [
        "source",
        {
          status: "available",
          definition: {
            id: "source",
            displayName: "Source",
            revision: "1",
            sections: {
              authReferences: { local: { credential: "selected", model: "chosen" } },
              pluginConfiguration: { local: { example: { state: "owned" } } },
            },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: {
        kind: "object",
        fields: {
          credential: { kind: "string", binding: "credential" },
          model: { kind: "string", binding: "model" },
        },
      },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "1",
      sections: {
        authReferences: { credential: "selected", model: "chosen" },
        pluginConfiguration: { leaked: { state: true } },
        appearance: {},
        permissionRequests: {},
      },
    },
    configured: {
      revision: "2",
      sections: {
        authReferences: { credential: "selected" },
        pluginConfiguration: { configuredLeak: { state: true } },
      },
    },
    bindings: { credential: new Set(["selected"]), model: new Set(["chosen"]) },
  };
  const blank = resolveProfile(input);
  expect(blank.sections.authReferences.values).toEqual({});
  expect(blank.sections.pluginConfiguration.values).toEqual({});
  const followed = resolveProfile({
    ...input,
    draft: {
      revision: "1",
      sections: {
        authReferences: {
          source: { kind: "follow", profileId: "source", section: "authReferences" },
        },
        pluginConfiguration: {
          source: { kind: "follow", profileId: "source", section: "pluginConfiguration" },
        },
      },
    },
  });
  expect(followed.draftError).toBeUndefined();
  expect(followed.sections.authReferences.values).toEqual({
    credential: "selected",
    model: "chosen",
  });
  expect(followed.sections.pluginConfiguration.values).toEqual({ example: { state: "owned" } });
});
