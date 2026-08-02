import { describe, expect, it, vi } from "vitest";
import {
	createExtensionOAuthHost,
	type ExtensionOAuthHostIO,
} from "../src/core/extension-oauth-host.ts";

const credentials: NonNullable<ExtensionOAuthHostIO["credentials"]> = {
	get: async () => undefined,
	set: async () => {},
	delete: async () => false,
};

describe("extension OAuth host", () => {
	it("owns PKCE authorization and returns only projected token material", async () => {
		const requests: Array<{ readonly url: string; readonly init?: RequestInit }> = [];
		const fetchImpl: typeof fetch = async (input, init) => {
			requests.push({ url: String(input), ...(init === undefined ? {} : { init }) });
			return new Response(
				JSON.stringify({ access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 60 }),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		};
		const authorizeUrls: string[] = [];
		const host = createExtensionOAuthHost({
			credentials,
			fetch: fetchImpl,
			now: () => 1_000,
			random: (size) => Buffer.alloc(size, size),
			waitForCallback: async (_redirectUri, expectedState) => ({
				code: "one-time-code",
				state: expectedState,
			}),
		});

		const tokens = await host.authorizeCode({
			authUrl: "https://auth.example/authorize",
			tokenUrl: "https://auth.example/token",
			clientId: "public-client",
			redirectUri: "http://127.0.0.1:8976/callback",
			scopes: ["read", "offline"],
			authParams: { resource: "https://api.example", prompt: "consent" },
			tokenParams: { resource: "https://api.example" },
			tokenHeaders: { "X-Client": "sypi-test" },
			onAuthUrl: (url) => authorizeUrls.push(url),
		});

		expect(tokens).toEqual({ access: "access-secret", refresh: "refresh-secret", expires: 61_000 });
		const authorize = new URL(authorizeUrls[0] ?? "");
		expect(authorize.searchParams.get("client_id")).toBe("public-client");
		expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
		expect(authorize.searchParams.get("scope")).toBe("read offline");
		expect(authorize.searchParams.get("resource")).toBe("https://api.example");
		expect(authorize.searchParams.get("prompt")).toBe("consent");
		const exchange = requests[0];
		if (exchange === undefined) throw new Error("token exchange was not sent");
		expect(exchange.url).toBe("https://auth.example/token");
		expect(exchange.init?.headers).toMatchObject({ "X-Client": "sypi-test" });
		const form = new URLSearchParams(String(exchange.init?.body));
		expect(form.get("code")).toBe("one-time-code");
		expect(form.get("resource")).toBe("https://api.example");
		expect(form.get("code_verifier")).not.toBe("");
	});

	it("retains a rotating refresh credential without exposing the response body", async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			new Response(JSON.stringify({ access_token: "next-access" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
		const host = createExtensionOAuthHost({ credentials, fetch: fetchImpl, now: () => 2_000 });
		const tokens = await host.refreshCode({
			tokenUrl: "https://auth.example/token",
			clientId: "public-client",
			refreshToken: "keep-refresh",
			tokenParams: { resource: "https://api.example" },
		});

		expect(tokens).toEqual({ access: "next-access", refresh: "keep-refresh" });
		const init = fetchImpl.mock.calls[0]?.[1];
		const form = new URLSearchParams(String(init?.body));
		expect(form.get("grant_type")).toBe("refresh_token");
		expect(form.get("refresh_token")).toBe("keep-refresh");
	});

	it("rejects non-HTTPS authorization and token endpoints before network access", async () => {
		const fetchImpl = vi.fn<typeof fetch>();
		const host = createExtensionOAuthHost({ credentials, fetch: fetchImpl });
		await expect(
			host.authorizeCode({
				authUrl: "http://auth.example/authorize",
				tokenUrl: "https://auth.example/token",
				clientId: "public-client",
				redirectUri: "http://127.0.0.1:8976/callback",
				onAuthUrl: () => {},
			}),
		).rejects.toThrow("authorization endpoint must use https");
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("bounds a token transport that ignores abort", async () => {
		vi.useFakeTimers();
		try {
			const host = createExtensionOAuthHost({
				credentials,
				fetch: () => new Promise<Response>(() => undefined),
			});
			const pending = host.refreshCode({
				tokenUrl: "https://auth.example/token",
				clientId: "public-client",
				refreshToken: "refresh-secret",
				timeoutMs: 1_000,
			});
			const refusal = expect(pending).rejects.toThrow("token request timed out after 1s");
			await vi.advanceTimersByTimeAsync(1_000);
			await refusal;
		} finally {
			vi.useRealTimers();
		}
	});
});
