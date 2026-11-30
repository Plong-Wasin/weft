import type { Page } from "playwright";

/**
 * A control's own content stays inside the control's box, whatever the value is: a long name, a Thai sentence or a
 * string with no break. Text that a control cuts off must say so with an ellipsis, a line clamp or a scroll area.
 *
 * Each defect is one line: the control, what runs out of it and by how many pixels.
 */
export async function controlOverflowDefects(page: Page, label: string, scope = "body"): Promise<string[]> {
  const found = await page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) ?? document.body;
    const controls = 'button, a[href], select, [role="button"], [role="combobox"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [data-slot="badge"], [data-slot="select-trigger"]';
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 1 && rect.height > 1 && style.visibility !== "hidden" && style.display !== "none";
    };
    const describe = (el: Element) => `${el.tagName.toLowerCase()}[${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 48)}]`;
    const clips = (style: CSSStyleDeclaration) => style.overflowX !== "visible" || style.overflowY !== "visible";
    const out: string[] = [];
    const seen = new Set<Element>();
    for (const control of [...root.querySelectorAll(controls)]) {
      if (seen.has(control) || !visible(control) || control.closest('[aria-hidden="true"], .sr-only, [inert]')) continue;
      seen.add(control);
      const box = control.getBoundingClientRect();
      const nodes: Array<{ rect: DOMRect; parent: Element; what: string }> = [];
      const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          if (!node.textContent?.trim() || !node.parentElement || !visible(node.parentElement) || node.parentElement.closest(".sr-only")) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) if (rect.width > 0) nodes.push({ rect, parent: node.parentElement, what: `text "${node.textContent.trim().slice(0, 24)}"` });
        } else if (node instanceof SVGSVGElement || node instanceof HTMLImageElement) {
          if (visible(node)) nodes.push({ rect: node.getBoundingClientRect(), parent: node.parentElement ?? control, what: node.tagName.toLowerCase() });
        }
      }
      for (const { rect, parent, what } of nodes) {
        // The nearest ancestor (up to and including the control) that cuts what overflows it.
        let clipper: Element | null = null;
        for (let el: Element | null = parent; el; el = el === control ? null : el.parentElement) {
          if (clips(getComputedStyle(el))) { clipper = el; break; }
          if (el === control) break;
        }
        const limit = (clipper ?? control).getBoundingClientRect();
        const past = Math.max(rect.right - limit.right, limit.left - rect.left, clipper ? 0 : rect.bottom - limit.bottom, clipper ? 0 : limit.top - rect.top);
        if (past <= 1) continue;
        if (!clipper) { out.push(`${describe(control)} ${what} runs ${Math.round(past)}px past its box`); continue; }
        const style = getComputedStyle(clipper);
        const scrolls = /auto|scroll/.test(style.overflowX);
        const ellipsis = style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none" && style.webkitLineClamp !== "";
        if (!scrolls && !ellipsis) out.push(`${describe(control)} ${what} is cut off by ${describe(clipper)}.${String(clipper.className).slice(0, 80)} with no ellipsis (${Math.round(past)}px)`);
        const clipperBox = clipper.getBoundingClientRect();
        if (clipper !== control && (clipperBox.right - box.right > 1 || box.left - clipperBox.left > 1)) out.push(`${describe(control)} ${describe(clipper)} runs ${Math.round(Math.max(clipperBox.right - box.right, box.left - clipperBox.left))}px past its box`);
      }
    }
    return [...new Set(out)];
  }, scope);
  return found.slice(0, 12).map((line) => `${label} control-overflow: ${line}`);
}
