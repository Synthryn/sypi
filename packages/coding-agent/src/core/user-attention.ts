export interface UserAttentionState {
  readonly active: boolean;
  readonly message?: string;
}

type UserAttentionListener = (state: UserAttentionState) => void;

/** Tracks nested interactive waits without coupling callers to an orchestrator. */
export class UserAttentionTracker {
  private readonly claims = new Map<number, string | undefined>();
  private readonly listeners = new Set<UserAttentionListener>();
  private nextClaimId = 0;

  get state(): UserAttentionState {
    const messages = [...this.claims.values()];
    const message = messages.at(-1);
    return {
      active: this.claims.size > 0,
      ...(message === undefined ? {} : { message }),
    };
  }

  begin(message?: string): () => void {
    const claimId = this.nextClaimId;
    this.nextClaimId += 1;
    this.claims.set(claimId, message);
    this.emit();

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.claims.delete(claimId);
      this.emit();
    };
  }

  async during<T>(message: string | undefined, operation: () => Promise<T>): Promise<T> {
    const end = this.begin(message);
    try {
      return await operation();
    } finally {
      end();
    }
  }

  subscribe(listener: UserAttentionListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const state = this.state;
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
