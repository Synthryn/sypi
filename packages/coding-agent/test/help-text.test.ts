import { describe, expect, it } from "vitest";
import { formatHelp } from "../src/cli/help-text.ts";

describe("CLI help", () => {
  it("keeps root help focused on entry points and useful options", () => {
    const help = formatHelp();

    expect(help).toContain("sypi help [command]");
    expect(help).toContain("Start a session");
    expect(help).toContain("Common options");
    expect(help).toContain("credentials");
    expect(help).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(help).not.toContain("Built-in Tool Names:");
    expect(help).not.toContain("Examples:");
  });
});
