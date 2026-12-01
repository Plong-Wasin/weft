/** Shared by the stored-read-cap test files. */
export const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
/** Six text shapes whose Written form is longer than the text: escapes, links and marks. */
export const shapes: Record<string, (index: number) => unknown> = {
  "snake_case": (i) => paragraph(`my_var_name_${i} other_snake_word `.repeat(4)),
  "f(x) calls": (i) => paragraph(`f(x${i}) g(y) [z] `.repeat(8)),
  "plain words": (i) => paragraph(`plain words number ${i} and more words `.repeat(4)),
  "bold words": (i) => ({ type: "paragraph", content: [{ type: "text", text: `bold ${i}`, marks: [{ type: "bold" }] }, { type: "text", text: " then plain text and more text " }] }),
  "links": (i) => ({ type: "paragraph", content: [{ type: "text", text: `link ${i}`, marks: [{ type: "link", attrs: { href: `https://example.test/${i}` } }] }, { type: "text", text: " tail text " }] }),
  "mixed punctuation": (i) => paragraph(`a_b*c ~d~ <e> & ${i} # x | y `.repeat(6)),
};
export const documentOf = (shape: string, bytes: number) => {
  const content: unknown[] = [];
  let size = 0;
  for (let index = 0; size < bytes; index++) { const block = shapes[shape]!(index); content.push(block); size += JSON.stringify(block).length * 0.6; }
  return { type: "doc", content };
};
