import * as cryptoModule from "node:crypto";
import * as fileSystemModule from "node:fs/promises";
import processModule from "node:process";
import { pathToFileURL as pathToFileUrlModule } from "node:url";

import type { StdioInputStream, StdioOutputStream } from "@sytui/host-node";

interface ProcessRuntime {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  exitCode: number | undefined;
  readonly platform: string;
  readonly stderr: StdioOutputStream;
  readonly stdin: StdioInputStream;
  readonly stdout: StdioOutputStream;
  on(signal: "SIGINT" | "SIGTERM", listener: () => void): ProcessRuntime;
  removeListener(signal: "SIGINT" | "SIGTERM", listener: () => void): ProcessRuntime;
}

interface FileSystemRuntime {
  readonly mkdir: (path: URL, options: { readonly recursive: true }) => Promise<string | undefined>;
  readonly readFile: (path: URL, encoding: "utf8") => Promise<string>;
  readonly writeFile: (path: URL, data: string, encoding: "utf8") => Promise<void>;
}

interface HashRuntime {
  readonly update: (value: string, encoding: "utf8") => HashRuntime;
  readonly digest: (encoding: "hex") => string;
}

interface CryptoRuntime {
  readonly createHash: (algorithm: "sha256") => HashRuntime;
}

type PathToFileUrl = (path: string) => URL;

export const nodeProcess = requireProcessRuntime(processModule);
export const nodeFileSystem = requireFileSystemRuntime(fileSystemModule);
export const nodeCrypto = requireCryptoRuntime(cryptoModule);
export const pathToFileUrl = requirePathToFileUrl(pathToFileUrlModule);

function requireProcessRuntime(value: unknown): ProcessRuntime {
  if (!isProcessRuntime(value)) throw new Error("node process runtime is unavailable");
  return value;
}

function isProcessRuntime(value: unknown): value is ProcessRuntime {
  if (!isRecord(value)) return false;
  return (
    isStringArray(value.argv) &&
    isStringMap(value.env) &&
    isOptionalNumber(value.exitCode) &&
    typeof value.platform === "string" &&
    isInputStream(value.stdin) &&
    isOutputStream(value.stdout) &&
    isOutputStream(value.stderr) &&
    typeof value.on === "function" &&
    typeof value.removeListener === "function"
  );
}

function requireFileSystemRuntime(value: unknown): FileSystemRuntime {
  if (!isFileSystemRuntime(value)) throw new Error("node file system runtime is unavailable");
  return value;
}

function isFileSystemRuntime(value: unknown): value is FileSystemRuntime {
  if (!isRecord(value)) return false;
  return (
    typeof value.mkdir === "function" &&
    typeof value.readFile === "function" &&
    typeof value.writeFile === "function"
  );
}

function requireCryptoRuntime(value: unknown): CryptoRuntime {
  if (!isCryptoRuntime(value)) throw new Error("node crypto runtime is unavailable");
  return value;
}

function isCryptoRuntime(value: unknown): value is CryptoRuntime {
  return isRecord(value) && typeof value.createHash === "function";
}

function requirePathToFileUrl(value: unknown): PathToFileUrl {
  if (!isPathToFileUrl(value)) throw new Error("node URL runtime is unavailable");
  return value;
}

function isPathToFileUrl(value: unknown): value is PathToFileUrl {
  return typeof value === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isStringMap(value: unknown): value is Readonly<Record<string, string | undefined>> {
  if (!isRecord(value)) return false;
  return Object.values(value).every((entry) => entry === undefined || typeof entry === "string");
}

function isOptionalNumber(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}

function isInputStream(value: unknown): value is StdioInputStream {
  if (!isRecord(value)) return false;
  return (
    typeof value.on === "function" &&
    typeof value.removeListener === "function" &&
    typeof value.pause === "function" &&
    typeof value.resume === "function"
  );
}

function isOutputStream(value: unknown): value is StdioOutputStream {
  if (!isRecord(value)) return false;
  return (
    typeof value.on === "function" &&
    typeof value.removeListener === "function" &&
    typeof value.write === "function"
  );
}
