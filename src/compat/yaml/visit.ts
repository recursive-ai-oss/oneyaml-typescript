// biome-ignore-all lint/suspicious/noExplicitAny: the types are those `yaml` declares, and a node holds whatever its caller puts there.
// `visit` and `visitAsync`: every node of a tree, in document order.
import type { Document } from "./document.ts";
import {
  isAlias,
  isCollection,
  isDocument,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
} from "./nodes.ts";

const BREAK = Symbol("break visit");
const SKIP = Symbol("skip children");
const REMOVE = Symbol("remove node");

// biome-ignore lint/suspicious/noConfusingVoidType: a visitor may return nothing.
type Control = void | symbol | number | object | null | undefined;
export type visitorFn<T> = (
  key: number | "key" | "value" | null,
  node: T,
  path: readonly (Document<any, boolean> | any)[],
) => Control;
export type visitor =
  | visitorFn<any>
  | {
      Alias?: visitorFn<any>;
      Collection?: visitorFn<any>;
      Map?: visitorFn<any>;
      Node?: visitorFn<any>;
      Pair?: visitorFn<any>;
      Scalar?: visitorFn<any>;
      Seq?: visitorFn<any>;
      Value?: visitorFn<any>;
    };
export type asyncVisitorFn<T> = (
  key: number | "key" | "value" | null,
  node: T,
  path: readonly (Document<any, boolean> | any)[],
) => Control | Promise<Control>;
export type asyncVisitor =
  | asyncVisitorFn<any>
  | {
      Alias?: asyncVisitorFn<any>;
      Collection?: asyncVisitorFn<any>;
      Map?: asyncVisitorFn<any>;
      Node?: asyncVisitorFn<any>;
      Pair?: asyncVisitorFn<any>;
      Scalar?: asyncVisitorFn<any>;
      Seq?: asyncVisitorFn<any>;
      Value?: asyncVisitorFn<any>;
    };

function expand(given: any): any {
  if (typeof given === "object" && (given.Collection || given.Node || given.Value)) {
    return Object.assign(
      { Alias: given.Node, Map: given.Node, Scalar: given.Node, Seq: given.Node },
      given.Value && { Map: given.Value, Scalar: given.Value, Seq: given.Value },
      given.Collection && { Map: given.Collection, Seq: given.Collection },
      given,
    );
  }
  return given;
}

function call(key: any, node: any, visitor: any, path: readonly unknown[]): any {
  if (typeof visitor === "function") return visitor(key, node, path);
  if (isMap(node)) return visitor.Map?.(key, node, path);
  if (isSeq(node)) return visitor.Seq?.(key, node, path);
  if (isPair(node)) return visitor.Pair?.(key, node, path);
  if (isScalar(node)) return visitor.Scalar?.(key, node, path);
  if (isAlias(node)) return visitor.Alias?.(key, node, path);
  return undefined;
}

function replace(key: any, path: readonly any[], node: unknown): void {
  const parent = path[path.length - 1];
  if (isCollection(parent)) parent.items[key as number] = node;
  else if (isPair(parent)) {
    if (key === "key") parent.key = node;
    else parent.value = node;
  } else if (isDocument(parent)) parent.contents = node as never;
  else throw new Error(`Cannot replace node with ${isAlias(parent) ? "alias" : "scalar"} parent`);
}

/** A node whose children are being visited. */
interface Frame {
  node: any;
  path: readonly unknown[];
  /** The next child: an index, or 0 for a key and 1 for a value. */
  next: number;
  /** The child being visited. */
  at: number;
}

/**
 * The walk, yielding what each visitor call returned, so that the caller can
 * wait for it, and taking back what it stands for.
 */
function* walk(root: any, visitor: any): Generator<unknown, void, any> {
  const stack: Frame[] = [];
  const top = isDocument(root);
  let node: any = top ? root.contents : root;
  let key: any = null;
  let path: readonly unknown[] = Object.freeze(top ? [root] : []);
  for (;;) {
    const control: any = yield call(key, node, visitor, path);
    if (isNode(control) || isPair(control)) {
      replace(key, path, control);
      node = control;
      continue;
    }
    if (control === BREAK) return;
    if (typeof control !== "symbol" && (isCollection(node) || isPair(node))) {
      stack.push({ node, path: Object.freeze(path.concat(node)), next: 0, at: -1 });
      // A number moves the parent on to that index once the children are done.
      if (typeof control === "number") {
        const parent = stack[stack.length - 2];
        if (parent) parent.next = control;
      }
    } else {
      const parent = stack[stack.length - 1];
      if (typeof control === "number" && parent) parent.next = control;
      else if (control === REMOVE) {
        if (!parent) {
          if (top) root.contents = null;
        } else if (isPair(parent.node)) {
          if (parent.at === 0) parent.node.key = null;
          else parent.node.value = null;
        } else {
          parent.node.items.splice(parent.at, 1);
          parent.next = parent.at;
        }
      }
    }
    for (;;) {
      const frame = stack[stack.length - 1];
      if (!frame) return;
      const pair = isPair(frame.node);
      const limit = pair ? 2 : frame.node.items.length;
      if (frame.next >= limit) {
        stack.pop();
        continue;
      }
      frame.at = frame.next++;
      key = pair ? (frame.at === 0 ? "key" : "value") : frame.at;
      node = pair
        ? frame.at === 0
          ? frame.node.key
          : frame.node.value
        : frame.node.items[frame.at];
      path = frame.path;
      break;
    }
  }
}

export function visit(node: unknown, visitor: visitor): void {
  const steps = walk(node, expand(visitor));
  for (let step = steps.next(); !step.done; step = steps.next(step.value)) {}
}
visit.BREAK = BREAK;
visit.SKIP = SKIP;
visit.REMOVE = REMOVE;

export async function visitAsync(node: unknown, visitor: asyncVisitor): Promise<void> {
  const steps = walk(node, expand(visitor));
  for (let step = steps.next(); !step.done; step = steps.next(await step.value)) {}
}
visitAsync.BREAK = BREAK;
visitAsync.SKIP = SKIP;
visitAsync.REMOVE = REMOVE;
