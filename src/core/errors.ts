// Errors at an offset of the decoded text.
import { type Position, type YAMLError, type YAMLErrorCode, yamlError } from "../errors.ts";
import { BOM, CR, LF } from "./chars.ts";

/**
 * Line and column of `offset`: LF, CR LF and a lone CR end lines, columns count
 * code points, and byte order marks that open a line are not counted.
 */
export function positionAt(text: string, offset: number): Position {
  let line = 1;
  let start = 0;
  for (let i = 0; i < offset; i++) {
    const code = text.charCodeAt(i);
    if (code === LF || (code === CR && text.charCodeAt(i + 1) !== LF)) {
      line++;
      start = i + 1;
    }
  }
  while (start < offset && text.charCodeAt(start) === BOM) start++;
  let column = 1;
  for (let i = start; i < offset; i++) {
    const code = text.charCodeAt(i);
    // The second unit of a surrogate pair is not another character.
    if (code < 0xdc00 || code > 0xdfff) column++;
  }
  return { line, column, offset };
}

export function errorAt(
  code: YAMLErrorCode,
  message: string,
  text: string,
  offset: number,
): YAMLError {
  return yamlError(code, message, positionAt(text, offset));
}

// Messages end up in logs, so they hold no more of the input than a short key or
// one character, and nothing that a terminal would act on.

const SHOWN = 40;

/** `text` cut short, with every unprintable character escaped. */
export function shortened(text: string): string {
  let cut = text;
  if (text.length > SHOWN) {
    // Not between the two units of a surrogate pair.
    const last = text.charCodeAt(SHOWN - 1);
    cut = `${text.slice(0, last >= 0xd800 && last < 0xdc00 ? SHOWN - 1 : SHOWN)}...`;
  }
  return JSON.stringify(cut)
    .slice(1, -1)
    .replace(/\\(["\\])|[\x7f-\x9f\u2028\u2029\ufffe\uffff]|\p{Cf}/gu, (found, plain?: string) => {
      if (plain !== undefined) return plain;
      const units = found.split("").map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"));
      return units.map((unit) => `\\u${unit}`).join("");
    });
}

/** `text` in quotes, cut short. */
export function quoted(text: string): string {
  return `"${shortened(text)}"`;
}

/** The character at `at`, which is one that may not stand there. */
export function notAllowed(text: string, at: number): string {
  const code = text.codePointAt(at) as number;
  if (code === BOM) return "a byte order mark is not allowed here";
  return `the character ${codePointName(code)} is not allowed here`;
}

export function codePointName(code: number): string {
  return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
}

export const TAB_INDENT = "a tab cannot be used for indentation; use spaces";
