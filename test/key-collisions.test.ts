import assert from "node:assert/strict";
import { test } from "node:test";
import { type ParseOptions, parse, parseAll, parseDocument, YAMLLimitError } from "oneyaml";
import { DEFAULT_SCHEMA, load, loadAll, Type, YAMLException } from "oneyaml/compat/js-yaml";

const untrusted: ParseOptions = { limits: "untrusted" };
const REFUSED = /maxKeyCollisions/;

/** V8's hash of a 32-bit integer, written here apart from the library's. */
function hash32(key: number): number {
  let k = (~key + (key << 15)) | 0;
  k ^= k >>> 12;
  k = (k + (k << 2)) | 0;
  k ^= k >>> 4;
  k = Math.imul(k, 2057);
  k ^= k >>> 16;
  return k & 0x3fffffff;
}

/** V8's hash of 64 bits, in exact arithmetic. */
function hash64(key: bigint): number {
  const all = (1n << 64n) - 1n;
  let h = (~key + (key << 18n)) & all;
  h ^= h >> 31n;
  h = (h * 21n) & all;
  h ^= h >> 11n;
  h = (h + (h << 6n)) & all;
  h ^= h >> 22n;
  return Number(h & 0x3fffffffn);
}

function doubleBits(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0);
}

/** `count` numbers that share a bucket in any table of up to 1,024 buckets. */
function crafted(count: number, make: (i: number) => number, hash: (n: number) => number) {
  const found: number[] = [];
  for (let i = 0; found.length < count; i++) {
    const n = make(i);
    if ((hash(n) & 1023) === 7) found.push(n);
  }
  return found;
}

const mapping = (keys: readonly (string | number | bigint)[]): string =>
  keys.map((key) => `${key}: 1\n`).join("");

const integers = crafted(1100, (i) => i, hash32);
const floats = crafted(
  1100,
  (i) => i + 0.5,
  (n) => hash64(doubleBits(n)),
);
// Integers outside 32 bits are doubles to V8, as timestamps in milliseconds are.
const large = crafted(
  1100,
  (i) => 2 ** 40 + i,
  (n) => hash64(doubleBits(n)),
);
const bigints = Array.from({ length: 1100 }, (_, i) => (BigInt(i + 1) << 64n) + 5n);
const negative = bigints.map((n, i) => (i % 2 === 0 ? -n : n));
const long = (count: number, length = 16500): string[] =>
  Array.from({ length: count }, (_, i) => `k${String(i).padStart(length - 1, "0")}`);
// An implicit key may only be 1,024 characters long.
const explicit = (keys: readonly string[]): string => keys.map((key) => `? ${key}\n: 1\n`).join("");

/** Every way to load values, and the error each gives. */
const calls: [string, (text: string) => unknown, new (...args: never[]) => Error][] = [
  ["parse", (text) => parse(text, untrusted), YAMLLimitError],
  ["parse with maps", (text) => parse(text, { ...untrusted, maps: true }), YAMLLimitError],
  ["parseAll", (text) => parseAll(text, untrusted), YAMLLimitError],
  ["get", (text) => parseDocument(text, untrusted).get([]), YAMLLimitError],
  ["load", (text) => load(text, { limits: "untrusted" }), YAMLException],
  ["loadAll", (text) => loadAll(text, { limits: "untrusted" }), YAMLException],
];

for (const [kind, keys] of Object.entries({ integers, floats, large, bigints, negative })) {
  test(`crafted ${kind} are refused by every way to load`, () => {
    const text = mapping(keys);
    for (const [name, call, error] of calls) {
      assert.throws(
        () => call(text),
        (thrown: Error) => thrown instanceof error && REFUSED.test(thrown.message),
        name,
      );
    }
  });
}

test("the error is at the key that passes the limit", () => {
  // All share a bucket, so the first check, at 1,024 keys, is the one that refuses.
  assert.throws(
    () => parse(mapping(integers), untrusted),
    (error: YAMLLimitError) => error.code === "limit" && error.line === 1024 && error.column === 1,
  );
  assert.throws(
    () => load(mapping(integers), { limits: "untrusted" }),
    (error: YAMLException) => error.mark?.line === 1023 && error.mark.column === 0,
  );
});

test("fewer than 1,024 keys are never refused, and the default has no limit", () => {
  const short = mapping(integers.slice(0, 1023));
  assert.equal(Object.keys(parse(short, untrusted) as object).length, 1023);
  assert.equal(Object.keys(parse(mapping(integers)) as object).length, 1100);
  assert.equal(Object.keys(load(mapping(integers)) as object).length, 1100);
  const none = { limits: { preset: "untrusted", maxKeyCollisions: Infinity } } as const;
  assert.equal(
    (parse(mapping(bigints), { ...none, maps: true }) as Map<unknown, unknown>).size,
    1100,
  );
});

test("the average is what is limited", () => {
  // 1,024 keys that all collide average 511.5 earlier keys each.
  const text = mapping(integers.slice(0, 1024));
  parse(text, { limits: { maxKeyCollisions: 512 } });
  assert.throws(() => parse(text, { limits: { maxKeyCollisions: 511 } }), REFUSED);
});

test("ordinary numeric keys pass", () => {
  let random = 12345;
  const next = (): number => {
    random = (Math.imul(random, 1664525) + 1013904223) | 0;
    return random;
  };
  const count = 100_000;
  const make: [string, (i: number) => number][] = [
    ["consecutive", (i) => i],
    ["tens", (i) => i * 10],
    ["1,024s", (i) => i * 1024],
    ["65,536s", (i) => i * 65536],
    ["seconds", (i) => 1_700_000_000 + i],
    ["milliseconds", (i) => 1_700_000_000_000 + i * 1000],
    ["halves", (i) => i + 0.5],
    ["random", next],
  ];
  for (const [name, key] of make) {
    const keys = new Set(Array.from({ length: count }, (_, i) => key(i)));
    const value = parse(mapping([...keys]), { ...untrusted, maps: true });
    assert.equal((value as Map<unknown, unknown>).size, keys.size, name);
  }
});

test("long keys of equal length are counted over the whole load", () => {
  // 128 keys of one length make 8,128 pairs, and 129 make 8,256, over 64 * 128.
  const under = long(128);
  const over = long(129);
  assert.equal(Object.keys(parse(explicit(under), untrusted) as object).length, 128);
  load(explicit(under), { limits: "untrusted" });
  // One key to a mapping, so that no mapping is large.
  const apart = over.map((key) => `- ? ${key}\n  : 1\n`).join("");
  for (const text of [explicit(over), apart]) {
    for (const [name, call, error] of calls) {
      assert.throws(() => call(text), error, name);
      assert.throws(() => call(text), REFUSED, name);
    }
    assert.throws(() => parseDocument(text, untrusted), REFUSED);
    parse(text);
  }
  // Different lengths do not collide.
  const varied = Array.from({ length: 200 }, (_, i) => "v".repeat(16400 + i));
  parse(explicit(varied), untrusted);
});

test("long anchor names are counted too", () => {
  const text = long(129)
    .map((name) => `- &${name} 1\n`)
    .join("");
  for (const [name, call] of calls) assert.throws(() => call(text), REFUSED, name);
  assert.throws(() => parseDocument(text, untrusted), REFUSED);
});

test("a document with long numbers as keys is counted when opened", () => {
  // Past maxNumberDigits these are only compared, by their text.
  const text = explicit(long(129).map((key) => `1${key.slice(1)}`));
  assert.throws(() => parseDocument(text, untrusted), REFUSED);
});

test("keys inside collection keys are counted", () => {
  const strings = `? [${long(129).join(", ")}]\n: 1\n`;
  assert.throws(() => parse(strings, untrusted), REFUSED);
  // Numbers there are compared by their text, so however crafted they cost little.
  const numbers = `? [${integers.join(", ")}]\n: 1\n`;
  assert.equal((parse(numbers, untrusted) as Map<unknown, unknown>).size, 1);
});

test("numbers and the integers beyond them stay apart in collection keys", () => {
  const text = "? [9007199254740992.0]\n: 1\n? [9007199254740992]\n: 2\n";
  assert.equal((parse(text) as Map<unknown, unknown>).size, 2);
});

test("a long tag finds its js-yaml type, and no other", () => {
  const tag = `!${"t".repeat(20_000)}`;
  const type = new Type(tag, { kind: "scalar", construct: (data) => `${data}!` });
  const schema = DEFAULT_SCHEMA.extend([type]);
  assert.equal(load(`!<${tag}> a`, { schema }), "a!");
  assert.throws(() => load(`!<${tag}x> a`, { schema }), /unknown tag/);
});

test("maxKeyCollisions is validated like the other limits", () => {
  assert.throws(() => parse("a", { limits: { maxKeyCollisions: -1 } }), TypeError);
});
