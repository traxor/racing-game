// Scroll cues: a panel that is cut off at the bottom gets the class `has-more-below`, which draws a fade with "MORE" over its last
// edge (menu.css), so a player knows there is more to scroll to. Pure DOM reads, no state: call `refreshScrollCues` after a render,
// a resize and (throttled) a scroll.

/** The panels that scroll in the menu and want a cue (the garage lists and the track rail draw their own "more" pills and are left out). */
export const SCROLL_CUE_SELECTOR = ".cup-body, .results-body, .panel--results, .rs-race";

/** Whether a scroll box (client height, scroll height, scroll top) has more below it; a 2 px slack hides rounding. */
export function hasMoreBelow(clientH: number, scrollH: number, top: number): boolean {
  return scrollH > clientH + 4 && top + clientH < scrollH - 2;
}

export function refreshScrollCues(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>(SCROLL_CUE_SELECTOR)) {
    const o = getComputedStyle(el).overflowY;
    const scrolls = o === "auto" || o === "scroll";
    el.classList.toggle("has-more-below", scrolls && hasMoreBelow(el.clientHeight, el.scrollHeight, el.scrollTop));
  }
}

/** Keeps the cues current while the player scrolls (scroll events do not bubble: a capture listener on the root). */
export function installScrollCues(root: HTMLElement): () => void {
  let queued = false;
  const onScroll = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      refreshScrollCues(root);
    });
  };
  root.addEventListener("scroll", onScroll, true);
  return () => root.removeEventListener("scroll", onScroll, true);
}
