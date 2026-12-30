import {
  type OwnerTextEdit,
  applyOwnerTextEdits,
  isSignOffToken,
  mayDiffer,
  ownerTextEdits,
} from "@t3tools/shared/ownerText";
import { type M, mSource } from "gt-react-native";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { createAssistantTextSelector } from "@t3tools/shared/assistantCitations";
import {
  splitCodexArtifactTemplateMarkdown,
  renderCodexInlineDirectivesAsMarkdown,
} from "@t3tools/shared/codexMarkdownDirectives";
import { splitMarkdownDetails } from "./markdownDetails";
import {
  markdownReferenceDefinitions,
  parseMarkdownDocument,
  withReferenceDefinitions,
  type MarkdownNode,
} from "./markdownDocument";

type CodeText = (code: string) => string;

function renderedText(
  node: MarkdownNode,
  restoreMath: (value: string) => string,
  codeText: CodeText,
): string {
  if (
    node.type === "definition" ||
    node.type === "image" ||
    node.type === "imageReference" ||
    node.type === "html" ||
    (node.type === "code" && node.lang === "mermaid")
  )
    return "";
  if ("value" in node) {
    const value = restoreMath(node.value);
    return node.type === "inlineCode" || node.type === "code" ? codeText(value) : value;
  }
  if ("children" in node) {
    const inline =
      node.type === "paragraph" ||
      node.type === "heading" ||
      node.type === "link" ||
      node.type === "linkReference" ||
      node.type === "emphasis" ||
      node.type === "strong" ||
      node.type === "delete" ||
      node.type === "tableCell";
    return node.children
      .map((child) => renderedText(child, restoreMath, codeText))
      .filter((text) => text.length > 0)
      .join(inline ? "" : "\n");
  }
  return node.type === "break" ? "\n" : "";
}

function citationText(markdown: string, codeText: CodeText): string {
  const formulas = markdownMathRanges(markdown);
  let marker = "\ue000t3math";
  while (markdown.includes(marker)) marker += "_";
  const tokens = formulas.map((_, index) => `${marker}${index}\ue001`);
  let cursor = 0;
  let prose = "";
  for (const [index, formula] of formulas.entries()) {
    prose += markdown.slice(cursor, formula.start) + tokens[index];
    cursor = formula.end;
  }
  prose += markdown.slice(cursor);
  return renderedText(
    parseMarkdownDocument(prose),
    (value) =>
      value.replace(new RegExp(`${marker}(\\d+)\ue001`, "g"), (_, index: string) => {
        const formula = formulas[Number(index)]!;
        const tex = formula.tex.trim();
        return formula.display ? `\\[\n${tex}\n\\]` : `\\(${tex}\\)`;
      }),
    codeText,
  );
}

function citationSegments(
  markdown: string,
  path = "",
  definitions = markdownReferenceDefinitions(markdown),
  m: M,
  codeText: CodeText,
): Array<{ path: string; text: string }> {
  return splitMarkdownDetails(markdown, m).flatMap((block, index) => {
    if (block.kind === "details")
      return citationSegments(block.body, `${path}${index}/`, definitions, m, codeText);
    return splitCodexArtifactTemplateMarkdown(block.markdown).flatMap((segment, segmentIndex) =>
      segment.kind === "markdown"
        ? [
            {
              path: `${path}${index}:${segmentIndex}`,
              text: citationText(
                renderCodexInlineDirectivesAsMarkdown(
                  withReferenceDefinitions(segment.markdown, definitions),
                ),
                codeText,
              ),
            },
          ]
        : [],
    );
  });
}

function occurrences(text: string, quote: string): number[] {
  const result: number[] = [];
  for (let index = text.indexOf(quote); index !== -1; index = text.indexOf(quote, index + 1))
    result.push(index);
  return result;
}

const normalize = (value: string) => value.replace(/\s+/g, " ");
const asWritten: CodeText = (code) => code;
/** Code keeps its length but no word, as it shows as it is written. */
const withoutWords: CodeText = (code) =>
  isSignOffToken(code) ? code : code.replace(/\S/g, "\uFFFC");

/** Where a place in the shown text is in the written one; a reworded part counts as a whole. */
function writtenPlace(
  edits: ReadonlyArray<OwnerTextEdit>,
  shown: number,
  side: "start" | "end",
): number {
  let gone = 0;
  for (const { start, end, text } of edits) {
    const from = start - gone;
    const to = from + text.length;
    if (shown < from || (shown === from && (side === "end" || text !== ""))) break;
    if (shown < to || (shown === to && side === "end")) return side === "start" ? start : end;
    gone += end - start - text.length;
  }
  return shown + gone;
}

function replySegments(markdown: string, m: M, byOthers: boolean) {
  const written = citationSegments(markdown, undefined, undefined, m, asWritten);
  const prose =
    !byOthers && mayDiffer(markdown)
      ? citationSegments(markdown, undefined, undefined, m, withoutWords)
      : null;
  return written.flatMap(({ path, text }, index) => {
    if (text.trim() === "") return [];
    const edits = prose === null ? [] : ownerTextEdits(normalize(prose[index]!.text));
    return [{ path, text, edits, shown: applyOwnerTextEdits(normalize(text), edits) }];
  });
}

/** Finds the selected `text`, which is what the reply shows, and quotes what was written there. */
export function collectMobileAssistantTextSelectors(
  markdown: string,
  path: string,
  text: string,
  m: M = mSource,
  /** Not an agent's, see `ownerMarkdown`. */
  byOthers = false,
) {
  if (!text.trim()) return [];
  const quote = normalize(text);
  const segments = replySegments(markdown, m, byOthers);
  const segmentIndex = segments.findIndex((segment) => segment.path === path);
  const segment = segments[segmentIndex];
  if (!segment) return [];
  /** The whole text of one kind, and where this segment starts in it. */
  const whole = (textOf: (entry: (typeof segments)[number]) => string) => {
    const throughSegment = segments
      .slice(0, segmentIndex + 1)
      .map(textOf)
      .join("\n");
    return {
      text: normalize(segments.map(textOf).join("\n")),
      offset: normalize(throughSegment).length - normalize(textOf(segment)).length,
    };
  };
  const written = whole((entry) => entry.text);
  const shown = whole((entry) => entry.shown);
  const matches = occurrences(shown.text, quote);
  const localMatches = occurrences(segment.shown, quote);
  if (localMatches.length > 20) return [];
  return localMatches.flatMap((localStart) => {
    const index = matches.indexOf(shown.offset + localStart);
    if (index === -1) return [];
    const start = written.offset + writtenPlace(segment.edits, localStart, "start");
    const end = written.offset + writtenPlace(segment.edits, localStart + quote.length, "end");
    const selector = createAssistantTextSelector(written.text, start, end);
    const passage = written.text.slice(start, end);
    return selector
      ? [
          {
            selector: { ...selector, text: passage === quote ? text : passage },
            index,
            count: matches.length,
          },
        ]
      : [];
  });
}

/** What a selection of reworded text holds as it was written; null when it is that, or unclear. */
export function writtenSelection(markdown: string, text: string, byOthers = false): string | null {
  if (!mayDiffer(markdown)) return null;
  const passages = new Set(
    replySegments(markdown, mSource, byOthers).flatMap(({ path }) =>
      collectMobileAssistantTextSelectors(markdown, path, text, mSource, byOthers).map(
        ({ selector }) => selector.text,
      ),
    ),
  );
  const [passage] = passages;
  return passages.size === 1 && passage !== undefined && passage !== text ? passage : null;
}
