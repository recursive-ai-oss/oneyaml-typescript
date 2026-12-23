/**
 * A value whose tag the schema does not know, such as `!color red`. Reading
 * keeps the tag instead of guessing at a type, and writing puts it back.
 */
export class Tagged {
  /** The resolved tag: `!color`, or a full `tag:` URI. */
  readonly tag: string;
  /** A scalar's text, always as a string, or the array, object or `Map`. */
  readonly value: unknown;

  constructor(tag: string, value: unknown) {
    this.tag = tag;
    this.value = value;
  }
}
