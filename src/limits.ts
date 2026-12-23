import type { LimitPreset, Limits } from "./types.ts";

/** A budget of `max(factor * input bytes, floor)`. */
export interface Budget {
  readonly factor: number;
  readonly floor: number;
}

/** Every cap with a value, as reading and writing use them. */
export interface ResolvedLimits {
  readonly maxDepth: number;
  readonly maxInputBytes: number;
  readonly maxScalarBytes: number;
  readonly maxDocuments: number;
  readonly maxNumberDigits: number;
  readonly maxKeyCollisions: number;
  readonly aliasNodes: Budget;
  /** Bytes that aliases and repeated `%TAG` prefixes may add. */
  readonly aliasBytes: Budget;
  /**
   * The two alias budgets hold all documents of a stream together, not each by
   * itself. It belongs to the preset, so that whoever asks for `untrusted`
   * gets it.
   */
  readonly aliasStream: boolean;
}

const MiB = 1024 * 1024;
const unlimited: Budget = { factor: 0, floor: Infinity };

const presets: Record<LimitPreset, ResolvedLimits> = {
  default: {
    maxDepth: 1024,
    maxInputBytes: 256 * MiB,
    maxScalarBytes: 64 * MiB,
    maxDocuments: Infinity,
    maxNumberDigits: 4300,
    maxKeyCollisions: Infinity,
    aliasNodes: { factor: 10, floor: 1_000_000 },
    aliasBytes: { factor: 10, floor: 64 * MiB },
    aliasStream: false,
  },
  untrusted: {
    maxDepth: 128,
    maxInputBytes: 16 * MiB,
    maxScalarBytes: MiB,
    maxDocuments: 1000,
    maxNumberDigits: 4300,
    maxKeyCollisions: 128,
    aliasNodes: { factor: 2, floor: 100_000 },
    aliasBytes: { factor: 2, floor: 8 * MiB },
    aliasStream: true,
  },
  none: {
    maxDepth: Infinity,
    maxInputBytes: Infinity,
    maxScalarBytes: Infinity,
    maxDocuments: Infinity,
    maxNumberDigits: Infinity,
    maxKeyCollisions: Infinity,
    aliasNodes: unlimited,
    aliasBytes: unlimited,
    aliasStream: false,
  },
};

const numeric = [
  "maxDepth",
  "maxInputBytes",
  "maxScalarBytes",
  "maxDocuments",
  "maxNumberDigits",
  "maxKeyCollisions",
  "maxAliasNodes",
  "maxAliasBytes",
] as const;

function preset(name: unknown): ResolvedLimits {
  if (typeof name !== "string" || !Object.hasOwn(presets, name)) {
    throw new TypeError(`unknown limit preset: ${String(name)}`);
  }
  return presets[name as LimitPreset];
}

/**
 * Turns the `limits` option into numbers. A misspelt name or a bad value is
 * an error, because silently ignoring it would leave input uncapped.
 */
export function resolveLimits(limits: LimitPreset | Limits = "default"): ResolvedLimits {
  if (typeof limits !== "object" || limits === null) return preset(limits);

  for (const key of Object.keys(limits)) {
    if (key !== "preset" && !(numeric as readonly string[]).includes(key)) {
      throw new TypeError(`unknown limit: ${key}`);
    }
  }
  for (const key of numeric) {
    const value = limits[key];
    if (value === undefined || value === Infinity) continue;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`limit ${key} must be a non-negative integer or Infinity`);
    }
  }

  const base = preset(limits.preset ?? "default");
  const fixed = (nodes: number | undefined, fallback: Budget): Budget =>
    nodes === undefined ? fallback : { factor: 0, floor: nodes };
  return {
    maxDepth: limits.maxDepth ?? base.maxDepth,
    maxInputBytes: limits.maxInputBytes ?? base.maxInputBytes,
    maxScalarBytes: limits.maxScalarBytes ?? base.maxScalarBytes,
    maxDocuments: limits.maxDocuments ?? base.maxDocuments,
    maxNumberDigits: limits.maxNumberDigits ?? base.maxNumberDigits,
    maxKeyCollisions: limits.maxKeyCollisions ?? base.maxKeyCollisions,
    aliasNodes: fixed(limits.maxAliasNodes, base.aliasNodes),
    aliasBytes: fixed(limits.maxAliasBytes, base.aliasBytes),
    aliasStream: base.aliasStream,
  };
}

/** What the error says when `budget` of aliases and merge keys runs out. */
export function overBudget(
  what: string,
  budget: "maxAliasNodes" | "maxAliasBytes",
  limits: Pick<ResolvedLimits, "aliasStream">,
): string {
  const scope = limits.aliasStream ? " for all documents of the stream together" : "";
  return `${what} than ${budget} allows${scope}; a higher value raises it`;
}
