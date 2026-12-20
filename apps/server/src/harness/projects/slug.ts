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

/**
 * Folder names an existing repo folder for `name` may have: the slug, the slug without a real dot
 * suffix (`Kasdar.lt` → `kasdar`) and the name itself lowercased (`akountable.me`). A hyphen part
 * is never dropped, so "BRC API" does not match `brc`; a hidden name (`.config`) is never one.
 */
export function slugVariants(name: string): Array<string> {
  const plain = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, "-");
  const variants = [
    projectSlug(name),
    projectSlug(name.trim().replace(/\.[a-z]{2,}$/iu, "")),
    plain,
  ];
  return [...new Set(variants)].filter(
    (variant) => variant !== "" && !variant.startsWith(".") && !/[/\\]/u.test(variant),
  );
}
