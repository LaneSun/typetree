export class KeyInternTable {
  private readonly _strToId = new Map<string, number>();
  private readonly _idToStr: string[] = [];

  intern(s: string): number {
    const existing = this._strToId.get(s);
    if (existing !== undefined) return existing;
    const id = this._idToStr.length;
    this._idToStr.push(s);
    this._strToId.set(s, id);
    return id;
  }

  get(id: number): string {
    return this._idToStr[id] ?? '';
  }

  has(s: string): boolean {
    return this._strToId.has(s);
  }

  hasId(id: number): boolean {
    return Number.isInteger(id) && id >= 0 && id < this._idToStr.length;
  }

  lookup(s: string): number | undefined {
    return this._strToId.get(s);
  }

  get size(): number {
    return this._idToStr.length;
  }

  toArray(): readonly string[] {
    return this._idToStr.slice();
  }

  static fromArray(entries: readonly string[]): KeyInternTable {
    const table = new KeyInternTable();
    for (const entry of entries) {
      table.intern(entry);
    }
    return table;
  }
}
