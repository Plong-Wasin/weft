import { expect, test } from "bun:test";
import { prepareRichText, prepareRichTextGuarded, richTextTextContent } from "../src";
import { storedMarkdownToDoc } from "../src/markdown-doc";
import { paragraph } from "./stored-read-cap-shapes";

test("text that fits the cap is accepted when its shortest safe escaping fits, and refused as input-too-long (never text-loss) when no escaping does", async () => {
  const link = (count: number) => ({ type: "doc", content: [paragraph("http://a_".repeat(count))] });
  // 180,000 characters of `http://a_`: the colon of each `scheme://` is escaped and the underscores between letters are not, so the form is exactly 200,000.
  const accepted = await prepareRichTextGuarded(link(20_000), undefined, "c", "m", {}, "derived");
  expect(accepted.markdown.length).toBeLessThanOrEqual(200_000);
  expect(richTextTextContent(storedMarkdownToDoc(accepted.markdown))).toEqual(richTextTextContent(link(20_000)));
  // 199,000 characters cannot fit whichever way they are escaped: the refusal is about the length, with the plain message.
  let thrown: { code?: string; message?: string } = {};
  try { await prepareRichTextGuarded(link(22_111), undefined, "c", "m", {}, "derived"); } catch (error) { thrown = error as typeof thrown; }
  expect(thrown.code).toBe("input-too-long");
  expect(thrown.message).toContain("200,000 characters");
  expect(thrown.message).toContain("special characters");
  // The normal form of ordinary text is unchanged by the new tier.
  expect(prepareRichText({ type: "doc", content: [paragraph("snake_case and see http://example.com now")] }, undefined, "c", "m", {}, "derived").markdown).toBe("snake\\_case and see http://example.com now");
}, 60_000);
