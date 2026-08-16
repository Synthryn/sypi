import { readFileSync } from "node:fs";
import { Check } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  CapabilityManifestSchema,
  CapabilityRegistry,
  createCoreCapabilityModules,
  inspectExtensions,
  type CapabilityError,
} from "./src/capabilities.ts";

describe("remote capability contract", () => {
  it("routes authenticated capability posts through the shared dispatcher", () => {
    for (const path of ["./src/server.ts", "./runtime/server.js"]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source).toContain(
        '(pathname === "/api/capabilities" || pathname === "/api/capabilities/invoke")',
      );
      expect(source).toContain("await this.invokeCapability(");
    }
  });

  it("describes host adapters and trust-gated actions with a strict manifest", () => {
    const modules = createCoreCapabilityModules({
      multiAgent: false,
      terminal: true,
      notifications: true,
      projectTrusted: false,
    });
    const registry = new CapabilityRegistry();
    for (const module of modules) registry.register({ module, invoke: () => ({ ok: true }) });
    const manifest = registry.manifest("0.2");
    expect(Check(CapabilityManifestSchema, manifest)).toBe(true);
    expect(manifest.modules.map((module) => module.id)).toEqual([
      "diff",
      "extensions",
      "files",
      "multi-agent",
      "notifications",
      "session",
      "terminal",
    ]);
    expect(manifest.modules.find((module) => module.id === "multi-agent")?.status).toBe(
      "unavailable",
    );
    expect(manifest.modules.find((module) => module.id === "multi-agent")).toMatchObject({
      label: "Multi-agent",
      enabled: false,
      available: false,
    });
    expect(
      manifest.modules
        .find((module) => module.id === "terminal")
        ?.actions.every((action) => !action.available),
    ).toBe(true);
  });

  it("discovers extension commands and tools without package-specific knowledge", () => {
    const metadata = inspectExtensions({
      getCommands: () => [
        {
          name: "checkpoint",
          description: "Save a checkpoint",
          sourceInfo: { source: "@synthryn/sypi-checkpoint" },
        },
      ],
      getAllTools: () => [
        {
          name: "review",
          description: "Review a change",
          sourceInfo: { source: "@synthryn/sypi-review" },
        },
      ],
    });
    expect(metadata).toEqual({
      commands: [
        {
          name: "checkpoint",
          description: "Save a checkpoint",
          source: "@synthryn/sypi-checkpoint",
        },
      ],
      tools: [
        {
          name: "review",
          description: "Review a change",
          source: "@synthryn/sypi-review",
        },
      ],
      sources: ["@synthryn/sypi-checkpoint", "@synthryn/sypi-review"],
    });
  });

  it("preserves the CLI command source kind", () => {
    expect(
      inspectExtensions({
        getCommands: () => [{ name: "review", source: "skill" }],
      }).commands,
    ).toEqual([{ name: "review", sourceKind: "skill" }]);
  });

  it("rejects unknown and unavailable capability actions", async () => {
    const modules = createCoreCapabilityModules({
      multiAgent: false,
      terminal: true,
      notifications: true,
      projectTrusted: true,
    });
    const registry = new CapabilityRegistry();
    const multiAgent = modules.find((module) => module.id === "multi-agent");
    if (multiAgent === undefined) throw new Error("multi-agent module missing");
    registry.register({ module: multiAgent, invoke: () => ({}) });
    await expect(registry.invoke("missing", "read", undefined)).rejects.toMatchObject({
      code: "unknown-module",
    } satisfies Partial<CapabilityError>);
    await expect(registry.invoke("multi-agent", "snapshot", undefined)).rejects.toMatchObject({
      code: "unavailable",
    } satisfies Partial<CapabilityError>);
  });
});
