import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// The probe binary is prepared by the qualification runner; without it there is nothing to probe.
it.skipIf(process.env["SYPI_MACOS_AUTHORITY_PROBE"] === undefined)(
  "macOS synthetic authority probe reports qualified and missing cells",
  () => {
    expect(process.platform).toBe("darwin");
    const executable = process.env["SYPI_MACOS_AUTHORITY_PROBE"];
    expect(executable).toBeDefined();
    if (executable === undefined || !isAbsolute(executable)) {
      throw new Error("prepared macOS authority probe binary is unavailable");
    }
    const binary = lstatSync(executable);
    expect(binary.isFile()).toBe(true);
    expect(binary.isSymbolicLink()).toBe(false);
    const canonicalBinary = realpathSync(executable);
    expect(canonicalBinary).toBe(executable);

    const preparedInputsPath = process.env["SYPI_SELECTED_EXTERNAL_INPUTS"];
    if (preparedInputsPath === undefined) {
      throw new Error("runner did not provide its prepared external-input closure");
    }
    let preparedInputs: unknown;
    try {
      preparedInputs = JSON.parse(readFileSync(preparedInputsPath, "utf8"));
    } catch {
      throw new Error("runner prepared external-input closure is unreadable");
    }
    if (!Array.isArray(preparedInputs)) {
      throw new Error("runner prepared external-input closure is not an array");
    }
    const binaryEntries = preparedInputs.filter(
      (entry: unknown) => isRecord(entry) && entry["id"] === canonicalBinary,
    );
    if (
      binaryEntries.length !== 1 ||
      !isRecord(binaryEntries[0]) ||
      typeof binaryEntries[0]["sha256"] !== "string" ||
      !/^[a-f0-9]{64}$/u.test(binaryEntries[0]["sha256"])
    ) {
      throw new Error(
        "prepared external-input closure does not identify the probe binary exactly once",
      );
    }
    const preparedBinaryHash = binaryEntries[0]["sha256"];
    if (sha256(canonicalBinary) !== preparedBinaryHash) {
      throw new Error("probe binary hash differs from its prepared external-input identity");
    }

    const privateTempRoot = dirname(executable);
    const currentUID = process.getuid?.();
    if (currentUID === undefined) {
      throw new Error("current account identity is unavailable for private report storage");
    }
    const pathFromRepository = relative(realpathSync(process.cwd()), privateTempRoot);
    const privateTempStats = lstatSync(privateTempRoot);
    if (
      pathFromRepository === "" ||
      (!pathFromRepository.startsWith(`..${sep}`) &&
        pathFromRepository !== ".." &&
        !isAbsolute(pathFromRepository)) ||
      !privateTempStats.isDirectory() ||
      privateTempStats.isSymbolicLink() ||
      privateTempStats.uid !== currentUID ||
      (privateTempStats.mode & 0o777) !== 0o700
    ) {
      throw new Error(
        "native report destination is not a private external directory owned by this account",
      );
    }
    const nativeReportPath = join(privateTempRoot, "native-report.json");
    if (existsSync(nativeReportPath)) {
      throw new Error("private native report already exists; refusing to overwrite it");
    }
    const temporaryDirectory = join(privateTempRoot, "tmp");
    const homeDirectory = join(privateTempRoot, "home");
    expect(lstatSync(temporaryDirectory).isDirectory()).toBe(true);
    expect(lstatSync(homeDirectory).isDirectory()).toBe(true);

    const result = spawnSync(executable, [], {
      encoding: "buffer",
      timeout: 15_000,
      maxBuffer: 32 * 1024,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        HOME: homeDirectory,
        LC_ALL: "C",
        PATH: "/usr/bin:/bin",
        TMPDIR: temporaryDirectory,
      },
    });
    writeFileSync(nativeReportPath, result.stdout, { flag: "wx", mode: 0o600 });
    const nativeReport = lstatSync(nativeReportPath);
    if (
      !nativeReport.isFile() ||
      nativeReport.isSymbolicLink() ||
      nativeReport.uid !== currentUID ||
      (nativeReport.mode & 0o777) !== 0o600
    ) {
      throw new Error("native report artifact did not remain a private owned file");
    }
    const binaryHashAfter = sha256(canonicalBinary);
    if (binaryHashAfter !== preparedBinaryHash) {
      throw new Error("probe binary changed during execution");
    }
    const spawnErrorCode =
      result.error !== undefined && "code" in result.error && typeof result.error.code === "string"
        ? result.error.code
        : undefined;
    let report: unknown;
    try {
      report = JSON.parse(result.stdout.toString("utf8").trim());
    } catch {
      throw new Error(
        `macOS authority probe returned no JSON (status=${result.status}, signal=${result.signal}, error=${spawnErrorCode ?? "none"}, stderr=${result.stderr.toString("utf8").slice(-2048)})`,
      );
    }

    expect(spawnErrorCode).not.toBe("ETIMEDOUT");
    expect(result.status).toBe(0);
    expect(report).toMatchObject({
      scope: "synthetic native primitive feasibility only",
      qualifiedFor:
        "Secure Enclave signing, noninteractive access-control evaluation, and bounded synthetic file tampering only",
      status: "qualified",
      secureEnclaveAvailable: true,
      nonPersistentCreationRequested: true,
      signature: {
        controlVerified: true,
        mutatedCanonicalBytesRejected: true,
        privateKeyExported: false,
      },
      presence: {
        interactivityAllowed: false,
        operation: "useKeySign",
        outcome: "refusedWithoutInteraction",
        keySignatureAttempted: false,
      },
      cleanup: "complete",
      sameAccountFixtureTamper: {
        currentAccountOwnsFixture: true,
        fixtureDirectoryIsPrivate: true,
        writerProcess: "same-uid-child-in-selected-process-group",
        writerProcessInParentGroup: true,
        writerProcessReaped: true,
        codeChanged: true,
        stateChanged: true,
        cleanupComplete: true,
      },
      cells: {
        trustedCodeAndLoadedCode: "unqualified",
        approvalUIAndInput: "unqualified",
        credentials: "unqualified",
        ipc: "unqualified",
        canonicalPendingOperation: "unqualified",
        consentAndRevocation: "unqualified",
      },
      sameAccountAdversaryGuarantee: "unqualified",
    });
  },
);
