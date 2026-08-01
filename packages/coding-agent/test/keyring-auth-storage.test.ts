import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import {
	CREDENTIAL_STORE_ENV,
	createAuthStorageBackend,
	KeyringAuthStorageBackend,
	KeyringUnavailableError,
	readCredentialStoreMode,
	type KeyringEntry,
} from "../src/core/keyring-auth-storage.ts";

const TOKEN = "sk-ant-oat-secret-value-that-must-not-leak";

/** In-memory stand-in for the platform credential store. Never touches the OS. */
class FakeEntry implements KeyringEntry {
	value: string | null = null;
	reads = 0;
	writes = 0;
	failOn: "none" | "read" | "write" = "none";
	/** Accept the write and silently drop it, the way a full/locked store can. */
	dropWrites = false;

	getPassword(): string | null {
		this.reads += 1;
		if (this.failOn === "read") throw new Error("user interaction is not allowed");
		return this.value;
	}

	setPassword(password: string): void {
		this.writes += 1;
		if (this.failOn === "write") throw new Error("platform secure storage failure");
		if (!this.dropWrites) this.value = password;
	}

	deleteCredential(): boolean {
		this.value = null;
		return true;
	}
}

describe("keyring-backed auth storage", () => {
	let agentDir: string;
	let authPath: string;
	let entry: FakeEntry;

	beforeEach(() => {
		agentDir = join(tmpdir(), `sypi-keyring-auth-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(agentDir, { recursive: true });
		authPath = join(agentDir, "auth.json");
		entry = new FakeEntry();
		vi.stubEnv("SYPI_CODING_AGENT_DIR", agentDir);
		// The runner pins every suite to the file backend so no test can reach the
		// developer's real credential store. These cases drive an injected fake
		// store instead, so they clear that pin and select the mode themselves.
		vi.stubEnv("SYPI_CREDENTIAL_STORE", "");
	});

	afterEach(() => {
		if (existsSync(agentDir)) rmSync(agentDir, { recursive: true });
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	function storage(options: Parameters<typeof createAuthStorageBackend>[1] = {}): AuthStorage {
		return AuthStorage.fromStorage(createAuthStorageBackend(authPath, { openEntry: () => entry, ...options }));
	}

	function fileDocument(): string {
		return readFileSync(authPath, "utf-8");
	}

	function apiKey(key: string): { type: "api_key"; key: string } {
		return { type: "api_key", key };
	}

	test("writes the credential to the store and leaves no plaintext copy", async () => {
		const store = storage();
		await store.modify("anthropic", async () => apiKey(TOKEN));

		expect(entry.value).not.toBeNull();
		expect(JSON.parse(entry.value ?? "{}")).toEqual({ anthropic: apiKey(TOKEN) });
		expect(fileDocument()).toBe("{}");
		expect(fileDocument()).not.toContain(TOKEN);
		expect(statSync(authPath).mode & 0o777).toBe(0o600);
	});

	test("reads back what the store holds", async () => {
		await storage().modify("anthropic", async () => apiKey(TOKEN));
		expect(await storage().read("anthropic")).toEqual(apiKey(TOKEN));
	});

	test("migrates an existing plaintext auth.json into the store on first use", async () => {
		writeFileSync(authPath, JSON.stringify({ anthropic: apiKey(TOKEN) }), { mode: 0o600 });

		const store = storage();

		expect(JSON.parse(entry.value ?? "{}")).toEqual({ anthropic: apiKey(TOKEN) });
		expect(fileDocument()).toBe("{}");
		expect(await store.read("anthropic")).toEqual(apiKey(TOKEN));
	});

	test("deleting a credential empties the store, not just the file", async () => {
		const store = storage();
		await store.modify("anthropic", async () => apiKey(TOKEN));
		await store.delete("anthropic");

		expect(JSON.parse(entry.value ?? "null")).toEqual({});
		expect(entry.value).not.toContain(TOKEN);
		expect(await storage().read("anthropic")).toBeUndefined();
	});

	test("falls back to the 0600 file when no credential store exists", async () => {
		const store = AuthStorage.fromStorage(createAuthStorageBackend(authPath, { openEntry: () => undefined }));
		await store.modify("anthropic", async () => apiKey(TOKEN));

		expect(JSON.parse(fileDocument())).toEqual({ anthropic: apiKey(TOKEN) });
		expect(statSync(authPath).mode & 0o777).toBe(0o600);
	});

	test("a store that throws degrades to the file instead of crashing", async () => {
		entry.failOn = "write";
		const reasons: string[] = [];
		const store = storage({ onDegraded: (reason) => reasons.push(reason) });

		await expect(store.modify("anthropic", async () => apiKey(TOKEN))).resolves.toEqual(apiKey(TOKEN));
		expect(JSON.parse(fileDocument())).toEqual({ anthropic: apiKey(TOKEN) });
		expect(reasons).toHaveLength(1);
		expect(reasons.join(" ")).not.toContain(TOKEN);
	});

	test("a store that reads back nothing never gets the file blanked", async () => {
		entry.dropWrites = true;
		const store = storage();

		await store.modify("anthropic", async () => apiKey(TOKEN));

		expect(entry.value).toBeNull();
		expect(JSON.parse(fileDocument())).toEqual({ anthropic: apiKey(TOKEN) });
	});

	test("a store that fails on read degrades to the file for the whole process", async () => {
		writeFileSync(authPath, JSON.stringify({ anthropic: apiKey(TOKEN) }), { mode: 0o600 });
		entry.failOn = "read";

		const backend = new KeyringAuthStorageBackend({
			fallback: createAuthStorageBackend(authPath, { mode: "file" }),
			openEntry: () => entry,
		});
		const store = AuthStorage.fromStorage(backend);

		expect(await store.read("anthropic")).toEqual(apiKey(TOKEN));
		expect(backend.isDegraded).toBe(true);
		const readsAfterDegrading = entry.reads;
		await store.modify("openai", async () => apiKey("second"));
		expect(entry.reads).toBe(readsAfterDegrading);
	});

	test("a failure message carries no credential", () => {
		const error = new KeyringUnavailableError("no such keychain");
		expect(error.message).toContain("no such keychain");
		expect(error.message).not.toContain(TOKEN);
	});

	test("the keyring mode refuses the plaintext fallback", async () => {
		const store = AuthStorage.fromStorage(
			createAuthStorageBackend(authPath, { mode: "keyring", openEntry: () => undefined }),
		);
		await expect(store.modify("anthropic", async () => apiKey(TOKEN))).rejects.toBeInstanceOf(
			KeyringUnavailableError,
		);
		expect(fileDocument()).toBe("{}");
	});

	test("the file mode never opens the credential store", async () => {
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ credentialStore: "file" }));
		let opened = 0;
		const store = AuthStorage.fromStorage(
			createAuthStorageBackend(authPath, {
				openEntry: () => {
					opened += 1;
					return entry;
				},
			}),
		);
		await store.modify("anthropic", async () => apiKey(TOKEN));

		expect(opened).toBe(0);
		expect(JSON.parse(fileDocument())).toEqual({ anthropic: apiKey(TOKEN) });
	});

	test("an auth path outside the agent home stays file-only", async () => {
		const otherPath = join(agentDir, "elsewhere", "auth.json");
		mkdirSync(join(agentDir, "elsewhere"), { recursive: true });
		let opened = 0;
		const store = AuthStorage.fromStorage(
			createAuthStorageBackend(otherPath, {
				openEntry: () => {
					opened += 1;
					return entry;
				},
			}),
		);
		await store.modify("anthropic", async () => apiKey(TOKEN));

		expect(opened).toBe(0);
		expect(JSON.parse(readFileSync(otherPath, "utf-8"))).toEqual({ anthropic: apiKey(TOKEN) });
	});

	describe("credentialStore setting", () => {
		test("defaults to auto with no settings file", () => {
			expect(readCredentialStoreMode(agentDir, {})).toBe("auto");
		});

		test("does not let a project-scoped setting downgrade credential storage", () => {
			const projectSettings = join(agentDir, "project", ".sypi", "settings.json");
			mkdirSync(join(agentDir, "project", ".sypi"), { recursive: true });
			writeFileSync(projectSettings, JSON.stringify({ credentialStore: "file" }));
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ credentialStore: "keyring" }));

			expect(readCredentialStoreMode(agentDir, {})).toBe("keyring");
			expect(readFileSync(projectSettings, "utf-8")).toContain('"credentialStore":"file"');
		});

		test("reads a valid mode", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ credentialStore: "keyring" }));
			expect(readCredentialStoreMode(agentDir, {})).toBe("keyring");
		});

		test("treats an unknown or malformed value as auto", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ credentialStore: "vault" }));
			expect(readCredentialStoreMode(agentDir, {})).toBe("auto");
			writeFileSync(join(agentDir, "settings.json"), "{ not json");
			expect(readCredentialStoreMode(agentDir, {})).toBe("auto");
		});

		test("lets the environment override the setting for one run", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ credentialStore: "keyring" }));
			expect(readCredentialStoreMode(agentDir, { [CREDENTIAL_STORE_ENV]: "file" })).toBe("file");
			expect(readCredentialStoreMode(agentDir, { [CREDENTIAL_STORE_ENV]: "nonsense" })).toBe(
				"keyring",
			);
		});
	});
});
