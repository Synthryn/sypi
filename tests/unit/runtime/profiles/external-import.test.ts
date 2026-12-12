import { constants, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import * as fs from "node:fs/promises";
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { previewExternalImport } from "../../../../packages/runtime/src/profiles/external-import.ts";
import { parsePortableCoreProfile } from "../../../../packages/runtime/src/profiles/import-export.ts";
import {
  resolveProfile,
  type ResolutionInput,
} from "../../../../packages/runtime/src/profiles/resolve.ts";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
}));

it("offline format fixtures preview independent instructions skills and disabled MCP without secrets or source mutation", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-migration-"));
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
    expect(preview.mapped).toHaveLength(3);
    expect(preview.mapped[0]).toContain("inactive hook (never executed)");
    expect(preview.unsupported).toEqual([
      "hooks.command: source value not imported",
      "mcpServers.local.extra",
    ]);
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
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-private-import-"));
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
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-import-errors-"));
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

it("previews selected structural settings without activating authority or exposing credentials", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-settings-preview-"));
  try {
    const selected = join(root, "selected.json");
    const other = join(root, "other.json");
    await writeFile(other, JSON.stringify({ model: "unselected-model" }));
    const source = JSON.stringify({
      model: "example/small",
      provider: {
        example: {
          options: {
            baseURL: "https://example.invalid/v1",
            apiKey: "synthetic-private-value",
            extra: true,
          },
          models: { small: {} },
        },
      },
      permission: { bash: "ask", edit: { "*": "deny" } },
      permissions: { allow: ["Read"], deny: ["Write"] },
      agents: { helper: { description: "Read-only helper" } },
      hooks: { BeforeTool: [{ command: `touch ${join(root, "must-not-exist")}` }] },
      agent: {
        reader: { model: "example/small", prompt: "Read carefully.", tools: { write: false } },
      },
      apiKey: "synthetic-private-value",
      unknown: { nested: true },
      version: 999,
    });
    await writeFile(selected, source);
    const before = await stat(selected);
    const preview = await previewExternalImport(selected);
    const encoded = JSON.stringify(preview);
    expect(encoded).not.toContain("synthetic-private-value");
    expect(encoded).not.toContain("unselected-model");
    expect(encoded).not.toContain("touch ");
    expect(preview.mapped).toEqual(
      expect.arrayContaining([
        expect.stringContaining("model → example/small"),
        expect.stringContaining("provider.example.options.baseURL → https://example.invalid/v1"),
        expect.stringContaining("permission.bash → ask"),
        expect.stringContaining("permission request (not a grant)"),
        expect.stringContaining("hook (never executed)"),
        expect.stringContaining("agent.reader.prompt → Read carefully."),
        expect.stringContaining("permissions.allow.0 → Read"),
        expect.stringContaining("permissions.deny.0 → Write"),
        expect.stringContaining("agents.helper.description → Read-only helper"),
      ]),
    );
    expect(preview.unsupported).toEqual(
      expect.arrayContaining([
        "provider.example.options.extra",
        "provider.example.models",
        "permission.edit.*",
        "hooks.BeforeTool.0",
        "agent.reader.tools",
        "unknown",
        "version",
      ]),
    );
    expect(preview.secretReferences).toEqual([
      "provider.example.options.apiKey: key present: requires explicit import into the credential store; use Provider login → API key → Save API key separately",
      "apiKey: key present: requires explicit import into the credential store; use Provider login → API key → Save API key separately",
    ]);
    expect(preview.document.instructions.text).toBe("");
    expect(preview.servers).toEqual([]);
    const after = await stat(selected);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.mode).toBe(before.mode);
    expect(
      createHash("sha256")
        .update(await readFile(selected))
        .digest("hex"),
    ).toBe(createHash("sha256").update(source).digest("hex"));
    await expect(stat(join(root, "must-not-exist"))).rejects.toMatchObject({ code: "ENOENT" });
    const alias = join(root, "alias.json");
    await symlink(selected, alias);
    await expect(previewExternalImport(alias)).rejects.toThrow("not a symbolic link");
    await writeFile(selected, JSON.stringify({ provider: [] }));
    await expect(previewExternalImport(selected)).rejects.toThrow("provider: use a JSON object");
    await writeFile(selected, JSON.stringify({ future: { model: "do-not-guess" }, version: 999 }));
    const unknown = await previewExternalImport(selected);
    expect(unknown.mapped).toEqual([]);
    expect(unknown.unsupported).toEqual(["future", "version"]);
    await writeFile(
      selected,
      JSON.stringify({
        model: "synthetic-private-value",
        provider: {
          example: {
            options: {
              baseURL: "https://example.invalid/v1?auth=opaque",
              apiKey: "synthetic-private-value",
            },
          },
        },
        hooks: { event: { command: "synthetic-private-value" } },
      }),
    );
    const privatePreview = await previewExternalImport(selected);
    expect(JSON.stringify(privatePreview)).not.toContain("synthetic-private-value");
    expect(JSON.stringify(privatePreview)).not.toContain("auth=opaque");
    expect(privatePreview.unsupported).toContain(
      "model: invalid or credential-bearing value omitted",
    );
    expect(privatePreview.unsupported).toContain(
      "provider.example.options.baseURL: invalid or credential-bearing URL omitted",
    );
    let deep: unknown = {};
    for (let index = 0; index < 34; index++) deep = { nested: deep };
    await writeFile(selected, JSON.stringify(deep));
    await expect(previewExternalImport(selected)).rejects.toThrow("at most 32 levels");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("omits structured credential components while preserving harmless proposals", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-components-"));
  try {
    const file = join(root, "settings.json");
    for (const settings of [
      { headers: { Authorization: "Bearer opaque-client-value" } },
      { headers: { Authorization: "Bearer opaque-client-value " } },
      { headers: { Authorization: " \tBearer \t  opaque-client-value \r\n" } },
      { headers: { Authorization: "Custom opaque-client-value" } },
      { headers: { "X-API-Key": " opaque-client-value " } },
      {
        headers: {
          Authorization: `Basic ${Buffer.from("reader:opaque-client-value").toString("base64")}`,
        },
      },
      {
        headers: {
          Authorization: ` \tBasic \t ${Buffer.from("reader:opaque-client-value").toString("base64")} \r\n`,
        },
      },
      { env: { AUTH: "Bearer opaque-client-value" } },
      { env: { AUTH: "API_KEY=opaque-client-value" } },
      { endpoint: "https://reader:opaque-client-value@example.invalid/v1" },
      { endpoint: "https://opaque-client-value:password@example.invalid/v1" },
      { endpoint: "https://example.invalid/v1?access_token=opaque-client-value" },
      { endpoint: "https://example.invalid/v1?auth=opaque-client-value" },
      { endpoint: "https://example.invalid/v1?token=opaque%2Dclient%2Dvalue" },
    ]) {
      await writeFile(
        file,
        JSON.stringify({
          ...settings,
          model: "opaque-client-value",
          agents: { helper: { description: "Harmless description", model: "example/small" } },
          "opaque-client-value": true,
          mcpServers: {
            safe: { command: "/usr/bin/example", args: ["--read-only"] },
            unsafe: { command: "/usr/bin/example", args: ["opaque-client-value"] },
            "opaque-client-value": { command: "/usr/bin/example" },
          },
        }),
      );
      const preview = await previewExternalImport(file);
      expect(JSON.stringify(preview)).not.toContain("opaque-client-value");
      expect(preview.unsupported).toContain("model: invalid or credential-bearing value omitted");
      expect(preview.mapped).toContain(
        "agents.helper.description → Harmless description (preview only; configure separately, not imported)",
      );
      expect(preview.mapped).toContain(
        "agents.helper.model → example/small (preview only; configure separately, not imported)",
      );
      expect(preview.servers.map((server) => server.id)).toEqual(["safe"]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("matches short collected secrets exactly without rejecting harmless substrings", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-short-components-"));
  try {
    const file = join(root, "settings.json");
    for (const secret of ["1", "tiny"]) {
      await writeFile(
        file,
        JSON.stringify({
          env: { DEBUG: secret },
          model: `example/model-${secret}`,
          agents: { helper: { description: ` \t${secret}\r\n` } },
          mcpServers: {
            [`server-${secret}`]: { command: "/usr/bin/example", args: ["--port", "1234"] },
            [secret]: { command: "/usr/bin/example" },
            exact: { command: "/usr/bin/example", args: [` \t${secret}\r\n`] },
          },
        }),
      );
      const preview = await previewExternalImport(file);
      expect(preview.servers).toEqual([
        expect.objectContaining({
          id: `server-${secret}`,
          transport: { kind: "stdio", command: "/usr/bin/example", argv: ["--port", "1234"] },
        }),
      ]);
      expect(preview.mapped).toContain(
        `model → example/model-${secret} (preview only; configure separately, not imported)`,
      );
      expect(preview.unsupported).toContain(
        "agents.helper.description: invalid or credential-bearing value omitted",
      );
      expect(preview.secretReferences).toEqual(
        expect.arrayContaining([
          expect.stringContaining("credential-bearing server identifier omitted"),
          "mcpServers.exact: secret-like transport omitted; configure it separately",
        ]),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("omits short credentials from credential-named fields wherever they are embedded", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-short-credential-"));
  try {
    const file = join(root, "settings.json");
    await writeFile(
      file,
      JSON.stringify({
        apiKey: "aB3d5F",
        env: { DEBUG: "1" },
        model: "example/model-aB3d5F",
        mcpServers: {
          harmless: { command: "/usr/bin/example", args: ["--port", "1234"] },
          embedded: { command: "/usr/bin/example", args: ["prefix-aB3d5F-suffix"] },
          "id-aB3d5F": { command: "/usr/bin/example" },
        },
      }),
    );
    const preview = await previewExternalImport(file);
    expect(JSON.stringify(preview)).not.toContain("aB3d5F");
    expect(preview.servers).toEqual([
      expect.objectContaining({
        id: "harmless",
        transport: { kind: "stdio", command: "/usr/bin/example", argv: ["--port", "1234"] },
      }),
    ]);
    expect(preview.secretReferences).toEqual(
      expect.arrayContaining([
        expect.stringContaining("credential-bearing server identifier omitted"),
        "mcpServers.embedded: secret-like transport omitted; configure it separately",
      ]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("omits decoded escaped credentials from MCP transports and preserves harmless servers", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-escaped-components-"));
  try {
    const file = join(root, "settings.json");
    for (const secret of [
      "opaque\\client\\value",
      'opaque"client"value',
      "opaque\nclient\tvalue",
    ]) {
      await writeFile(
        file,
        JSON.stringify({
          apiKey: secret,
          mcpServers: {
            safe: { command: "/usr/bin/example", args: ["--read-only"] },
            exact: { command: "/usr/bin/example", args: [secret] },
            substring: { command: "/usr/bin/example", args: [`prefix-${secret}-suffix`] },
          },
        }),
      );
      const preview = await previewExternalImport(file);
      expect(preview.servers).toEqual([
        expect.objectContaining({
          id: "safe",
          transport: { kind: "stdio", command: "/usr/bin/example", argv: ["--read-only"] },
        }),
      ]);
      const strings: string[] = [];
      const collectStrings = (value: unknown) => {
        if (typeof value === "string") strings.push(value);
        else if (value && typeof value === "object") Object.values(value).forEach(collectStrings);
      };
      collectStrings(preview);
      expect(strings).not.toEqual(expect.arrayContaining([expect.stringContaining(secret)]));
      expect(preview.secretReferences).toContain(
        "mcpServers.exact: secret-like transport omitted; configure it separately",
      );
      expect(preview.secretReferences).toContain(
        "mcpServers.substring: secret-like transport omitted; configure it separately",
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses credential-bearing server identities and sanitizes malformed settings diagnostics", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-identities-"));
  try {
    const file = join(root, "settings.json");
    for (const definition of [{ command: "/usr/bin/example" }, null]) {
      await writeFile(
        file,
        JSON.stringify({
          apiKey: "opaque-client-value",
          mcpServers: {
            "opaque-client-value": definition,
            safe: { command: "/usr/bin/example" },
          },
        }),
      );
      const preview = await previewExternalImport(file);
      expect(preview.servers.map((server) => [server.id, server.name])).toEqual([["safe", "safe"]]);
      expect(JSON.stringify(preview)).not.toContain("opaque-client-value");
      expect(preview.secretReferences).toContain(
        "mcpServers.[credential omitted]: credential-bearing server identifier omitted",
      );
    }
    await writeFile(file, JSON.stringify({ apiKey: "permission", permission: [] }));
    await expect(previewExternalImport(file)).rejects.toThrow(
      "[credential omitted]: use a JSON object",
    );
    await writeFile(
      file,
      JSON.stringify({
        apiKey: "safe",
        mcpServers: { safe: { command: "/usr/bin/example" }, ordinary: { env: null } },
      }),
    );
    await expect(previewExternalImport(file)).rejects.toThrow(
      "mcpServers.ordinary.env: use a JSON object",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses source replacement between inspection and opening", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-source-race-"));
  const originalLstat = fs.lstat;
  try {
    const file = join(root, "instructions.md");
    const replacement = join(root, "replacement.md");
    await writeFile(replacement, "Replacement text");
    for (const kind of ["symlink", "regular"]) {
      await writeFile(file, "Original text");
      let inspections = 0;
      const spy = vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
        const info = await originalLstat(...args);
        if (args[0] === file && ++inspections === 2) {
          if (kind === "symlink") {
            await rm(file);
            await symlink(replacement, file);
          } else {
            // A file deleted and recreated in place can reuse the inode on Linux; that
            // copy is indistinguishable and harmless because every check reruns on the
            // opened handle. A different file renamed over the original must be refused.
            const swap = join(root, "swap.md");
            await writeFile(swap, "Swapped text!");
            await fs.rename(swap, file);
          }
        }
        return info;
      });
      try {
        await expect(previewExternalImport(file)).rejects.toThrow(/source:/u);
      } finally {
        spy.mockRestore();
        await rm(file);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")(
  "promptly refuses a writerless FIFO swapped in after source inspection",
  async () => {
    const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-source-fifo-"));
    const file = join(root, "instructions.md");
    const originalLstat = fs.lstat;
    const originalOpen = fs.open;
    const deadline = new AbortController();
    let pending: Promise<unknown> | undefined;
    let swapped = false;
    let inspections = 0;
    const spy = vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
      const info = await originalLstat(...args);
      if (args[0] === file && ++inspections === 2) {
        await rm(file);
        execFileSync("mkfifo", [file], { timeout: 1_000 });
        swapped = true;
      }
      return info;
    });
    try {
      await writeFile(file, "Original text");
      pending = previewExternalImport(file).then(
        () => "accepted",
        (error: unknown) => error,
      );
      // A real deadline detects an OS open blocked on a writerless FIFO.
      const result = await Promise.race([
        pending,
        delay(1_000, "timeout", { signal: deadline.signal }),
      ]);
      expect(swapped).toBe(true);
      expect(result).toBeInstanceOf(TypeError);
      expect((result as Error).message).toContain("unchanged regular UTF-8 file");
    } finally {
      deadline.abort();
      spy.mockRestore();
      // Release a blocking reader on regression so the failed test leaves no pending I/O.
      if (swapped) {
        const rescue = await originalOpen(file, constants.O_RDWR | constants.O_NONBLOCK);
        await pending;
        await rescue.close();
      }
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("caps handle reads when a source grows after handle inspection", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-source-growth-"));
  const originalOpen = fs.open;
  try {
    const file = join(root, "instructions.md");
    await writeFile(file, "Original text");
    const readLengths: number[] = [];
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await originalOpen(...args);
      const originalStat = handle.stat.bind(handle);
      vi.spyOn(handle, "stat").mockImplementation(async () => {
        const info = await originalStat();
        await writeFile(file, "x".repeat(1_048_578));
        return info;
      });
      const originalRead = handle.read.bind(handle);
      vi.spyOn(handle, "read").mockImplementation(
        async (...readArgs: Parameters<typeof handle.read>) => {
          if (ArrayBuffer.isView(readArgs[0])) readLengths.push(readArgs[0].byteLength);
          return originalRead(...readArgs);
        },
      );
      return handle;
    });
    try {
      await expect(previewExternalImport(file)).rejects.toThrow("at most 1 MiB");
      expect(readLengths.length).toBeGreaterThan(0);
      expect(Math.max(...readLengths)).toBe(1_048_577);
    } finally {
      spy.mockRestore();
    }
    const control = join(root, "settings.json");
    await writeFile(control, JSON.stringify({ model: "example/small" }).padEnd(1_048_576, " "));
    expect((await previewExternalImport(control)).mapped).toContain(
      "model → example/small (preview only; configure separately, not imported)",
    );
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
