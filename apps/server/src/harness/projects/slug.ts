/** Lowercase kebab-case, ASCII only: NFD splits ą č ę ė į š ų ū ž into a letter and a mark. */
export function projectSlug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `slug`, else `slug-2`, `slug-3`, … — the first name `taken` refuses. */
export function pickFolderName(slug: string, taken: (name: string) => boolean): string {
  if (!taken(slug)) return slug;
  for (let suffix = 2; ; suffix++) {
    const name = `${slug}-${suffix}`;
    if (!taken(name)) return name;
  }
}
