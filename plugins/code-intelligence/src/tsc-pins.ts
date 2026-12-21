import type { TscPlatform } from "./tsc-binary.ts";

/**
 * The native TypeScript compiler the plugin can fetch, one pinned npm tarball per platform. The size
 * and SHA-256 are those of the tarball on registry.npmjs.org (its `dist.integrity` was cross-checked).
 * Nothing else is ever fetched.
 */
export interface TscPin {
  readonly platform: TscPlatform;
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly bytes: number;
}

export const TYPESCRIPT_VERSION = "7.1.2";

const pin = (platform: TscPlatform, sha256: string, bytes: number): TscPin => ({
  platform,
  version: TYPESCRIPT_VERSION,
  url: `https://registry.npmjs.org/@typescript/typescript-${platform}/-/typescript-${platform}-${TYPESCRIPT_VERSION}.tgz`,
  sha256,
  bytes,
});

export const TSC_PINS: Readonly<Record<TscPlatform, TscPin>> = {
  "darwin-arm64": pin(
    "darwin-arm64",
    "2b7fe05be9042551561fe37c9e5e9056d2dd44682593e236246a99c45698e673",
    10658185,
  ),
  "darwin-x64": pin(
    "darwin-x64",
    "d1765962e9176fda231636bcf6e7b42ac0db538dcf52f01c93786a6cd27a1c60",
    11622209,
  ),
  "linux-arm64": pin(
    "linux-arm64",
    "4a04ab4ee5df406b2de7fa09e8c32bdb6992d759cb7d646e176e19bbd8f2d7ea",
    10239631,
  ),
  "linux-x64": pin(
    "linux-x64",
    "aebf2043dea481bfe914e5c5243c3cd988ab3b390a412340de0f96583938e866",
    11185715,
  ),
};
