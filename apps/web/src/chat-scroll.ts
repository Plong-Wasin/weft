/** Distance from the end of the list, in pixels, within which new content still pulls the view down. */
const FOLLOW_DISTANCE = 64;

/** True when the reader is at the end of a scroll box, so a streaming answer may keep it pinned there. A reader who scrolled up is not pulled back. */
export function isNearBottom(box: { scrollHeight: number; scrollTop: number; clientHeight: number }, distance = FOLLOW_DISTANCE): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= distance;
}
