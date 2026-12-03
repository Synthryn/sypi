import type { ChatProviderDescriptor } from "../_shared/chat-provider.ts";
import type { NativeProviderDescriptor } from "../_shared/native-provider.ts";

/**
 * The providers the user's file currently defines. The registry's lookups read this beside the
 * built-in tables, so a reload is visible to every account operation at once. One runtime per
 * process owns it.
 */
let chat: readonly ChatProviderDescriptor[] = [];
let native: readonly NativeProviderDescriptor[] = [];

export function setCustomProviders(
  nextChat: readonly ChatProviderDescriptor[],
  nextNative: readonly NativeProviderDescriptor[],
): void {
  chat = nextChat;
  native = nextNative;
}
export const customChatProviders = (): readonly ChatProviderDescriptor[] => chat;
export const customNativeProviders = (): readonly NativeProviderDescriptor[] => native;
