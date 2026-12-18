// An item fills a page only when scheme, host and port all match exactly: no subdomains, no
// http↔https. 1Password stores bare hosts as https, so an item URL without a scheme is https.

const parse = (url: string): URL | null => {
  try {
    const parsed = new URL(url.includes("://") ? url : `https://${url}`);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
};

/** The page's origin (`https://host[:port]`), or null for anything that is not http(s). */
export const siteOrigin = (url: string): string | null => {
  const parsed = parse(url.trim());
  return parsed === null || !url.includes("://") ? null : parsed.origin;
};

export const matchesOrigin = (itemUrl: string, origin: string): boolean =>
  parse(itemUrl.trim())?.origin === origin;
