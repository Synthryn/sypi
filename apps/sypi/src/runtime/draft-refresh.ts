export type Draft = { sections: { authReferences: { values: Readonly<Record<string, unknown>> } } };

export interface DraftPeer {
  loadDraft(profileId: string): Promise<Draft>;
  discardDraft(profileId: string): Promise<unknown>;
  selectProviderBinding(
    profileId: string,
    credentialReference: string,
    modelReference: string,
    controls?: Record<string, never>,
  ): Promise<unknown>;
}

/**
 * Re-reads the profile draft from the saved profile. Discarding it also forgets a model chosen for
 * the session but not saved, so that choice is selected again on the fresh draft.
 */
export async function refreshDraft(peer: DraftPeer, id: string): Promise<void> {
  const chosen = (await peer.loadDraft(id)).sections.authReferences.values;
  await peer.discardDraft(id);
  const kept = (await peer.loadDraft(id)).sections.authReferences.values;
  const { credentialReference: credential, modelReference: model } = chosen;
  if (
    typeof credential !== "string" ||
    typeof model !== "string" ||
    (kept["credentialReference"] === credential && kept["modelReference"] === model)
  )
    return;
  const controls = chosen["modelControls"];
  try {
    await peer.selectProviderBinding(
      id,
      credential,
      model,
      typeof controls === "string" ? JSON.parse(controls) : undefined,
    );
  } catch {
    // A choice the runtime no longer offers is dropped; the picker asks again.
  }
}
