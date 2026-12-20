// Last line of defence: anything leaving the credentials path for a client, a thread or a log
// passes through here, so a cached value that slipped into a string is cut out of it.

const MIN_SECRET_LENGTH = 4;

export const scrub = (text: string, secrets: Iterable<string>): string => {
  let out = text;
  // Longest first, so a secret that contains a shorter one is cut out whole.
  const ordered = [...secrets]
    .filter((secret) => secret.length >= MIN_SECRET_LENGTH)
    .toSorted((a, b) => b.length - a.length);
  for (const secret of ordered) out = out.split(secret).join("[redacted]");
  return out;
};
