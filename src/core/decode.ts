// Turns input into text: bytes are UTF-8, UTF-16 or UTF-32, told apart as
// YAML 1.2.2 section 5.2 says. Nothing ill-formed is replaced or skipped.
import { yamlError } from "../errors.ts";
import type { Input } from "../types.ts";
import { utf8Length } from "./chars.ts";
import { errorAt } from "./errors.ts";

// Keeping the mark makes offsets the same for a string and for its bytes.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The decoded text of `input`, refusing more than `maxBytes` of UTF-8. */
export function decode(input: Input, maxBytes: number): string {
  let text: string;
  if (typeof input === "string") {
    // Asking the engine first is far faster than searching a long text.
    if (!(input as { isWellFormed?(): boolean }).isWellFormed?.()) {
      const lone = /[\ud800-\udfff]/u.exec(input);
      if (lone) throw errorAt("encoding", "unpaired surrogate", input, lone.index);
    }
    text = input;
  } else {
    // A detached or out-of-bounds view has no bytes, and cannot be decoded.
    if (input.length === 0) return "";
    // No encoding spends more than four bytes where UTF-8 spends one, so this
    // much input cannot fit and is not worth decoding.
    if (input.length > maxBytes * 4) throw tooLarge();
    text = decodeBytes(input);
  }
  const length = text.length;
  if (length > maxBytes || (length * 3 > maxBytes && utf8Length(text) > maxBytes)) throw tooLarge();
  return text;
}

/** Whether the bytes begin with a byte order mark in any encoding. */
export function startsWithMark(bytes: Uint8Array): boolean {
  const [a, b, c, d] = bytes;
  return (
    (a === 0xef && b === 0xbb && c === 0xbf) ||
    (a === 0xfe && b === 0xff) ||
    (a === 0xff && b === 0xfe) ||
    (a === 0 && b === 0 && c === 0xfe && d === 0xff)
  );
}

function tooLarge(): Error {
  return yamlError("limit", "the input is larger than maxInputBytes", {
    line: 1,
    column: 1,
    offset: 0,
  });
}

function decodeBytes(bytes: Uint8Array): string {
  const [a, b, c, d] = bytes;
  if (a === 0 && b === 0 && c === 0xfe && d === 0xff) return utf32(bytes, false);
  if (a === 0 && b === 0 && c === 0 && d !== undefined) return utf32(bytes, false);
  if (a === 0xff && b === 0xfe && c === 0 && d === 0) return utf32(bytes, true);
  if (b === 0 && c === 0 && d === 0) return utf32(bytes, true);
  if ((a === 0xfe && b === 0xff) || (a === 0 && b !== undefined)) return utf16(bytes, false);
  if ((a === 0xff && b === 0xfe) || (a !== undefined && b === 0)) return utf16(bytes, true);
  try {
    return utf8.decode(bytes);
  } catch {
    const valid = utf8.decode(bytes.subarray(0, validUtf8(bytes)));
    throw errorAt("encoding", "the input is not valid UTF-8", valid, valid.length);
  }
}

/** The length of the longest well-formed UTF-8 prefix (Unicode, table 3-7). */
function validUtf8(bytes: Uint8Array): number {
  let i = 0;
  const within = (at: number, low: number, high: number): boolean => {
    const byte = bytes[at];
    return byte !== undefined && byte >= low && byte <= high;
  };
  const tail = (at: number): boolean => within(at, 0x80, 0xbf);
  while (i < bytes.length) {
    const byte = bytes[i] as number;
    if (byte < 0x80) i += 1;
    else if (byte >= 0xc2 && byte <= 0xdf && tail(i + 1)) i += 2;
    else if (
      byte >= 0xe0 &&
      byte <= 0xef &&
      within(i + 1, byte === 0xe0 ? 0xa0 : 0x80, byte === 0xed ? 0x9f : 0xbf) &&
      tail(i + 2)
    ) {
      i += 3;
    } else if (
      byte >= 0xf0 &&
      byte <= 0xf4 &&
      within(i + 1, byte === 0xf0 ? 0x90 : 0x80, byte === 0xf4 ? 0x8f : 0xbf) &&
      tail(i + 2) &&
      tail(i + 3)
    ) {
      i += 4;
    } else {
      break;
    }
  }
  return i;
}

/** Collects code units into a string a block at a time. */
class Units {
  private readonly block: number[] = [];
  private text = "";

  push(unit: number): void {
    if (this.block.push(unit) === 8192) this.flush();
  }

  finish(): string {
    this.flush();
    return this.text;
  }

  fail(message: string): never {
    const text = this.finish();
    throw errorAt("encoding", message, text, text.length);
  }

  private flush(): void {
    this.text += String.fromCharCode.apply(null, this.block);
    this.block.length = 0;
  }
}

function utf16(bytes: Uint8Array, little: boolean): string {
  const units = new Units();
  const low = little ? 0 : 1;
  const unit = (at: number): number =>
    (bytes[at + low] as number) | ((bytes[at + 1 - low] as number) << 8);
  let i = 0;
  for (; i + 1 < bytes.length; i += 2) {
    const first = unit(i);
    if (first >= 0xd800 && first <= 0xdfff) {
      const second = first <= 0xdbff && i + 3 < bytes.length ? unit(i + 2) : 0;
      if (second < 0xdc00 || second > 0xdfff) units.fail("unpaired surrogate in UTF-16");
      units.push(first);
      units.push(second);
      i += 2;
    } else {
      units.push(first);
    }
  }
  if (i < bytes.length) units.fail("the input ends inside a UTF-16 code unit");
  return units.finish();
}

function utf32(bytes: Uint8Array, little: boolean): string {
  const units = new Units();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;
  for (; i + 3 < bytes.length; i += 4) {
    const point = view.getUint32(i, little);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
      units.fail("not a character in UTF-32");
    }
    if (point < 0x10000) {
      units.push(point);
    } else {
      units.push(0xd800 + ((point - 0x10000) >> 10));
      units.push(0xdc00 + ((point - 0x10000) & 0x3ff));
    }
  }
  if (i < bytes.length) units.fail("the input ends inside a UTF-32 code unit");
  return units.finish();
}
