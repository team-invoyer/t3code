import { liveCommandsShownWhole } from "@t3tools/shared/ownerText";

/** The text with all that nobody can see spelled out, a new line included. */
export const spelledOut = (text: string) =>
  Array.from(text, (char) =>
    liveCommandsShownWhole([char]) ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`,
  ).join("");

/** At most that many characters of it, `mark` included. */
export const cutTo = (text: string, most: number, mark = "…") => {
  const all = Array.from(text);
  return all.length <= most ? text : `${all.slice(0, most - mark.length).join("")}${mark}`;
};

/** A branch or a repository by a record's word. Neither has a space, so it can't read on as a sentence. */
export const named = (name: string) => cutTo(spelledOut(name).replaceAll(" ", "\\u{20}"), 100);

/** An agent's words inside one of the app's sentences: on one line, in marks they can't close. */
export const quoted = (text: string, most = 300) => {
  const line = text
    .replace(/[\s\p{C}]+/gu, " ")
    .replace(/[“”„"]/gu, "'")
    .trim();
  return `“${cutTo(line, most)}”`;
};
