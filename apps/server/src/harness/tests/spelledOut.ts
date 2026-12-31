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
