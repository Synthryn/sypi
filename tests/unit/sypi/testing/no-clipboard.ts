import { systemClipboard } from "../../../../apps/sypi/src/features/tool-cards/clipboard-tool.ts";

// A test must not overwrite the clipboard of the person running it.
systemClipboard.current = () => Promise.resolve(true);
