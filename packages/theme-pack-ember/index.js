// The manifest grammar rejects a package that declares `extensionApi` without
// `extensions` or `providerAuth`, and the catalog pins this pack's API range.
// This pack ships only themes, so the required extension entry has no behavior.
export default function themePack() {}
