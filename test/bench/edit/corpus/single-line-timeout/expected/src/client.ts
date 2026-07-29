import { request } from "./transport.ts";

export interface ClientOptions {
  baseUrl: string;
  retries: number;
}

const TIMEOUT_MS = 30000;

export async function get(options: ClientOptions, path: string): Promise<string> {
  return request(`${options.baseUrl}${path}`, { timeoutMs: TIMEOUT_MS, retries: options.retries });
}
