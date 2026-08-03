/**
 * Remote provider catalogs intentionally have no authority in the current
 * contract. Provider transport and authentication remain bundled or locally
 * configured until a versioned SyPi catalog schema explicitly permits a
 * narrow remote projection.
 */
import type { Provider } from "@synthryn/sypi-ai";

/**
 * Compatibility boundary for callers compiled against the former overlay.
 * It performs no read, write, fetch, or model mutation.
 */
export function withRemoteCatalog(provider: Provider): Provider {
  return provider;
}
