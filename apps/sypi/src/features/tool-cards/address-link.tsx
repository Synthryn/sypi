import type { ReactElement } from "react";
import { Link } from "@synthryn/sytui";
import { parseMetaAddress } from "../../../../../packages/protocol/src/meta-address.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useAddressKinds } from "../addresses/use-kinds.ts";
import { ADDRESS_VIEW } from "../addresses/model.ts";
import { linkClass } from "../transcript/address-links.ts";

/** A line under a card's body that opens the address its call read, when it is a known one. */
export function AddressLink({ path }: { readonly path: string }): ReactElement | null {
  const { config, actions } = useEnvironment();
  const kinds = useAddressKinds();
  const ui = config.addresses;
  if (
    !ui.links ||
    actions.get(ADDRESS_VIEW) === undefined ||
    !path.startsWith("@") ||
    !parseMetaAddress(path, kinds).ok
  )
    return null;
  const look = linkClass(ui.linkStyle);
  return (
    <Link
      {...(look === undefined ? {} : { className: look })}
      aria-label={fill(ui.open, { address: path })}
      onPress={() => void actions.run(ADDRESS_VIEW, path)}
    >
      {fill(ui.open, { address: path })}
    </Link>
  );
}
