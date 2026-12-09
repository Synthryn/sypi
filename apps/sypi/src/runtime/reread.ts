import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";

/** Reads of one profile that may be superseded in a row before the refusal is shown. */
const SUPERSEDED_READS = 5;

/**
 * Run a profile read again when a newer read of the same profile superseded its reply: the runtime
 * then asks for an explicit readback, which this is. Any other failure, or too many in a row, is thrown.
 */
export async function reread<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof StaleProfileReply) || attempt === SUPERSEDED_READS) throw error;
    }
  }
}
