// What the text of a plain scalar means under the Core schema of YAML 1.2.2,
// section 10.3.2.

/** The result for an integer with more digits than `maxNumberDigits`. */
export const TOO_MANY_DIGITS: unique symbol = Symbol("too many digits");

/**
 * The value of the plain scalar at `start..end` of `text`: `null`, a boolean, a
 * number, a bigint for an integer that a number cannot hold exactly, or else the
 * text itself.
 */
export function resolvePlain(text: string, start: number, end: number, maxDigits: number): unknown {
  if (start === end) return null;
  const first = text.charCodeAt(start);
  if (first <= 0x39) {
    // Digits, `+`, `-` and `.`.
    if (first >= 0x30 || first === 0x2b || first === 0x2d || first === 0x2e) {
      return resolveNumber(text, start, end, maxDigits);
    }
    return text.slice(start, end);
  }
  const value = text.slice(start, end);
  const length = end - start;
  if (length > 5) return value;
  // Only `n`, `t`, `f` and `~`, in either case, open a keyword.
  if (first === 0x6e || first === 0x4e) {
    return value === "null" || value === "Null" || value === "NULL" ? null : value;
  }
  if (first === 0x74 || first === 0x54) {
    return value === "true" || value === "True" || value === "TRUE" ? true : value;
  }
  if (first === 0x66 || first === 0x46) {
    return value === "false" || value === "False" || value === "FALSE" ? false : value;
  }
  return first === 0x7e && length === 1 ? null : value;
}

/** Whether `value` is written as a Core integer. */
export function isIntegerText(value: string): boolean {
  return /^(?:[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$/.test(value);
}

/** The offset after the run of decimal digits at `from`. */
function digitsEnd(text: string, from: number, end: number): number {
  let i = from;
  while (i < end && (text.charCodeAt(i) - 0x30) >>> 0 <= 9) i++;
  return i;
}

/** An integer written as `source`, exactly. */
function integer(source: string): number | bigint {
  const near = Number(source);
  // Adding zero turns `-0` into `0`: an integer has no negative zero.
  return Number.isSafeInteger(near) ? near + 0 : BigInt(source);
}

function resolveNumber(text: string, start: number, end: number, maxDigits: number): unknown {
  const sign = text.charCodeAt(start);
  const signed = sign === 0x2b || sign === 0x2d;
  const digits = signed ? start + 1 : start;
  let i = digits;
  let small = 0;
  while (i < end) {
    const digit = text.charCodeAt(i) - 0x30;
    if (digit >>> 0 > 9) break;
    small = small * 10 + digit;
    i++;
  }
  const whole = i - digits;
  if (i === end) {
    if (whole === 0) return text.slice(start, end);
    if (whole > maxDigits) return TOO_MANY_DIGITS;
    // Fifteen digits are always exact.
    if (whole <= 15) return sign === 0x2d ? 0 - small : small;
    return integer(text.slice(start, end));
  }
  const next = text.charCodeAt(i);
  // `0o17` and `0x1F`, which take no sign.
  if ((next === 0x6f || next === 0x78) && !signed && whole === 1 && sign === 0x30) {
    const source = text.slice(start, end);
    if (!(next === 0x6f ? /^0o[0-7]+$/ : /^0x[0-9a-fA-F]+$/).test(source)) return source;
    return source.length - 2 > maxDigits ? TOO_MANY_DIGITS : integer(source);
  }
  let fraction = 0;
  if (next === 0x2e) {
    const after = digitsEnd(text, i + 1, end);
    fraction = after - i - 1;
    i = after;
  }
  if (whole === 0 && fraction === 0) return special(text.slice(start, end));
  if (i < end && (text.charCodeAt(i) | 0x20) === 0x65) {
    let from = i + 1;
    const mark = text.charCodeAt(from);
    if (mark === 0x2b || mark === 0x2d) from++;
    const after = digitsEnd(text, from, end);
    if (after > from) i = after;
  }
  const source = text.slice(start, end);
  return i === end ? Number(source) : source;
}

/** The infinities and not-a-number. */
function special(source: string): unknown {
  switch (source) {
    case ".inf":
    case ".Inf":
    case ".INF":
    case "+.inf":
    case "+.Inf":
    case "+.INF":
      return Number.POSITIVE_INFINITY;
    case "-.inf":
    case "-.Inf":
    case "-.INF":
      return Number.NEGATIVE_INFINITY;
    case ".nan":
    case ".NaN":
    case ".NAN":
      return Number.NaN;
    default:
      return source;
  }
}
