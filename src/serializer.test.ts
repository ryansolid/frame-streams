import { describe, expect, it } from "vitest";
import { createSerializer } from "./serializer.js";

describe("mock serializer", () => {
  it("dedupes a value by identity: same value -> same ref, one entry", () => {
    const s = createSerializer();
    const user = { name: "Ada" };

    const a = s.serialize(user);
    const b = s.serialize(user);

    expect(a).toEqual(b);
    expect(s.entries()).toHaveLength(1);
  });

  it("gives distinct references to distinct values", () => {
    const s = createSerializer();
    const a = s.serialize({ id: 1 });
    const b = s.serialize({ id: 2 });

    expect(a.$ref).not.toBe(b.$ref);
    expect(s.entries()).toHaveLength(2);
  });

  it("resolves a reference back to the same instance", () => {
    const s = createSerializer();
    const user = { name: "Ada" };
    const ref = s.serialize(user);

    expect(s.resolve(ref)).toBe(user);
  });

  it("preserves shared identity across a simulated transport", () => {
    // Server side records values; a client rebuilds its table from the emitted
    // entries. A value shared between two refs must resolve to one instance.
    const server = createSerializer();
    const shared = { count: 0 };
    const refA = server.serialize(shared);
    const refB = server.serialize(shared);
    expect(refA).toEqual(refB);

    const client = new Map(server.entries());
    expect(client.get(refA.$ref)).toBe(client.get(refB.$ref));
  });

  it("dedupes repeated projection args (the cross-frame case)", () => {
    // One response-scoped serializer shared by two frames' producers: the same
    // value passed into both slots is serialized once and referenced twice.
    const response = createSerializer();
    const data = { rows: [1, 2, 3] };

    const frameAArgs = [response.serialize(data)];
    const frameBArgs = [response.serialize(data)];

    expect(frameAArgs[0]).toEqual(frameBArgs[0]);
    expect(response.entries()).toHaveLength(1);
    expect(response.resolve(frameAArgs[0])).toBe(response.resolve(frameBArgs[0]));
  });

  it("recognizes its own references", () => {
    const s = createSerializer();
    const ref = s.serialize({});
    expect(s.isRef(ref)).toBe(true);
    expect(s.isRef({ $ref: "data:0" })).toBe(true);
    expect(s.isRef({ notARef: true })).toBe(false);
    expect(s.isRef("data:0")).toBe(false);
    expect(s.isRef(null)).toBe(false);
  });
});
