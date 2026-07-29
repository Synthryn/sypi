/**
 * Keyring-backed AuthStorageBackend: the OS credential store holds the whole
 * auth document, with FileAuthStorageBackend underneath for locking and for
 * machines where no credential store is reachable (ssh, cron, headless Linux).
 *
 * The file backend is not a second copy. Once the keyring accepts the document
 * the file is blanked, so a plaintext copy never lingers beside a keyring that
 * is supposed to be protecting it; a machine that cannot reach the store falls
 * back to the same 0600 file the product has always used.
 */

import { createRequire } from "module";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import type { AuthStorageBackend } from "./auth-storage.ts";
import { FileAuthStorageBackend } from "./auth-storage.ts";
import { getAgentDir } from "../config.ts";
import { normalizePath } from "../utils/paths.ts";

/** Credential-store selection, read from global settings only. */
export type CredentialStoreMode = "auto" | "keyring" | "file";

const CREDENTIAL_STORE_MODES: readonly CredentialStoreMode[] = ["auto", "keyring", "file"];

/**
 * Per-invocation override for a non-interactive context. Reading the platform
 * store can put a modal prompt in front of the user, which a test runner or a
 * scripted run has no way to answer — so those set this to `file` rather than
 * hanging on a dialog nobody is there to see.
 */
export const CREDENTIAL_STORE_ENV = "SYPI_CREDENTIAL_STORE";

/** Keychain/Credential-Manager/Secret-Service coordinates for the auth document. */
export const KEYRING_SERVICE = "sypi";
export const KEYRING_ACCOUNT = "auth";

const EMPTY_DOCUMENT = "{}";

/** The synchronous slice of `@napi-rs/keyring`'s `Entry` this backend uses. */
export interface KeyringEntry {
	getPassword(): string | null;
	setPassword(password: string): void;
	deleteCredential(): boolean;
}

export type KeyringEntryFactory = (service: string, account: string) => KeyringEntry | undefined;

/**
 * Raised only in the explicit `keyring` mode, where falling back to a plaintext
 * file would silently contradict what the user asked for.
 */
export class KeyringUnavailableError extends Error {
	override name = "KeyringUnavailableError";

	constructor(reason: string) {
		super(
			`credential store unavailable (${reason}) — set "credentialStore": "auto" in settings.json to allow the 0600 file fallback`,
		);
	}
}

/** Does this document hold at least one credential? Malformed counts as no. */
function documentHasCredentials(document: string | undefined): boolean {
	if (document === undefined) return false;
	try {
		const parsed: unknown = JSON.parse(document);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
		return Object.keys(parsed).length > 0;
	} catch {
		return false;
	}
}

/** Failure text for a diagnostic. Never carries the document or a credential. */
function failureReason(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Load the platform credential store. The native addon is absent on unbuilt
 * targets and unreachable inside some single-file binaries, so a failure here
 * is expected rather than exceptional and simply selects the file backend.
 */
export function defaultKeyringEntryFactory(): KeyringEntry | undefined {
	try {
		const load = createRequire(import.meta.url);
		const keyring = load("@napi-rs/keyring") as {
			Entry: new (service: string, account: string) => KeyringEntry;
		};
		return new keyring.Entry(KEYRING_SERVICE, KEYRING_ACCOUNT);
	} catch {
		return undefined;
	}
}

export interface KeyringAuthStorageOptions {
	/** Store of record for locking, migration source, and fallback. */
	fallback: AuthStorageBackend;
	/** Opens the credential-store entry; undefined means no store on this machine. */
	openEntry: () => KeyringEntry | undefined;
	/** `keyring` mode: refuse the file fallback instead of degrading to it. */
	required?: boolean;
	/** Diagnostic sink for a store that went unreachable. Never receives a secret. */
	onDegraded?: (reason: string) => void;
}

/**
 * Puts the OS credential store in front of a file backend. Every operation runs
 * inside the file backend's lock, so cross-process serialization is unchanged
 * whichever store ends up holding the bytes.
 */
export class KeyringAuthStorageBackend implements AuthStorageBackend {
	private readonly fallback: AuthStorageBackend;
	private readonly openEntry: () => KeyringEntry | undefined;
	private readonly required: boolean;
	private readonly onDegraded: ((reason: string) => void) | undefined;
	private entry: KeyringEntry | undefined;
	private probed = false;
	private degraded = false;
	private degradedReason = "credential store unavailable";

	constructor(options: KeyringAuthStorageOptions) {
		this.fallback = options.fallback;
		this.openEntry = options.openEntry;
		this.required = options.required ?? false;
		this.onDegraded = options.onDegraded;
	}

	/** True once this process has given up on the store for good. */
	get isDegraded(): boolean {
		return this.degraded;
	}

	private degrade(reason: string): void {
		this.entry = undefined;
		this.degraded = true;
		this.degradedReason = reason;
		if (this.required) throw new KeyringUnavailableError(reason);
		this.onDegraded?.(reason);
	}

	/**
	 * Resolve the entry once. A store that failed is never retried in this
	 * process: retrying a locked keychain re-prompts the user on every write.
	 * In the required mode the failure is re-raised every time — the first
	 * throw can be swallowed by a caller that tolerates an unreadable store,
	 * and a later write must not quietly land in the file after that.
	 */
	private resolveEntry(): KeyringEntry | undefined {
		if (this.degraded) {
			if (this.required) throw new KeyringUnavailableError(this.degradedReason);
			return undefined;
		}
		if (!this.probed) {
			this.probed = true;
			this.entry = this.openEntry();
			if (this.entry === undefined) this.degrade("no credential store on this platform");
		}
		return this.entry;
	}

	private readDocument(entry: KeyringEntry): string | undefined {
		try {
			return entry.getPassword() ?? undefined;
		} catch (error) {
			this.degrade(failureReason(error));
			return undefined;
		}
	}

	/**
	 * Write, then read back. The read-back is what makes blanking the file safe:
	 * a store that accepts a write and drops it would otherwise lose the login.
	 */
	private writeDocument(entry: KeyringEntry, document: string): boolean {
		try {
			entry.setPassword(document);
			if (entry.getPassword() === document) return true;
			this.degrade("credential store did not retain the document");
			return false;
		} catch (error) {
			this.degrade(failureReason(error));
			return false;
		}
	}

	/**
	 * Which document the caller sees. An empty store adopts whatever the file
	 * still holds, which is both first-run and the migration off the plain file.
	 */
	private selectDocument(entry: KeyringEntry, fileContent: string | undefined): string | undefined {
		const stored = this.readDocument(entry);
		if (this.degraded) return undefined;
		return documentHasCredentials(stored) ? stored : fileContent;
	}

	/**
	 * Land the result: keyring first, and only a keyring that took the bytes
	 * lets the file be blanked. A refusal leaves the file as the store of record.
	 *
	 * A requested write always goes to the store, including one that empties the
	 * document — skipping it would leave a deleted credential alive in the store.
	 */
	private persist<T>(
		entry: KeyringEntry,
		fileContent: string | undefined,
		outcome: { result: T; next?: string },
	): { result: T; next?: string } {
		const document = outcome.next ?? fileContent;
		if (outcome.next === undefined && !documentHasCredentials(document)) return outcome;
		if (document === undefined || !this.writeDocument(entry, document)) return outcome;
		if (!documentHasCredentials(fileContent)) return { result: outcome.result };
		return { result: outcome.result, next: EMPTY_DOCUMENT };
	}

	withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T {
		return this.fallback.withLock((fileContent) => {
			const entry = this.resolveEntry();
			if (entry === undefined) return fn(fileContent);
			const document = this.selectDocument(entry, fileContent);
			if (this.degraded) return fn(fileContent);
			const outcome = fn(document);
			return this.persist(entry, fileContent, outcome);
		});
	}

	async withLockAsync<T>(
		fn: (current: string | undefined) => Promise<{ result: T; next?: string }>,
	): Promise<T> {
		return this.fallback.withLockAsync(async (fileContent) => {
			const entry = this.resolveEntry();
			if (entry === undefined) return fn(fileContent);
			const document = this.selectDocument(entry, fileContent);
			if (this.degraded) return fn(fileContent);
			const outcome = await fn(document);
			return this.persist(entry, fileContent, outcome);
		});
	}
}

function asCredentialStoreMode(value: unknown): CredentialStoreMode | undefined {
	return CREDENTIAL_STORE_MODES.find((mode) => mode === value);
}

/**
 * Resolve the mode: the environment override first, then `credentialStore` from
 * the GLOBAL settings file. Project settings are deliberately not consulted — a
 * checked-out repository must not be able to talk the credential store down to
 * a plaintext file.
 */
export function readCredentialStoreMode(
	agentDir: string = getAgentDir(),
	env: NodeJS.ProcessEnv = process.env,
): CredentialStoreMode {
	const override = asCredentialStoreMode(env[CREDENTIAL_STORE_ENV]);
	if (override !== undefined) return override;

	const path = join(agentDir, "settings.json");
	try {
		if (!existsSync(path)) return "auto";
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		if (typeof parsed !== "object" || parsed === null) return "auto";
		return asCredentialStoreMode((parsed as Record<string, unknown>)["credentialStore"]) ?? "auto";
	} catch {
		// A malformed settings file is reported elsewhere; auth must still load.
		return "auto";
	}
}

export interface AuthStorageBackendOptions {
	mode?: CredentialStoreMode;
	openEntry?: () => KeyringEntry | undefined;
	onDegraded?: (reason: string) => void;
}

/**
 * Compose the backend for one auth path.
 *
 * The credential store is used only for the agent home's own `auth.json`. One
 * keyring entry can hold one document, so a caller that named some other file
 * is asking for that file and gets it — sharing the entry across paths would
 * make two stores silently overwrite each other.
 */
export function createAuthStorageBackend(
	authPath: string,
	options: AuthStorageBackendOptions = {},
): AuthStorageBackend {
	const agentDir = getAgentDir();
	const fallback = new FileAuthStorageBackend(authPath);
	const isDefaultPath = normalizePath(authPath) === normalizePath(join(agentDir, "auth.json"));
	if (!isDefaultPath) return fallback;

	const mode = options.mode ?? readCredentialStoreMode(agentDir);
	if (mode === "file") return fallback;

	return new KeyringAuthStorageBackend({
		fallback,
		openEntry: options.openEntry ?? defaultKeyringEntryFactory,
		required: mode === "keyring",
		...(options.onDegraded !== undefined ? { onDegraded: options.onDegraded } : {}),
	});
}
