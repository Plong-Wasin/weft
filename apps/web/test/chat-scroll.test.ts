import { expect, test } from "bun:test";
import { isNearBottom } from "../src/chat-scroll";

const box = (scrollHeight: number, scrollTop: number, clientHeight: number) => ({ scrollHeight, scrollTop, clientHeight });

test("a list scrolled to its end is at the bottom", () => {
  expect(isNearBottom(box(1000, 600, 400))).toBe(true);
});

test("a list a few pixels short of its end still follows new content", () => {
  expect(isNearBottom(box(1000, 560, 400))).toBe(true);
});

test("a reader who scrolled up is left alone", () => {
  expect(isNearBottom(box(1000, 200, 400))).toBe(false);
});

test("a list that fits its box is at the bottom", () => {
  expect(isNearBottom(box(300, 0, 400))).toBe(true);
});

test("the follow distance is 64 pixels, inclusive", () => {
  expect(isNearBottom(box(1000, 536, 400))).toBe(true);
  expect(isNearBottom(box(1000, 535, 400))).toBe(false);
});
