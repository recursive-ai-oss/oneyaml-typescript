// Tree walks here are generators that yield the walk of a child and get its
// result back, so they read as recursion while the stack is an array and a
// deep document cannot overflow it.

export type Task<T> = Generator<Task<unknown>, T, unknown>;

export function run<T>(task: Task<T>): T {
  const stack: Task<unknown>[] = [task];
  let input: unknown;
  for (;;) {
    const step = (stack[stack.length - 1] as Task<unknown>).next(input);
    if (step.done) {
      stack.pop();
      if (stack.length === 0) return step.value as T;
      input = step.value;
    } else {
      stack.push(step.value);
      input = undefined;
    }
  }
}

export function unsupported(what: string): never {
  throw new Error(`${what} is not supported by oneyaml/compat/yaml`);
}
