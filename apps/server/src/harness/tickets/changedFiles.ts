// What the owner's gate (`smoke_gate.py`) says of a changed file: `is_exempt`, `package_roots`,
// `bound` and `RISK_WORDS`. Both must let the same merge through, so a change here goes there too.
// BaseChanges.test.ts compares the two on a computer that has the gate.

const EXEMPT =
  /(?:^|\/)(?:(?:tests?|__tests__|docs|\.github)\/[^\n]*|[^/]*\.md|CHANGELOG[^/]*|LICENSE[^/]*|[^/]*\.(?:test|spec)\.[^/]*|[^/]*\.snap)$/u;
/** What a server or a browser runs or shows: a folder called tests or docs alone hides none of it. */
const RUNS =
  /\.(?:php|phtml|phar|js|mjs|cjs|ts|tsx|jsx|vue|svelte|tpl|twig|html?|xhtml|css|s[ac]ss|less|sql|py|rb|pl|cgi|svg|inc|htaccess|user\.ini)$/iu;
const TEST_NAME = /(?:\.(?:test|spec)\.[^/]*|Test\.php)$/u;
const TEST_FOLDERS = new Set(["tests", "test", "docs", "spec", "__tests__"]);
const OTHERS_FOLDERS = new Set(["vendor", "node_modules", ".repos"]);
export const PACKAGE_FILES: ReadonlySet<string> = new Set([
  "package.json",
  "composer.json",
  "config.xml",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
]);

/** The folders of a repository's packages, the repository itself included. */
export const packageRoots = (files: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set([
    "",
    ...files.flatMap((file) => {
      const at = file.lastIndexOf("/");
      return PACKAGE_FILES.has(file.slice(at + 1)) ? [file.slice(0, Math.max(at, 0))] : [];
    }),
  ]);

/** Only a package's own folders for tests and documents hold nothing else. */
const isExempt = (file: string, roots: ReadonlySet<string>): boolean => {
  if (!EXEMPT.test(file)) return false;
  const folders = file.split("/").slice(0, -1);
  return (
    !RUNS.test(file) ||
    TEST_NAME.test(file) ||
    folders.some(
      (name, at) =>
        OTHERS_FOLDERS.has(name) ||
        (TEST_FOLDERS.has(name) && roots.has(folders.slice(0, at).join("/"))),
    )
  );
};

/** Whether the owner's OK is about this file's exact content. Workflows run, so it is about them. */
export const isBound = (file: string, roots: ReadonlySet<string>): boolean =>
  file.startsWith(".github/") || !isExempt(file, roots);

/** Found anywhere in the lower-cased path. The texts are for the owner. */
export const RISK_WORDS = {
  migration: "database change",
  ".sql": "database change",
  payment: "payments",
  checkout: "payments",
  billing: "payments",
  refund: "payments",
  auth: "sign-in",
  login: "sign-in",
  password: "sign-in",
  permission: "permissions",
  polic: "permissions",
  role: "permissions",
};

/** Why these files make a change risky whatever its test says: each subject with its first file. */
export function riskReasons(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const found = new Map<string, string>();
  for (const file of files) {
    for (const [word, subject] of Object.entries(RISK_WORDS)) {
      if (file.toLowerCase().includes(word) && !found.has(subject)) found.set(subject, file);
    }
  }
  return Array.from(found, ([subject, file]) => `${subject} (${file})`);
}
