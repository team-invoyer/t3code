import { type Place, steadyPress } from "@t3tools/client-runtime/harness/steady-press";

const LOOK_EVERY_MS = 100;
/** So long the buttons are looked at after anything that may have moved or covered one. */
const AWAKE_MS = 1_000;
const guards = new WeakMap<Element, ReturnType<typeof steadyPress>>();

interface Point {
  readonly x: number;
  readonly y: number;
}
interface Page {
  /** Its marked buttons. While there is none, nothing is looked at. */
  readonly buttons: Set<Element>;
  wake: () => void;
}
const pages = new WeakMap<Document, Page>();
function pageOf(document: Document): Page {
  const known = pages.get(document);
  if (known !== undefined) return known;
  const page: Page = { buttons: new Set(), wake: () => {} };
  pages.set(document, page);
  return page;
}

/** Set by tests alone: most press at once what they have just drawn. */
export const steadyPresses = {
  isWaiting: true,
  now: (button: Element) => button.ownerDocument.defaultView?.performance.now() ?? 0,
  madeAt: (event: Event) => event.timeStamp,
};

function watched(button: Element | null) {
  if (button === null) return;
  const page = pageOf(button.ownerDocument);
  page.buttons.add(button);
  page.wake();
  return () => {
    page.buttons.delete(button);
    page.wake();
  };
}

/**
 * On a button that answers a question, allows something, puts it live or writes to Invoyer.
 * `answers`: what it is about; with another one its time starts anew. It takes the button's `ref`.
 */
export const steady = (answers: string) => ({ "data-steady": answers, ref: watched });

const answersOf = (button: Element) => button.getAttribute("data-steady") ?? "";

const isOnTop = (button: Element, { x, y }: Point) => {
  const top = button.ownerDocument.elementFromPoint(x, y);
  return top !== null && button.contains(top);
};

/** The middle, and where a badge or the edge of a list leaves the button free. */
const LOOKED_AT = [
  [1 / 2, 1 / 2],
  [1 / 4, 1 / 4],
  [3 / 4, 1 / 4],
  [1 / 4, 3 / 4],
  [3 / 4, 3 / 4],
] as const;

/** Null while nothing of it can be seen. `pressed`: the point where it is pressed now. */
function placeOf(button: Element, pressed: Point | null = null): Place | null {
  if (button.ownerDocument.hidden) return null;
  const place = button.getBoundingClientRect();
  if (place.width === 0) return null;
  // One that is off lets the pointer through. It stands there all the same.
  if (button.matches(":disabled") || (pressed !== null && isOnTop(button, pressed))) return place;
  return LOOKED_AT.some(([right, down]) =>
    isOnTop(button, { x: place.x + place.width * right, y: place.y + place.height * down }),
  )
    ? place
    : null;
}

function guardOf(button: Element) {
  const known = guards.get(button);
  if (known !== undefined) return known;
  const guard = steadyPress();
  guards.set(button, guard);
  return guard;
}

/** Looks at all marked buttons of a page, in a frame of its own. Whether one came, moved or went. */
export function lookAtButtons(document: Document): boolean {
  let hasMoved = false;
  for (const button of pageOf(document).buttons) {
    const now = steadyPresses.now(button);
    if (guardOf(button).stands(placeOf(button), answersOf(button), now)) hasMoved = true;
  }
  return hasMoved;
}

/** Whether the press that `event` begins on this button counts; on any that is not marked it does. */
export function pressCounts(button: Element, event: Event): boolean {
  if (!button.hasAttribute("data-steady")) return true;
  const { clientX, clientY, repeat } = event as Partial<PointerEvent & KeyboardEvent>;
  const isAimed = event.type === "pointerdown";
  const point = isAimed ? { x: clientX ?? 0, y: clientY ?? 0 } : null;
  const place = placeOf(button, point);
  const isRepeat = repeat === true;
  if (!steadyPresses.isWaiting) return !isRepeat && place !== null;
  const press = {
    madeAt: steadyPresses.madeAt(event),
    isRepeat,
    isAimed,
    ...(point === null ? {} : { point }),
  };
  const counts = guardOf(button).counts(press, place, answersOf(button));
  // Nobody may have seen that it moved: from now on it is looked at.
  if (!counts) pageOf(button.ownerDocument).wake();
  return counts;
}

/** A button with what it answered at that time. */
interface Meant {
  readonly button: Element;
  readonly answers: string;
}
const isSame = (a: Meant | null, b: Meant | null) =>
  a !== null && b !== null && a.button === b.button && a.answers === b.answers;

/** What scrolls, moves the pointer or brings the page back may have moved or uncovered a button. */
const WAKES = ["scroll", "resize", "pointermove", "focusin", "visibilitychange", "transitionend"];

/**
 * Lets no press through that was meant for something else, in one window for all marked buttons:
 * one that began before the button stood there, a click of a series that began elsewhere, a held key.
 */
export function guardPresses(view: Window): () => void {
  const { document } = view;
  const page = pageOf(document);
  const ending = new AbortController();
  const listening = { capture: true, signal: ending.signal };
  const watching = { ...listening, passive: true };

  let timer: number | null = null;
  let frame: number | null = null;
  let awakeUntil = 0;
  const rest = () => {
    if (timer !== null) view.clearInterval(timer);
    if (frame !== null) view.cancelAnimationFrame(frame);
    timer = null;
    frame = null;
  };
  const lookSoon = () => {
    frame ??= view.requestAnimationFrame(() => {
      frame = null;
      lookNow();
    });
  };
  const lookNow = () => {
    if (!lookAtButtons(document) || document.hidden) return;
    page.wake();
    // It may be back in a moment, and only then it still stands there.
    lookSoon();
  };
  const changes = new MutationObserver(() => page.wake());
  let isObserving = false;
  page.wake = () => {
    if (page.buttons.size === 0) {
      if (isObserving) changes.disconnect();
      isObserving = false;
      return rest();
    }
    // Out of sight they stand no longer, and are looked at again when the page comes back.
    if (document.hidden) {
      lookNow();
      return rest();
    }
    if (!isObserving) {
      isObserving = true;
      changes.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ["data-steady", "disabled"],
      });
    }
    awakeUntil = view.performance.now() + AWAKE_MS;
    timer ??= view.setInterval(() => {
      if (view.performance.now() > awakeUntil) rest();
      else lookSoon();
    }, LOOK_EVERY_MS);
  };
  for (const name of WAKES) view.addEventListener(name, () => page.wake(), watching);
  // Behind a closed window that does not rest the page never says that it is hidden.
  const comesBack = ({ target }: Event) => {
    if (target !== view && target !== document) return;
    for (const button of page.buttons) guards.delete(button);
    page.wake();
  };
  view.addEventListener("focus", comesBack, watching);
  view.addEventListener("pageshow", comesBack, watching);
  const buttonOf = ({ target }: Event) =>
    (target as Partial<Element> | null)?.closest?.("[data-steady]") ?? null;
  const meantBy = (event: Event): Meant | null => {
    const button = buttonOf(event);
    return button === null ? null : { button, answers: answersOf(button) };
  };
  let began: (Meant & { readonly counts: boolean }) | null = null;
  /** What the first click of a quick series was meant for. */
  let first: Meant | null = null;
  const begin = (event: Event) => {
    // What this press takes away lay over a button until now.
    if (page.buttons.size > 0) lookNow();
    const meant = meantBy(event);
    began = meant === null ? null : { ...meant, counts: pressCounts(meant.button, event) };
  };
  view.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button === 0) begin(event);
    },
    listening,
  );
  view.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      // The space bar presses when it is let go, after it has repeated.
      if (!event.repeat || began?.button !== buttonOf(event)) begin(event);
    },
    listening,
  );
  const letGo = (event: Event) => {
    if (began?.button !== buttonOf(event)) began = null;
  };
  view.addEventListener("pointerup", letGo, listening);
  view.addEventListener("keyup", letGo, listening);
  for (const name of ["pointercancel", "contextmenu"]) {
    view.addEventListener(name, () => void (began = null), listening);
  }
  view.addEventListener(
    "mousedown",
    (event) => {
      if (event.detail <= 1) first = meantBy(event);
    },
    listening,
  );
  view.addEventListener(
    "click",
    (event) => {
      const meant = meantBy(event);
      const press = began;
      began = null;
      if (event.detail === 1) first = meant;
      if (meant === null) return;
      const isOwnSeries = event.detail <= 1 || isSame(first, meant);
      const counts =
        press === null
          ? // Neither mouse nor key: a screen reader, or a form that is sent from one of its fields.
            event.detail === 0 && pressCounts(meant.button, event)
          : isSame(press, meant) && press.counts;
      if (isOwnSeries && counts) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    listening,
  );
  page.wake();
  return () => {
    ending.abort();
    changes.disconnect();
    rest();
    page.wake = () => {};
  };
}
