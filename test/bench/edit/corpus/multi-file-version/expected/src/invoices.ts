import { API_VERSION } from "./version.ts";

export const invoicesEndpoint = `/v2/invoices`;

export function invoicesUrl(host: string): string {
  return `${host}${invoicesEndpoint}`;
}
