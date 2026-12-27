import { useCallback, useMemo } from "react";
import {
  useRenderContext,
  type CodeBlockProps,
  type MarkdownProps,
  type RenderContext,
} from "@synthryn/sytui";
import { useGraphics } from "../../shell/graphics.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { ADDRESS_VIEW } from "../addresses/model.ts";
import { useAddressKinds } from "../addresses/use-kinds.ts";
import { linksOpen, useTerminalEnvironment } from "../environment/host.ts";
import { addressOfLink, chipCommits, linkAddresses, linkClasses } from "./address-links.ts";
import { codeBlockProps, markdownClasses, showLinkUrls } from "./chat-look.ts";
import type { View } from "./visible.ts";

/** How the settings dress a reply's prose. */
export interface ProseLook {
  readonly classes: MarkdownProps["classes"];
  readonly codeBlock: Partial<CodeBlockProps>;
  /** Heading levels drawn at double size. */
  readonly headings: number;
  /** Opens an address found in the prose; absent while addresses are not links. */
  readonly open: ((uri: string) => void) | undefined;
}

export function useProseLook(): ProseLook {
  const { config, actions } = useEnvironment();
  const open = useCallback(
    (uri: string): void => {
      const address = addressOfLink(uri);
      if (address !== undefined) void actions.run(ADDRESS_VIEW, address);
    },
    [actions],
  );
  const links = config.addresses.links && actions.get(ADDRESS_VIEW) !== undefined;
  const base = markdownClasses(config.chat);
  const look = linkClasses(config.addresses.linkStyle);
  return {
    classes: look === undefined ? base : { ...base, ...look },
    codeBlock: codeBlockProps(config.chat, config.transcript.codeLineNumbers),
    // `#` headings double in size where the terminal draws Kitty text sizing; elsewhere this is a no-op.
    headings: config.environment.textSizing && config.chat.headingStyle === "sized" ? 1 : 0,
    open: links ? open : undefined,
  };
}

/** The edits made to a reply's prose before it is drawn: commit chips, addresses, link targets. */
export function useProseSource(): (prose: string) => string {
  const { config, actions } = useEnvironment();
  const kinds = useAddressKinds();
  const links = config.addresses.links && actions.get(ADDRESS_VIEW) !== undefined;
  const terminal = useTerminalEnvironment();
  const clickable = linksOpen(config.environment.hyperlinks, terminal, useGraphics());
  const { chat } = config;
  const { commitChips } = config.transcript;
  return useCallback(
    (prose) => {
      const chipped = commitChips ? chipCommits(prose) : prose;
      return showLinkUrls(links ? linkAddresses(chipped, kinds) : chipped, chat, clickable);
    },
    [chat, clickable, commitChips, kinds, links],
  );
}

/** Reads replies as they are drawn here; `undefined` where Markdown cannot be parsed. */
export function useReplyView(): View | undefined {
  const { markup } = useRenderContext<RenderContext>();
  const source = useProseSource();
  return useMemo(() => (markup === undefined ? undefined : { markup, source }), [markup, source]);
}
