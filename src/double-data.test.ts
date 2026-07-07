import { describe, expect, it } from "vitest";
import { resolve, type Scenario } from "./double-data.js";

const single = (resolution: { emissions: Record<string, string[]> }) =>
  Object.values(resolution.emissions).every(e => e.length === 1);

describe("double-data policy proof", () => {
  it("chooses exactly one representation for each canonical case", () => {
    const scenario: Scenario = {
      segments: 1,
      projections: [
        { id: "sync", consumption: { kind: "sync" } },
        { id: "unread", consumption: { kind: "unread" } },
        { id: "fwd-read", consumption: { kind: "forwarded", segment: 0, read: true } },
        { id: "fwd-unread", consumption: { kind: "forwarded", segment: 0, read: false } },
        { id: "cond-read", consumption: { kind: "conditional", segment: 0, read: true } }
      ]
    };
    const r = resolve(scenario);

    expect(r.representation).toEqual({
      sync: "html", // read in shell -> HTML
      unread: "serialized", // never read -> serialized
      "fwd-read": "html", // deferred, read in segment -> HTML
      "fwd-unread": "serialized", // deferred, not read -> serialized
      "cond-read": "serialized" // uncertain at flush -> serialized, later HTML suppressed
    });
    // Never both representations for any projection.
    expect(single(r)).toBe(true);
  });

  it("suppresses server HTML for an occluded projection (no double)", () => {
    // A projection serialized at shell flush that is then read in a later
    // segment must NOT also stream HTML.
    const r = resolve({
      segments: 1,
      projections: [{ id: "p", consumption: { kind: "conditional", segment: 0, read: true } }]
    });
    expect(r.representation.p).toBe("serialized");
    expect(r.emissions.p).toEqual(["serialized"]); // exactly one emission
    expect(r.occluded).toEqual(["p"]);
  });

  it("only conditional-async reads hit the occlusion escape hatch", () => {
    // Forwarded projections (statically known to be consumed later) defer
    // cleanly and are never occluded, regardless of whether they end up read.
    const r = resolve({
      segments: 2,
      projections: [
        { id: "a", consumption: { kind: "sync" } },
        { id: "b", consumption: { kind: "unread" } },
        { id: "c", consumption: { kind: "forwarded", segment: 0, read: true } },
        { id: "d", consumption: { kind: "forwarded", segment: 1, read: false } },
        { id: "e", consumption: { kind: "conditional", segment: 0, read: true } },
        { id: "f", consumption: { kind: "conditional", segment: 1, read: false } }
      ]
    });
    // The escape hatch is confined to conditional projections — the bounded,
    // characterizable subset (open question 2), not "any read after flush".
    expect(r.occluded.sort()).toEqual(["e", "f"]);
    expect(single(r)).toBe(true);
  });

  it("holds the no-double invariant across a large mixed scenario", () => {
    const kinds: Scenario["projections"][number]["consumption"][] = [
      { kind: "sync" },
      { kind: "unread" },
      { kind: "forwarded", segment: 0, read: true },
      { kind: "forwarded", segment: 1, read: false },
      { kind: "conditional", segment: 0, read: true },
      { kind: "conditional", segment: 1, read: true },
      { kind: "conditional", segment: 0, read: false }
    ];
    const projections = Array.from({ length: 200 }, (_, i) => ({
      id: `p${i}`,
      consumption: kinds[i % kinds.length]
    }));

    // resolve() throws on any double emission, so completing is itself the proof.
    const r = resolve({ segments: 2, projections });
    expect(single(r)).toBe(true);
    // Every projection has a representation the client can honor.
    expect(Object.values(r.representation).every(rep => rep === "html" || rep === "serialized")).toBe(true);
  });

  it("falls back to serialization for a projection whose segment never flushes", () => {
    // Forwarded into segment 1, but only segment 0 flushes — the client can
    // still render it (serialize), and it is not double-emitted.
    const r = resolve({
      segments: 1,
      projections: [{ id: "p", consumption: { kind: "forwarded", segment: 1, read: true } }]
    });
    expect(r.representation.p).toBe("serialized");
    expect(r.emissions.p.length).toBeLessThanOrEqual(1);
  });
});
