// Text back to bytes, in the encoding the bytes were read from.

export type Encoding = "utf-8" | "utf-16be" | "utf-16le" | "utf-32be" | "utf-32le";

/** The encoding of a stream's bytes, told apart as YAML 1.2.2 section 5.2 says. */
export function encodingOf(bytes: Uint8Array): Encoding {
  const [a, b, c, d] = bytes;
  if (a === 0 && b === 0 && c === 0xfe && d === 0xff) return "utf-32be";
  if (a === 0 && b === 0 && c === 0 && d !== undefined) return "utf-32be";
  if (a === 0xff && b === 0xfe && c === 0 && d === 0) return "utf-32le";
  if (b === 0 && c === 0 && d === 0) return "utf-32le";
  if ((a === 0xfe && b === 0xff) || (a === 0 && b !== undefined)) return "utf-16be";
  if ((a === 0xff && b === 0xfe) || (a !== undefined && b === 0)) return "utf-16le";
  return "utf-8";
}

export function encode(text: string, encoding: Encoding): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(text);
  const little = encoding.endsWith("le");
  const wide = encoding.startsWith("utf-32");
  const size = wide ? 4 : 2;
  const view = new DataView(new ArrayBuffer(text.length * size));
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    if (wide) {
      const point = text.codePointAt(i) as number;
      if (point > 0xffff) i++;
      view.setUint32(at, point, little);
    } else {
      view.setUint16(at, text.charCodeAt(i), little);
    }
    at += size;
  }
  return new Uint8Array(view.buffer, 0, at);
}
