import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A test must not read, write or watch the settings, skills and prompts of the person running it.
const home = mkdtempSync(join(realpathSync(tmpdir()), "home-"));
process.env["HOME"] = home;
process.env["USERPROFILE"] = home;
Reflect.deleteProperty(process.env, "SYPI_HOME");
afterAll(() => rmSync(home, { recursive: true, force: true }));
