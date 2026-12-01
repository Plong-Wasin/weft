import { expect, test } from "bun:test";
import { prepareRichText, richTextTextContent } from "../src";
import { storedMarkdownToDoc } from "../src/markdown-doc";
import { documentOf } from "./stored-read-cap-shapes";

/**
 * Per shape, the accepted case nearest the cap and the refused case nearest the cap (a measured sweep of 150/190/200 KB
 * gave: snake_case and plain words accepted at 150 and refused at 190 and 200; bold words and links accepted at all
 * three; f(x) calls and mixed punctuation refused at all three). The dropped sizes take the same path with more or less
 * of the same text.
 */
const cases: Array<[shape: string, kb: number, expected: "accepted" | "refused" | "either"]> = [
  ["snake_case", 150, "accepted"], ["snake_case", 190, "either"],
  ["plain words", 150, "accepted"], ["plain words", 190, "either"],
  ["bold words", 200, "either"], ["links", 200, "either"],
  ["f(x) calls", 150, "either"], ["mixed punctuation", 150, "either"],
];

test("invariant: for the boundary sizes of every text shape a write is either refused as input-too-long or reads back the same text, never blank", () => {
  const outcomes: Record<string, string> = {};
  for (const [shape, kb, expected] of cases) {
    const document = documentOf(shape, kb * 1024);
    let markdown: string | null = null;
    try { markdown = prepareRichText(document, undefined, "c", "m", {}, "derived").markdown; }
    catch (error) { expect({ shape, kb, code: (error as { code?: string }).code }).toEqual({ shape, kb, code: "input-too-long" }); }
    outcomes[`${shape} ${kb}`] = markdown === null ? "refused" : "accepted";
    if (expected === "accepted") expect(markdown, `${shape} ${kb} must be accepted so the boundary pair keeps its meaning`).not.toBeNull();
    if (markdown === null) continue;
    expect({ shape, kb, within: markdown.length <= 200_000 }).toEqual({ shape, kb, within: true });
    const back = storedMarkdownToDoc(markdown, { preserveStableReferences: true, preserveUnresolvedReferences: true });
    expect(richTextTextContent(back), `${shape} ${kb}`).toEqual(richTextTextContent(document));
  }
  // The refused side of the boundary pair is pinned too, so an "accept everything" change cannot pass unnoticed.
  expect(outcomes["snake_case 190"]).toBe("refused");
  expect(outcomes["plain words 190"]).toBe("refused");
  expect(outcomes["f(x) calls 150"]).toBe("refused");
  expect(outcomes["mixed punctuation 150"]).toBe("refused");
  expect(outcomes["bold words 200"]).toBe("accepted");
  expect(outcomes["links 200"]).toBe("accepted");
}, 120_000);
