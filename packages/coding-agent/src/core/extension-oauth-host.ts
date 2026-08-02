import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type {
	ExtensionCredentialHost,
	ExtensionOAuthHost,
	ExtensionOAuthTokens,
} from "./extensions/types.ts";
import { keyringStore } from "./credentials.ts";

interface OAuthCallback {
	readonly code?: string;
	readonly state?: string;
	readonly error?: string;
	readonly errorDescription?: string;
}

export interface ExtensionOAuthHostIO {
	readonly credentials?: ExtensionCredentialHost;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly random?: (size: number) => Buffer;
	readonly waitForCallback?: (
		redirectUri: string,
		expectedState: string,
	) => Promise<OAuthCallback>;
}

function requireHttps(value: string, label: string): URL {
	const url = new URL(value);
	if (url.protocol !== "https:") throw new Error(`extension-oauth: ${label} must use https`);
	return url;
}

function callbackFrom(url: URL): OAuthCallback {
	const code = url.searchParams.get("code") ?? undefined;
	const state = url.searchParams.get("state") ?? undefined;
	const error = url.searchParams.get("error") ?? undefined;
	const errorDescription = url.searchParams.get("error_description") ?? undefined;
	return {
		...(code === undefined ? {} : { code }),
		...(state === undefined ? {} : { state }),
		...(error === undefined ? {} : { error }),
		...(errorDescription === undefined ? {} : { errorDescription }),
	};
}

function waitOnLoopback(redirectUri: string, timeoutMs = 300_000): Promise<OAuthCallback> {
	const target = new URL(redirectUri);
	if (target.protocol !== "http:" || (target.hostname !== "127.0.0.1" && target.hostname !== "localhost")) {
		throw new Error("extension-oauth: redirect must use a local http loopback address");
	}
	return new Promise((resolve, reject) => {
		const server = createServer((request, response) => {
			const requestUrl = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
			if (requestUrl.pathname !== target.pathname) {
				response.statusCode = 404;
				response.end();
				return;
			}
			response.setHeader("Content-Type", "text/html; charset=utf-8");
			response.end("<html><body>Login complete - you can close this tab.</body></html>");
			clearTimeout(timer);
			server.close();
			resolve(callbackFrom(requestUrl));
		});
		const timer = setTimeout(() => {
			server.close();
			reject(new Error("extension-oauth: no redirect received before timeout"));
		}, timeoutMs);
		timer.unref();
		server.on("error", (error) => {
			clearTimeout(timer);
			reject(new Error(`extension-oauth: loopback server failed: ${error.message}`));
		});
		server.listen(target.port === "" ? 80 : Number(target.port), target.hostname);
	});
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function tokenString(body: Record<string, unknown>, key: string): string | undefined {
	const value = body[key];
	return typeof value === "string" && value !== "" ? value : undefined;
}

function tokensFrom(body: Record<string, unknown>, now: () => number): ExtensionOAuthTokens {
	const access = tokenString(body, "access_token");
	if (access === undefined) throw new Error("extension-oauth: token response missing access_token");
	const refresh = tokenString(body, "refresh_token");
	const expiresIn = body["expires_in"];
	return Object.freeze({
		access,
		...(refresh === undefined ? {} : { refresh }),
		...(typeof expiresIn === "number" && Number.isFinite(expiresIn)
			? { expires: now() + expiresIn * 1_000 }
			: {}),
	});
}

async function postToken(
	fetchImpl: typeof fetch,
	now: () => number,
	url: URL,
	form: Readonly<Record<string, string>>,
	headers: Readonly<Record<string, string>> | undefined,
	timeoutMs: number,
): Promise<ExtensionOAuthTokens> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error(`extension-oauth: token request timed out after ${timeoutMs / 1_000}s`));
		}, timeoutMs);
	});
	let response: Response;
	try {
		response = await Promise.race([
			fetchImpl(url, {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json",
					...headers,
				},
				body: new URLSearchParams(form).toString(),
				signal: controller.signal,
			}),
			timeout,
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
	const body = asRecord(await response.json().catch(() => undefined));
	if (response.status !== 200) {
		const detail = tokenString(body, "error_description") ?? tokenString(body, "error");
		throw new Error(
			`extension-oauth: token endpoint returned HTTP ${response.status}${detail === undefined ? "" : ` (${detail})`}`,
		);
	}
	return tokensFrom(body, now);
}

/** Create the host-owned authorization-code and credential capability exposed to extensions. */
export function createExtensionOAuthHost(io: ExtensionOAuthHostIO = {}): ExtensionOAuthHost {
	const fetchImpl = io.fetch ?? fetch;
	const now = io.now ?? Date.now;
	const random = io.random ?? randomBytes;
	const credentials = io.credentials ?? keyringStore();
	return Object.freeze({
		credentials,
		authorizeCode: async (request: Parameters<ExtensionOAuthHost["authorizeCode"]>[0]) => {
			const authorize = requireHttps(request.authUrl, "authorization endpoint");
			const token = requireHttps(request.tokenUrl, "token endpoint");
			const verifier = random(32).toString("base64url");
			const challenge = createHash("sha256").update(verifier).digest("base64url");
			const state = random(16).toString("base64url");
			authorize.searchParams.set("client_id", request.clientId);
			authorize.searchParams.set("response_type", "code");
			authorize.searchParams.set("redirect_uri", request.redirectUri);
			authorize.searchParams.set("state", state);
			authorize.searchParams.set("code_challenge", challenge);
			authorize.searchParams.set("code_challenge_method", "S256");
			if (request.scopes !== undefined && request.scopes.length > 0) {
				authorize.searchParams.set("scope", request.scopes.join(" "));
			}
			for (const [key, value] of Object.entries(request.authParams ?? {})) {
				authorize.searchParams.set(key, value);
			}
			const waitForCallback =
				io.waitForCallback ?? ((redirectUri: string) => waitOnLoopback(redirectUri));
			const pending = waitForCallback(request.redirectUri, state);
			request.onAuthUrl(authorize.toString());
			const callback = await pending;
			if (callback.error !== undefined) {
				throw new Error(
					`extension-oauth: ${callback.errorDescription ?? `authorization failed (${callback.error})`}`,
				);
			}
			if (callback.code === undefined) throw new Error("extension-oauth: redirect missing authorization code");
			if (callback.state !== state) throw new Error("extension-oauth: state mismatch");
			return await postToken(
				fetchImpl,
				now,
				token,
				{
					grant_type: "authorization_code",
					client_id: request.clientId,
					code: callback.code,
					redirect_uri: request.redirectUri,
					code_verifier: verifier,
					...(request.clientSecret === undefined ? {} : { client_secret: request.clientSecret }),
					...request.tokenParams,
				},
				request.tokenHeaders,
				request.timeoutMs ?? 30_000,
			);
		},
		refreshCode: async (request: Parameters<ExtensionOAuthHost["refreshCode"]>[0]) => {
			const tokens = await postToken(
				fetchImpl,
				now,
				requireHttps(request.tokenUrl, "token endpoint"),
				{
					grant_type: "refresh_token",
					refresh_token: request.refreshToken,
					client_id: request.clientId,
					...(request.clientSecret === undefined ? {} : { client_secret: request.clientSecret }),
					...request.tokenParams,
				},
				request.tokenHeaders,
				request.timeoutMs ?? 30_000,
			);
			return tokens.refresh === undefined
				? Object.freeze({ ...tokens, refresh: request.refreshToken })
				: tokens;
		},
	});
}
