import {
  type ExecutionEnv,
  ExecutionError,
  err,
  FileError,
  type FileInfo,
  type Result,
  type ShellExecOptions,
} from "../types.ts";

const FILESYSTEM_UNAVAILABLE_MESSAGE =
  "Filesystem access is unavailable in this execution environment. Configure an ExecutionEnv with filesystem access.";
const SHELL_UNAVAILABLE_MESSAGE =
  "Shell execution is unavailable in this execution environment. Configure an ExecutionEnv with shell access.";

/** An execution environment that deterministically denies filesystem and shell access. */
export class UnavailableExecutionEnv implements ExecutionEnv {
  readonly cwd: string;

  constructor(options: { cwd: string }) {
    this.cwd = options.cwd;
  }

  async absolutePath(path: string): Promise<Result<string, FileError>> {
    return this.fileUnavailable(path);
  }

  async joinPath(parts: string[]): Promise<Result<string, FileError>> {
    return this.fileUnavailable(parts.join("/"));
  }

  async readTextFile(path: string): Promise<Result<string, FileError>> {
    return this.fileUnavailable(path);
  }

  async readTextLines(path: string): Promise<Result<string[], FileError>> {
    return this.fileUnavailable(path);
  }

  async readBinaryFile(path: string): Promise<Result<Uint8Array, FileError>> {
    return this.fileUnavailable(path);
  }

  async writeFile(path: string, _content: string | Uint8Array): Promise<Result<void, FileError>> {
    return this.fileUnavailable(path);
  }

  async appendFile(path: string, _content: string | Uint8Array): Promise<Result<void, FileError>> {
    return this.fileUnavailable(path);
  }

  async fileInfo(path: string): Promise<Result<FileInfo, FileError>> {
    return this.fileUnavailable(path);
  }

  async listDir(path: string): Promise<Result<FileInfo[], FileError>> {
    return this.fileUnavailable(path);
  }

  async canonicalPath(path: string): Promise<Result<string, FileError>> {
    return this.fileUnavailable(path);
  }

  async exists(path: string): Promise<Result<boolean, FileError>> {
    return this.fileUnavailable(path);
  }

  async createDir(path: string): Promise<Result<void, FileError>> {
    return this.fileUnavailable(path);
  }

  async remove(path: string): Promise<Result<void, FileError>> {
    return this.fileUnavailable(path);
  }

  async createTempDir(): Promise<Result<string, FileError>> {
    return this.fileUnavailable();
  }

  async createTempFile(): Promise<Result<string, FileError>> {
    return this.fileUnavailable();
  }

  async exec(
    _command: string,
    _options?: ShellExecOptions,
  ): Promise<Result<{ stdout: string; stderr: string; exitCode: number }, ExecutionError>> {
    return err(new ExecutionError("shell_unavailable", SHELL_UNAVAILABLE_MESSAGE));
  }

  async cleanup(): Promise<void> {}

  private fileUnavailable<T>(path?: string): Result<T, FileError> {
    return err(new FileError("not_supported", FILESYSTEM_UNAVAILABLE_MESSAGE, path));
  }
}
