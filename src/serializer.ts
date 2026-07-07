/**
 * Mock serializer — a stand-in for Seroval + the SSR `_$HY.r` record table.
 *
 * The point of the spike (and the reason this is a *mock*): the frame store and
 * Seroval are the same key/value substrate. Seroval's SSR model is an
 * `id -> value` table written incrementally, with promises filled by later
 * chunks and shared references deduped. The frame store is the same `key -> record`
 * table, and `data` records live in it alongside `html` records. So the only
 * thing worth modeling now — before we know *what* real values get serialized —
 * is the shape: response-scoped, key/value, referential dedupe, resolve-by-ref.
 *
 * Two deliberate fakes:
 *  - No real encoding. `serialize` records the value and hands back a ref;
 *    `resolve` returns the same instance (same-process). Real Seroval would
 *    encode to a string and the client would decode. Keeping the value by
 *    reference is what lets the mock preserve identity across the "transport",
 *    which is exactly what real Seroval's ref system does within one response.
 *  - Shallow. A value is deduped as a whole unit by identity; deep object-graph
 *    walking and exotic types (promises, circular, Map/Set) are Seroval's job.
 *
 * Scope matters: this table is **response-scoped**, above individual frames, so
 * the same value handed to two different (possibly nested) frames dedupes to one
 * entry. That is why "don't double the data" is easy — serialize at client
 * boundaries only and let referential dedupe collapse repeats.
 */

export interface SerializedRef {
  readonly $ref: string;
}

export interface Serializer {
  /** Record a value (deduped by identity) and return a reference to it. */
  serialize(value: unknown): SerializedRef;
  /** Resolve a reference back to its value. */
  resolve(ref: SerializedRef): unknown;
  /** Whether `value` is a reference this serializer produces. */
  isRef(value: unknown): value is SerializedRef;
  /**
   * The unique `key -> value` entries recorded so far. In real transport these
   * become `data` wire chunks (encoded); the client rebuilds a table from them.
   * In the same-process mock, one serializer instance serves both ends.
   */
  entries(): ReadonlyArray<readonly [string, unknown]>;
}

export function createSerializer(prefix = "data"): Serializer {
  const keyByValue = new Map<unknown, string>();
  const valueByKey = new Map<string, unknown>();
  let next = 0;

  return {
    serialize(value) {
      let key = keyByValue.get(value);
      if (key === undefined) {
        key = `${prefix}:${next++}`;
        keyByValue.set(value, key);
        valueByKey.set(key, value);
      }
      return { $ref: key };
    },
    resolve(ref) {
      return valueByKey.get(ref.$ref);
    },
    isRef(value): value is SerializedRef {
      return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as { $ref?: unknown }).$ref === "string"
      );
    },
    entries() {
      return [...valueByKey.entries()];
    }
  };
}
