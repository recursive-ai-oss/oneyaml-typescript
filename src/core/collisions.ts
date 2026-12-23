// What crafted keys would cost JavaScript's own hash tables, worked out without
// asking the engine, so that every runtime gives the same answer.
//
// V8, which runs Node, Deno and Chrome, hashes numbers without a seed and
// strings longer than `LONG_KEY` by their length alone. Keys chosen to share a
// bucket are then compared with each other one by one, and a table of them
// takes quadratic time to build. The hashes below are V8's.

/** V8 hashes a longer string by its length alone. */
export const LONG_KEY = 16383;

/** A mapping with fewer keys than this cannot cost enough to matter. */
const MIN_KEYS = 1024;

/** Comparing two long keys costs far more than comparing two numbers. */
const LONG_WEIGHT = 64;

const view = new DataView(new ArrayBuffer(8));

/** `ComputeUnseededHash` of V8, for the integers of 32 bits. */
function hash32(key: number): number {
  let hash = (~key + (key << 15)) | 0;
  hash ^= hash >>> 12;
  hash = (hash + (hash << 2)) | 0;
  hash ^= hash >>> 4;
  hash = Math.imul(hash, 2057);
  hash ^= hash >>> 16;
  return hash & 0x3fffffff;
}

/** `ComputeLongHash` of V8, on 64 bits held as two halves. */
function hash64(high: number, low: number): number {
  // hash = ~hash + (hash << 18)
  let sum = (~low >>> 0) + ((low << 18) >>> 0);
  let hi = (~high + ((high << 18) | (low >>> 14)) + (sum > 0xffffffff ? 1 : 0)) | 0;
  let lo = sum | 0;
  // hash ^= hash >> 31
  lo ^= (lo >>> 31) | (hi << 1);
  hi ^= hi >>> 31;
  // hash *= 21
  sum = (lo >>> 0) * 21;
  hi = (Math.imul(hi, 21) + Math.floor(sum / 0x100000000)) | 0;
  lo = sum | 0;
  // hash ^= hash >> 11
  lo ^= (lo >>> 11) | (hi << 21);
  hi ^= hi >>> 11;
  // hash += hash << 6
  sum = (lo >>> 0) + ((lo << 6) >>> 0);
  hi = (hi + ((hi << 6) | (lo >>> 26)) + (sum > 0xffffffff ? 1 : 0)) | 0;
  lo = sum | 0;
  // hash ^= hash >> 22
  lo ^= (lo >>> 22) | (hi << 10);
  return lo & 0x3fffffff;
}

/** The hash V8's `Map` gives a numeric key, or -1 for any other key. */
export function numberHash(key: unknown): number {
  if (typeof key === "number") {
    if ((key | 0) === key) return hash32(key | 0);
    // There is only one `NaN` key, so it collides with nothing.
    if (Number.isNaN(key)) return -1;
    view.setFloat64(0, key);
    return hash64(view.getInt32(0), view.getInt32(4));
  }
  if (typeof key !== "bigint") return -1;
  // Only the lowest 64 bits of the magnitude are hashed.
  const bits = BigInt.asUintN(64, key < 0n ? -key : key);
  if (bits === 0n) return 0;
  view.setBigUint64(0, bits);
  return hash64(view.getInt32(0), view.getInt32(4));
}

/**
 * The numeric keys of one mapping: how many earlier keys share a bucket with
 * each, in a `Map` as large as the mapping has grown.
 */
export class Chains {
  private readonly hashes: number[] = [];
  private counts: Int32Array | undefined;
  private collisions = 0;

  /**
   * Adds the hash of the mapping's latest key, `keys` being how many it has
   * now, and returns the collisions so far.
   */
  add(hash: number, keys: number): number {
    this.hashes.push(hash);
    if (keys < MIN_KEYS) return 0;
    let counts = this.counts;
    if (counts === undefined || keys > counts.length * 2) {
      // As V8 does: a power of two, with room for two keys in each bucket.
      let buckets = counts === undefined ? 2 : counts.length;
      while (keys > buckets * 2) buckets *= 2;
      counts = this.counts = new Int32Array(buckets);
      this.collisions = 0;
      for (const each of this.hashes) this.count(counts, each);
    } else {
      this.count(counts, hash);
    }
    return this.collisions;
  }

  private count(counts: Int32Array, hash: number): void {
    const bucket = hash & (counts.length - 1);
    const earlier = counts[bucket] as number;
    this.collisions += earlier;
    counts[bucket] = earlier + 1;
  }
}

/** What one load counts against `maxKeyCollisions`. */
export class KeyGuard {
  private readonly max: number;
  /** Long strings met so far, by length. */
  private lengths: Map<number, number> | undefined;
  private pairs = 0;

  constructor(max: number) {
    this.max = max;
  }

  /** A guard, or `undefined` if there is no limit to hold. */
  static of(max: number): KeyGuard | undefined {
    return max === Number.POSITIVE_INFINITY ? undefined : new KeyGuard(max);
  }

  /**
   * Whether a mapping of `keys` keys, the latest numeric one of which has just
   * been added to `chains`, is still within the limit.
   */
  numeric(chains: Chains, hash: number, keys: number): boolean {
    return chains.add(hash, keys) <= this.max * keys;
  }

  /**
   * Counts a string that is about to be hashed, and returns whether the load is
   * still within the limit. Long strings are counted over the whole load, as
   * the engine keeps one table of property names for all objects.
   */
  string(text: string): boolean {
    if (text.length <= LONG_KEY) return true;
    this.lengths ??= new Map();
    const earlier = this.lengths.get(text.length) ?? 0;
    this.lengths.set(text.length, earlier + 1);
    this.pairs += earlier;
    return this.pairs <= this.max * LONG_WEIGHT;
  }
}
