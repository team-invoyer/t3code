/** What tells whether a screen can be seen. */
export interface ScreenSight {
  /** The screen it is about; none on a page of its own. */
  readonly navigation:
    | {
        readonly isFocused: () => boolean;
        readonly addListener: (event: "focus" | "blur", heard: () => void) => () => void;
      }
    | undefined;
  readonly app: {
    readonly currentState: string | null | undefined;
    readonly addEventListener: (
      event: "change",
      heard: (state: string) => void,
    ) => { readonly remove: () => void };
  };
}

/** Whether nothing lies over the screen, and the app is in front. */
export const isInSight = ({ navigation, app }: ScreenSight): boolean =>
  app.currentState === "active" && navigation?.isFocused() !== false;

/** Tells each time the screen comes into sight, or goes out of it. */
export function watchSight(
  { navigation, app }: ScreenSight,
  tell: (isIn: boolean) => void,
): () => void {
  let isCovered = navigation?.isFocused() === false;
  let isInFront = app.currentState === "active";
  const changed = () => tell(!isCovered && isInFront);
  const focus = navigation?.addListener("focus", () => {
    isCovered = false;
    changed();
  });
  const blur = navigation?.addListener("blur", () => {
    isCovered = true;
    changed();
  });
  const state = app.addEventListener("change", (now) => {
    isInFront = now === "active";
    changed();
  });
  return () => {
    focus?.();
    blur?.();
    state.remove();
  };
}
