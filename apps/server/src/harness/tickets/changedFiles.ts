// What the owner's gate (`smoke_gate.py`) says of a changed file: `RISK_WORDS`, over every file that
// changed, tests and documents too. Both must let the same merge through, so a change here goes there
// too. BaseChanges.test.ts compares the two on a computer that has the gate.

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
