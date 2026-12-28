/** A throwaway certificate and key for `localhost`, made for each test file so none is committed. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "sypi-https-"));
const files = [join(folder, "cert.pem"), join(folder, "key.pem")] as const;
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-nodes",
    "-days",
    "2",
    "-subj",
    "/CN=localhost",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-addext",
    "subjectAltName=DNS:localhost",
    "-out",
    files[0],
    "-keyout",
    files[1],
  ],
  { stdio: "pipe" },
);
export const [cert, key] = [readFileSync(files[0]), readFileSync(files[1])];
rmSync(folder, { recursive: true, force: true });
