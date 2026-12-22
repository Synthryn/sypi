import { useStore } from "../../state/store.ts";
import { addressKinds } from "./kinds.ts";

// Apart from kinds.ts so that headless startup, which reads the kinds, loads no React.
export const useAddressKinds = (): readonly string[] => useStore(addressKinds, (value) => value);
