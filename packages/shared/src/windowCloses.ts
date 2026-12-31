/**
 * On the page's `window` while the desktop app closes it without ending the page, which goes on
 * behind it: nothing may listen or record there any more.
 */
export const WINDOW_CLOSES_EVENT = "resolver:window-closes";
