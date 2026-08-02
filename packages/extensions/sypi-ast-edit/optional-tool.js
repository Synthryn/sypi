import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

export const OPTIONAL_AST_GREP_TARGETS = Object.freeze({
  "darwin-arm64": Object.freeze({
    version: "0.45.0",
    asset: "app-aarch64-apple-darwin.zip",
    sha256: "ec2e3680f4f84c68b48420bcca01d21389787c7318b52083dde6f46ac12ad946",
  }),
  "darwin-x64": Object.freeze({
    version: "0.45.0",
    asset: "app-x86_64-apple-darwin.zip",
    sha256: "78d0d9db2f4dfd964fd313e70e92571c6d4204243ad8f3d0abbb2ffc56e45fc6",
  }),
  "linux-x64": Object.freeze({
    version: "0.45.0",
    asset: "app-x86_64-unknown-linux-gnu.zip",
    sha256: "78931ae35ebac33d9a72b3aecea3e3d62d6e5b0b718ac8bbedfbe69d68421e41",
  }),
  "linux-arm64": Object.freeze({
    version: "0.45.0",
    asset: "app-aarch64-unknown-linux-gnu.zip",
    sha256: "62b60892dafacfa76d6de87157659f880bbf85ff38bdab52db12f1f14ec60f94",
  }),
  "win32-x64": Object.freeze({
    version: "0.45.0",
    asset: "app-x86_64-pc-windows-msvc.zip",
    sha256: "a1b5b7c06994992755d4cd0b9cf10c2f4a6e7b4a82d2810edee5985a59f67ac5",
  }),
});

function hostTarget(os = platform(), cpu = arch()) {
  return `${os}-${cpu}`;
}

function archiveUrl(target) {
  return `https://github.com/ast-grep/ast-grep/releases/download/${target.version}/${target.asset}`;
}

function stateRoot(root = process.env.SYPI_CODING_AGENT_DIR) {
  return root === undefined || root === "" ? join(process.env.HOME ?? ".", ".sypi") : root;
}

function binaryName(target) {
  return target.startsWith("win32-") ? "ast-grep.exe" : "ast-grep";
}

export function optionalAstGrepPath(target = hostTarget(), root) {
  const contract = OPTIONAL_AST_GREP_TARGETS[target];
  if (contract === undefined) return undefined;
  return join(stateRoot(root), "edit", "ast-grep", contract.version, target, binaryName(target));
}

export function installedOptionalAstGrep(target = hostTarget(), root) {
  const path = optionalAstGrepPath(target, root);
  if (path === undefined || !existsSync(path)) return undefined;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size === 0) return undefined;
  if (!target.startsWith("win32-") && (stat.mode & 0o111) === 0) return undefined;
  return path;
}

function zipEntry(bytes, wanted) {
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset -= 1) {
    if (bytes.readUInt32LE(offset) !== 0x06054b50) continue;
    const entries = bytes.readUInt16LE(offset + 10);
    let central = bytes.readUInt32LE(offset + 16);
    for (let index = 0; index < entries; index += 1) {
      if (bytes.readUInt32LE(central) !== 0x02014b50)
        throw new Error("ast-grep archive has an invalid directory");
      const method = bytes.readUInt16LE(central + 10);
      const compressedSize = bytes.readUInt32LE(central + 20);
      const nameLength = bytes.readUInt16LE(central + 28);
      const extraLength = bytes.readUInt16LE(central + 30);
      const commentLength = bytes.readUInt16LE(central + 32);
      const local = bytes.readUInt32LE(central + 42);
      const name = bytes.subarray(central + 46, central + 46 + nameLength).toString("utf8");
      central += 46 + nameLength + extraLength + commentLength;
      if (name.split("/").at(-1) !== wanted) continue;
      if (bytes.readUInt32LE(local) !== 0x04034b50)
        throw new Error("ast-grep archive has an invalid entry");
      const localNameLength = bytes.readUInt16LE(local + 26);
      const localExtraLength = bytes.readUInt16LE(local + 28);
      const payload = bytes.subarray(
        local + 30 + localNameLength + localExtraLength,
        local + 30 + localNameLength + localExtraLength + compressedSize,
      );
      if (method === 0) return payload;
      if (method === 8) return inflateRawSync(payload);
      throw new Error(`ast-grep archive uses unsupported compression ${method}`);
    }
    break;
  }
  throw new Error(`ast-grep archive contains no ${wanted}`);
}

export function astGrepInstallRemedy() {
  return "ast-grep is not installed - run /ast-edit install to download the pinned optional tool, or install ast-grep on PATH";
}

export async function installOptionalAstGrep(options) {
  const targetName = options.target ?? hostTarget();
  const target = options.contract ?? OPTIONAL_AST_GREP_TARGETS[targetName];
  if (target === undefined)
    return {
      ok: false,
      message: `ast-grep has no pinned optional build for ${targetName} - install it on PATH`,
    };
  if (options.accepted !== true)
    return { ok: false, message: "ast-grep optional install cancelled" };
  const output = optionalAstGrepPath(targetName, options.root);
  if (output === undefined)
    return {
      ok: false,
      message: `ast-grep has no pinned optional build for ${targetName} - install it on PATH`,
    };
  const fetchImpl = options.fetch ?? fetch;
  let response;
  try {
    response = await fetchImpl(archiveUrl(target));
  } catch (error) {
    return {
      ok: false,
      message: `ast-grep download failed - retry /ast-edit install or install it on PATH: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!response.ok)
    return {
      ok: false,
      message: `ast-grep download returned ${response.status} - retry /ast-edit install or install it on PATH`,
    };
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== target.sha256)
    return {
      ok: false,
      message:
        "ast-grep download digest does not match the pinned release - retry later or install it on PATH",
    };
  let binary;
  try {
    binary = zipEntry(archive, binaryName(targetName));
  } catch (error) {
    return {
      ok: false,
      message: `ast-grep archive is invalid - retry /ast-edit install or install it on PATH: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const directory = dirname(output);
  mkdirSync(directory, { recursive: true });
  const staged = `${output}.tmp-${process.pid}`;
  try {
    writeFileSync(staged, binary, { mode: 0o700 });
    if (!targetName.startsWith("win32-")) chmodSync(staged, 0o700);
    renameSync(staged, output);
  } finally {
    rmSync(staged, { force: true });
  }
  return { ok: true, path: output, message: `ast-grep optional tool installed for ${targetName}` };
}
