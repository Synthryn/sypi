/**
 * The first Tab on a control that has never shown focus only shows it there (a text field shows its
 * caret from the start, so Tab moves on from it at once).
 * Call this where a test's next Tab is meant to move off such a control.
 */
export async function showFocus(user: { keyboard: (keys: string) => unknown }): Promise<void> {
  await user.keyboard("{Tab}");
}
