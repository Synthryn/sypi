import { join } from "node:path";
import { getAgentDir, VERSION } from "../../../config.ts";
import { checkForUpdate, updateAvailableNotice } from "../../../core/update-check.ts";

/** Host seam for the launch-time update notice. */
export interface UpdateNoticeHost {
  readonly isEnabled: () => boolean;
  readonly onAvailable: () => void;
}

/** Checks for a newer release once per launch and reports it through the host. */
export class UpdateNotice {
  private readonly host: UpdateNoticeHost;
  private current: string | undefined;

  constructor(host: UpdateNoticeHost) {
    this.host = host;
  }

  start(): void {
    void checkForUpdate({
      currentVersion: VERSION,
      cachePath: join(getAgentDir(), "update-check.json"),
      offline: process.env["SYPI_OFFLINE"] !== undefined,
      enabled: this.host.isEnabled(),
    })
      .then((result) => {
        if (result?.available) {
          this.current = updateAvailableNotice(VERSION, result.latestVersion);
          this.host.onAvailable();
        }
        return undefined;
      })
      .catch(() => {});
  }

  get value(): string | undefined {
    return this.current;
  }
}
