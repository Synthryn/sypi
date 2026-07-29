import { API_VERSION } from "./version.ts";

export const ordersEndpoint = `/v2/orders`;

export function ordersUrl(host: string): string {
  return `${host}${ordersEndpoint}`;
}
