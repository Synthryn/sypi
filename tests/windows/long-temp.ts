import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

// The hosted machine's TEMP is a short name (`RUNNER~1`), and tests compare paths they build from it
// with the long names SyPi reports. `tests/windows/paths.test.ts` covers the other spellings.
export function useLongTemp(): void {
  const temporary = realpathSync.native(tmpdir());
  process.env["TEMP"] = temporary;
  process.env["TMP"] = temporary;
}
