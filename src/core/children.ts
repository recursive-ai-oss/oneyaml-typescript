// The children of a collection that an edit has looked into, as a list of
// pieces: runs of children that are still as they were parsed, and single ones
// that were touched or added. Children are read, replaced, added and removed at
// a cost that does not grow with their number, so that a large patch of a large
// collection takes time in proportion to the two, not to their product.
import type { Entries, Node } from "./tree.ts";

/**
 * A run has neither a child node nor a gap of its own; what has one is a single child.
 */
export interface Piece {
  /** The index its first child had when parsed, or -1 for an added one. */
  orig: number;
  count: number;
  /** The child, if something holds on to it. */
  kid: Node | undefined;
  /** The text before the child, if it is not as parsed. */
  gap: string | undefined;
}

export interface Block {
  readonly pieces: Piece[];
  /** How many children the pieces hold. */
  count: number;
  /** The parsed children the block holds all have an index below this. */
  limit: number;
}

/** A block with more pieces than this is split in two. */
const FULL = 128;

export class Children {
  readonly entries: Entries;
  readonly blocks: Block[] = [];
  length: number;
  /** The text after the last child, if it is not as parsed. */
  tail: string | undefined;
  /** How far into its piece the child of the last `find` is. */
  offset = 0;
  /** The block of every added child. */
  private added: Map<Node, Block> | undefined;
  // The last block found, and how many children come before it. Work tends to
  // go on where it was, so the search starts there.
  private at = 0;
  private before = 0;

  /** `filled` holds a piece for every child, made at once; else one run does. */
  constructor(entries: Entries, filled?: Piece[]) {
    this.entries = entries;
    const count = entries.length;
    this.length = count;
    if (count === 0) return;
    const pieces = filled ?? [{ orig: 0, count, kid: undefined, gap: undefined }];
    this.blocks.push({ pieces, count, limit: count });
  }

  /** Goes to block `b`. */
  private go(b: number): Block {
    while (this.at > b) this.before -= (this.blocks[--this.at] as Block).count;
    while (this.at < b) this.before += (this.blocks[this.at++] as Block).count;
    return this.blocks[b] as Block;
  }

  /** Goes to the block of child `i`. */
  private seek(i: number): Block {
    while (i < this.before) this.before -= (this.blocks[--this.at] as Block).count;
    let block = this.blocks[this.at] as Block;
    while (i >= this.before + block.count && this.at + 1 < this.blocks.length) {
      this.before += block.count;
      block = this.blocks[++this.at] as Block;
    }
    return block;
  }

  /** The piece that holds child `i`, which is there; `offset` says where in it. */
  find(i: number): Piece {
    const { pieces } = this.seek(i);
    let rest = i - this.before;
    let k = 0;
    let piece = pieces[0] as Piece;
    while (rest >= piece.count) {
      rest -= piece.count;
      piece = pieces[++k] as Piece;
    }
    this.offset = rest;
    return piece;
  }

  /** Child `i` as a piece of its own, which can be changed. */
  single(i: number): Piece {
    const found = this.find(i);
    if (found.count === 1) return found;
    const block = this.blocks[this.at] as Block;
    const { offset } = this;
    const { orig, count } = found;
    const piece = { orig: orig + offset, count: 1, kid: undefined, gap: undefined };
    const parts: Piece[] = [piece];
    if (offset > 0) parts.unshift({ orig, count: offset, kid: undefined, gap: undefined });
    if (offset + 1 < count) {
      const rest = { orig: orig + offset + 1, count: count - offset - 1 };
      parts.push({ ...rest, kid: undefined, gap: undefined });
    }
    block.pieces.splice(block.pieces.indexOf(found), 1, ...parts);
    this.offset = 0;
    this.split(this.at);
    // The split may have moved the piece to the new block.
    this.seek(i);
    return piece;
  }

  private split(b: number): void {
    const block = this.blocks[b] as Block;
    if (block.pieces.length <= FULL) return;
    const pieces = block.pieces.splice(block.pieces.length >> 1);
    let count = 0;
    let first = -1;
    for (const piece of pieces) {
      count += piece.count;
      if (first < 0) first = piece.orig;
    }
    const next = { pieces, count, limit: block.limit };
    block.count -= count;
    if (first >= 0) block.limit = first;
    this.blocks.splice(b + 1, 0, next);
    if (this.added !== undefined) {
      for (const { kid } of pieces) if (kid && this.added.has(kid)) this.added.set(kid, next);
    }
  }

  replace(piece: Piece, node: Node): void {
    const block = piece.kid === undefined ? undefined : this.added?.get(piece.kid);
    if (block !== undefined) {
      this.added?.delete(piece.kid as Node);
      this.added?.set(node, block);
    }
    piece.kid = node;
  }

  /** Takes out child `i`, which is there. */
  remove(i: number): void {
    const piece = this.single(i);
    const block = this.blocks[this.at] as Block;
    block.pieces.splice(block.pieces.indexOf(piece), 1);
    block.count--;
    this.length--;
    if (piece.kid !== undefined) this.added?.delete(piece.kid);
    if (block.pieces.length > 0) return;
    const gone = this.at;
    this.go(Math.max(0, gone - 1));
    this.blocks.splice(gone, 1);
  }

  /** Puts a new child before child `i`, or at the end. */
  insert(i: number, node: Node, gap: string): void {
    const piece = { orig: -1, count: 1, kid: node, gap };
    let block: Block;
    let k: number;
    if (i < this.length) {
      const next = this.single(i);
      block = this.blocks[this.at] as Block;
      k = block.pieces.indexOf(next);
    } else if (this.length > 0) {
      block = this.seek(i);
      k = block.pieces.length;
    } else {
      block = { pieces: [], count: 0, limit: this.entries.length };
      this.blocks.splice(0, this.blocks.length, block);
      this.at = this.before = k = 0;
    }
    block.pieces.splice(k, 0, piece);
    block.count++;
    this.length++;
    this.added ??= new Map();
    this.added.set(node, block);
    this.split(this.at);
  }

  /** Where the child parsed as number `orig` is now, or -1 if it is gone. */
  indexOfParsed(orig: number): number {
    let low = 0;
    let high = this.blocks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.blocks[middle] as Block).limit <= orig) low = middle + 1;
      else high = middle;
    }
    if (low === this.blocks.length) return -1;
    let i = 0;
    for (const piece of this.go(low).pieces) {
      const offset = orig - piece.orig;
      if (piece.orig >= 0 && offset >= 0 && offset < piece.count) return this.before + i + offset;
      i += piece.count;
    }
    return -1;
  }

  /** Where an added child is now, or -1 if it is gone. */
  indexOfAdded(node: Node): number {
    const block = this.added?.get(node);
    if (block === undefined) return -1;
    this.go(this.blocks.indexOf(block));
    let i = this.before;
    for (const piece of block.pieces) {
      if (piece.kid === node) return i;
      i += piece.count;
    }
    return -1;
  }
}
