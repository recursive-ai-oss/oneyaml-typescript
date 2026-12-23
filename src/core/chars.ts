// The character classes of YAML 1.2.2 chapter 5, by UTF-16 code unit.

export const TAB = 0x09;
export const LF = 0x0a;
export const CR = 0x0d;
export const SPACE = 0x20;
export const BOM = 0xfeff;

export const WHITE = 1;
export const BREAK = 2;
export const FLOW = 4;
/** `[0-9A-Za-z-]`, ns-word-char. */
export const WORD = 8;
/** ns-uri-char apart from `%`. */
export const URI = 16;
/** Cannot begin a plain scalar unless the next character allows it. */
export const INDICATOR = 32;

const table = new Uint8Array(128);
function mark(characters: string, bit: number): void {
  for (let i = 0; i < characters.length; i++) {
    const code = characters.charCodeAt(i);
    table[code] = (table[code] as number) | bit;
  }
}
const words = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-";
mark(" \t", WHITE);
mark("\n\r", BREAK);
mark(",[]{}", FLOW);
mark(words, WORD | URI);
mark("#;/?:@&=+$,_.!~*'()[]", URI);
mark("-?:,[]{}#&*!|>'\"%@`", INDICATOR);

/** The classes of a code unit; `NaN` (past the end) has none. */
export function classOf(code: number): number {
  return code < 128 ? (table[code] as number) : 0;
}

export function isBreak(code: number): boolean {
  return code === LF || code === CR;
}

export function isWhite(code: number): boolean {
  return code === SPACE || code === TAB;
}

/** White space, a line break or the end of the text (`NaN`). */
export function isBlank(code: number): boolean {
  return code === SPACE || code === LF || code === TAB || code === CR || Number.isNaN(code);
}

export function hexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  const lower = code | 0x20;
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : -1;
}

/** The length of `text` in UTF-8, without encoding it. */
export function utf8Length(text: string, start = 0, end = text.length): number {
  let bytes = end - start;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) continue;
    // A surrogate pair is four bytes: two units, two more each would be six.
    if (code < 0x800 || (code >= 0xd800 && code <= 0xdfff)) bytes += 1;
    else bytes += 2;
  }
  return bytes;
}
