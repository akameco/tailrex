import type { KeySpec } from "../input";

export type PendingInput =
  | { kind: "text"; text: string }
  | { kind: "paste"; text: string }
  | { kind: "key"; key: KeySpec };

export class InputQueue<Target> {
  #items: PendingInput[] = [];
  #draining = false;

  constructor(
    private readonly send: (
      input: PendingInput,
      target: Target,
    ) => Promise<unknown>,
    private readonly target: () => Target | null,
  ) {}

  push(input: PendingInput) {
    this.#items.push(input);
    void this.#drain();
  }

  async #drain() {
    if (this.#draining) return;
    this.#draining = true;
    try {
      while (this.#items.length) {
        const input = this.#takeNext();
        const target = this.target();
        if (target) await this.send(input, target).catch(() => {});
      }
    } finally {
      this.#draining = false;
    }
  }

  #takeNext(): PendingInput {
    const first = this.#items.shift()!;
    if (first.kind !== "text") return first;
    let text = first.text;
    for (
      let next = this.#items[0];
      next?.kind === "text";
      next = this.#items[0]
    ) {
      text += next.text;
      this.#items.shift();
    }
    return { kind: "text", text };
  }
}
