/**
 * Browsers cap how tall an element can be (Firefox at about 17.9 million pixels,
 * older engines lower). A million 32 px rows need 32 million pixels, so the scroll
 * area is capped and the scrollbar position is mapped onto the full content.
 * With fewer rows the ratio is exactly 1 and scrolling is native.
 */
export const MAX_SCROLL_HEIGHT = 8_000_000;

export type ScrollInput = {
  rowCount: number;
  rowHeight: number;
  /** Height of the area that shows rows (excludes the header). */
  viewportHeight: number;
  maxScrollHeight?: number;
};

export type ScrollGeometry = {
  /** Height the rows would need without the cap. */
  contentHeight: number;
  /** Height actually given to the scroll area. */
  scrollHeight: number;
  /** Largest scrollTop the browser allows. */
  maxScrollTop: number;
  /** Real content pixels per scrollbar pixel (1 when nothing is capped). */
  ratio: number;
};

export function scrollGeometry({ rowCount, rowHeight, viewportHeight, maxScrollHeight = MAX_SCROLL_HEIGHT }: ScrollInput): ScrollGeometry {
  const contentHeight = rowCount * rowHeight;
  const scrollHeight = Math.min(contentHeight, maxScrollHeight);
  const maxReal = Math.max(0, contentHeight - viewportHeight);
  const maxScrollTop = Math.max(0, scrollHeight - viewportHeight);
  const ratio = maxScrollTop > 0 ? maxReal / maxScrollTop : 1;
  return { contentHeight, scrollHeight, maxScrollTop, ratio };
}

export type Viewport = {
  /** First row to render (includes overscan). */
  first: number;
  /** One past the last row to render. */
  last: number;
  /** First and last rows actually inside the viewport. */
  firstVisible: number;
  lastVisible: number;
  /** Top of the content, in real pixels, at the top edge of the viewport. */
  realTop: number;
  /** Where row `first` sits, relative to the top of the viewport. Small, so CSS transforms stay precise. */
  firstTop: number;
};

export function computeViewport(input: ScrollInput & { scrollTop: number; overscan?: number }): Viewport {
  const { rowCount, rowHeight, viewportHeight, scrollTop, overscan = 6 } = input;
  const { maxScrollTop, ratio } = scrollGeometry(input);
  const realTop = Math.min(Math.max(scrollTop, 0), maxScrollTop) * ratio;
  const firstVisible = Math.min(rowCount, Math.floor(realTop / rowHeight));
  const lastVisible = Math.min(rowCount, Math.ceil((realTop + viewportHeight) / rowHeight));
  const first = Math.max(0, firstVisible - overscan);
  const last = Math.min(rowCount, lastVisible + overscan);
  return { first, last, firstVisible, lastVisible, realTop, firstTop: first * rowHeight - realTop };
}

/** The scrollTop that brings `row` fully into view, or the current one if it already is. */
export function scrollTopToReveal(input: ScrollInput & { scrollTop: number; row: number }): number {
  const { rowHeight, viewportHeight, scrollTop, row } = input;
  const { maxScrollTop, ratio } = scrollGeometry(input);
  const realTop = Math.min(Math.max(scrollTop, 0), maxScrollTop) * ratio;
  const rowTop = row * rowHeight;
  const rowBottom = rowTop + rowHeight;
  let target: number;
  // Round away from the row so a scrollTop snapped to whole pixels never clips it.
  if (rowTop < realTop) target = Math.floor(rowTop / ratio);
  else if (rowBottom > realTop + viewportHeight) target = Math.ceil((rowBottom - viewportHeight) / ratio);
  else return scrollTop;
  return Math.min(Math.max(target, 0), maxScrollTop);
}
