/** Text up to the end of its last whole sentence or line, so a word is never read in halves. */
export const sentences = (text: string): number => {
  let end = 0;
  for (const match of text.matchAll(/\n|[.!?](?=\s)/gu)) end = match.index + 1;
  return end;
};
