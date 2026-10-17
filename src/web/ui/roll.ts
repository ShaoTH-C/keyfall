export class LitHistory {
  readonly capacity: number;
  private rows: Uint8Array[] = [];
  private head = 0;
  private count = 0;
  private keys = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get size(): number {
    return this.count;
  }

  push(lit: Uint8Array): void {
    if (lit.length !== this.keys) this.reset(lit.length);
    const slot = this.rows[this.head];
    if (slot) slot.set(lit);
    else this.rows[this.head] = lit.slice();
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  row(age: number): Uint8Array | null {
    if (age < 0 || age >= this.count) return null;
    return this.rows[(this.head - 1 - age + this.capacity * 2) % this.capacity];
  }

  reset(keys = 0): void {
    this.rows = [];
    this.head = 0;
    this.count = 0;
    this.keys = keys;
  }
}
