import { API_VERSION } from "./version.ts";

export const usersEndpoint = `/v1/users`;

export function usersUrl(host: string): string {
  return `${host}${usersEndpoint}`;
}
