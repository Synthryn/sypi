export interface SerializedQueueItem {
  readonly id: string | number;
}

export interface SerializedQueueFlusher<TItem extends SerializedQueueItem> {
  flush(): Promise<void>;
}

export function createSerializedQueueFlusher<TItem extends SerializedQueueItem>(options: {
  readonly list: () => Promise<readonly TItem[]>;
  readonly send: (item: TItem) => Promise<void>;
  readonly remove: (id: TItem["id"]) => Promise<void>;
}): SerializedQueueFlusher<TItem>;
