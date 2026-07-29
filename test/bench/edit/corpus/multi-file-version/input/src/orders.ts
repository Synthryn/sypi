import { API_VERSION } from "./version.ts";

export const ordersEndpoint = `/v1/orders`;

export function ordersUrl(host: string): string {
  return `${host}${ordersEndpoint}`;
}
