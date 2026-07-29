import { API_VERSION } from "./version.ts";

export const usersEndpoint = `/v2/users`;

export function usersUrl(host: string): string {
  return `${host}${usersEndpoint}`;
}
