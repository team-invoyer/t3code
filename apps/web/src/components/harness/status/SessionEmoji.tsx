/**
 * The state of a session, for the eye only: the row says it in words. It is drawn by CSS, so it is
 * neither read out nor copied. The column is as wide as the dot it replaced, also without an emoji.
 */
export function SessionEmoji({ emoji }: { readonly emoji: string | null }) {
  return (
    <span
      aria-hidden
      data-session-emoji={emoji ?? ""}
      className="-mx-1 flex h-3 w-4 shrink-0 items-center justify-center text-2xs leading-3 before:content-[attr(data-session-emoji)]"
    />
  );
}
