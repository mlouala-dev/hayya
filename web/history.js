/** Bounded reusable storage. Appends overwrite the oldest slot without shifting. */
export class HistoryBuffer {
  constructor(capacity, { newestFirst = false, create = () => ({}), prune = null, onAllocate = null } = {}) {
    this.capacity = Math.max(0, Math.floor(capacity));
    this.newestFirst = newestFirst;
    this.create = create;
    this.prune = prune;
    this.onAllocate = onAllocate;
    this.slots = new Array(this.capacity);
    this.start = 0;
    this.size = 0;
    this.version = 0;
  }
  get length() { this.prune?.(this); return this.size; }
  set length(value) { this.truncate(value); }
  at(index) {
    this.prune?.(this);
    if (index < 0) index += this.size;
    if (index < 0 || index >= this.size) return undefined;
    const offset = this.newestFirst ? this.size - 1 - index : index;
    return this.slots[(this.start + offset) % this.capacity];
  }
  reserve() {
    if (!this.capacity) return null;
    let index;
    if (this.size < this.capacity) { index = (this.start + this.size) % this.capacity; this.size++; }
    else { index = this.start; this.start = (this.start + 1) % this.capacity; }
    if (!this.slots[index]) { this.slots[index] = this.create(); this.onAllocate?.(); }
    this.version++;
    return this.slots[index];
  }
  push(value) { const record = this.reserve(); if (record) Object.assign(record, value); return this.size; }
  clear() { if (this.size) this.version++; this.start = 0; this.size = 0; }
  removeOldest() { if (this.size) { this.start = (this.start + 1) % this.capacity; this.size--; this.version++; } }
  truncate(length) {
    const next = Math.max(0, Math.min(this.size, Math.floor(length)));
    if (next !== this.size) { this.start = this.capacity ? (this.start + this.size - next) % this.capacity : 0; this.size = next; this.version++; }
  }
  resize(capacity) {
    const next = Math.max(0, Math.floor(capacity));
    if (next === this.capacity) return;
    const count = Math.min(next, this.size), slots = new Array(next);
    for (let i = 0; i < count; i++) slots[i] = this.slots[(this.start + this.size - count + i) % this.capacity];
    this.slots = slots; this.capacity = next; this.start = 0; this.size = count; this.version++;
  }
  *[Symbol.iterator]() {
    this.prune?.(this);
    for (let i = 0; i < this.size; i++) {
      const offset = this.newestFirst ? this.size - 1 - i : i;
      yield this.slots[(this.start + offset) % this.capacity];
    }
  }
  some(fn) { let i = 0; for (const record of this) if (fn(record, i++, this)) return true; return false; }
  every(fn) { let i = 0; for (const record of this) if (!fn(record, i++, this)) return false; return true; }
  forEach(fn) { let i = 0; for (const record of this) fn(record, i++, this); }
  map(fn) { const result = []; let i = 0; for (const record of this) result.push(fn(record, i++, this)); return result; }
  filter(fn) { const result = []; let i = 0; for (const record of this) if (fn(record, i++, this)) result.push(record); return result; }
}
