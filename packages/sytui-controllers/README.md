# @sytui/controllers

Owns framework-neutral state machines, commands, focus controllers, and other
headless interaction logic. Keyboard and pointer input must converge on the
same semantic command path.

The initial exports are `SelectionController`, `TabsController`,
`ListController`, `MenuController`, `TableController`, `DialogController`,
`TextInputController`, and `VirtualizationController`. Each controller has a
bounded immutable snapshot, typed failures, subscriptions, and idempotent
cleanup. Keyboard, pointer, and programmatic input normalize to stable
semantic command IDs; controllers never read terminal handles or render cells.

`TextInputController` caches immutable UTF-16 grapheme boundaries. Cursor
movement uses binary search, while insertion and deletion re-segment only the
smallest neighborhood whose Unicode context can have changed, widening that
neighborhood when a ZWJ, combining, regional-indicator, or Indic sequence
requires more context. Initial values and every mutation must be well-formed
UTF-16, and the returned text is still rebuilt as a string, so callers should
keep `maxLength` appropriate for their editor surface.

## Clipboard integration

Clipboard access is injected; controllers never spawn a process or inspect a
terminal handle. `ClipboardCapability` accepts explicit synchronous adapters
through `createSynchronousClipboardAdapter` or asynchronous callbacks, caps
every operation at one MiB by default (four MiB hard maximum), preserves tabs
and line breaks, and removes NUL/C0/C1/DEL controls. Every operation carries
an `AbortSignal`, bounded deadline, route identity, privacy classification, and
user-gesture marker to the host callback. Permission is opt-in per capability
policy; reads also require a direct user gesture by default (set
`requireReadGesture: false` only for a deliberately trusted non-interactive
adapter). Denied, cancelled, timed-out, stale, and rejected operations produce
redacted deterministic receipts rather than thrown adapter errors:

```ts
import {
  ClipboardCapability,
  copyTextInputToClipboard,
  cutTextInputToClipboard,
  pasteTextInputFromClipboard,
  TextInputController,
} from "@sytui/controllers";

const clipboard = new ClipboardCapability({
  readText: async ({ signal }) => hostClipboard.readText({ signal }),
  writeText: (text, { signal }) => hostClipboard.writeText(text, { signal }),
  policy: { read: "allow", write: "allow", requireUserGesture: true },
  timeoutMs: 5_000,
});
const input = new TextInputController({ value: "draft" });

await pasteTextInputFromClipboard(input, clipboard, { userGesture: true });
await copyTextInputToClipboard(input, clipboard);
await cutTextInputToClipboard(input, clipboard);
```

The `paste*FromClipboard` and `cut*ToClipboard` helpers verify the editor
revision after an asynchronous host operation, so a concurrent edit cannot be
overwritten.
Native clipboard protocols such as OSC 52 remain host adapters and are not
required by the controllers package. The Node host exposes route-scoped native
and OSC 52 hooks; OSC 52 writes and reads remain disabled until explicitly
enabled by the host policy, require a current route generation, and private
payloads stay native-only by default.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
