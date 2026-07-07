/**
 * Double-data / streaming-occlusion policy proof (design-only, executable).
 *
 * The value of server frames over plain islands/hypermedia rests on an
 * invariant: a projection instance is emitted in exactly ONE representation —
 * either streamed as server HTML (and adopted by the client) OR serialized for
 * the client to render — never both. This model makes the policy from the RFC
 * concrete and falsifiable, and characterizes exactly when the "occlusion"
 * escape hatch fires (RFC open question 2).
 *
 * Representation is decided by projection-prop *usage* during a flush-ordered
 * server render:
 *
 *   sync / known server read        -> stream HTML, adopt        (read in shell)
 *   known unread                    -> serialize, client render
 *   forwarded into a pending segment -> defer; decide at that segment's flush
 *   conditional read after flush    -> serialize once at shell, suppress later
 *                                       server HTML (occlusion escape hatch)
 *
 * This is not runtime code; it is a proof artifact. Real usage tracking would
 * be getter-backed props observed by the reactive system during SSR.
 */

export type Representation = "html" | "serialized";

/**
 * How a projection is consumed during the render. `sync`/`unread` are decided
 * before the shell flushes; `forwarded`/`conditional` are consumed (or not) in
 * a later async segment. `forwarded` means the render can prove at shell flush
 * that the projection is handed into a pending segment (so its representation
 * can be deferred); `conditional` means the read is data-dependent and unknown
 * at shell flush (so it cannot be deferred).
 */
export type Consumption =
  | { kind: "sync" }
  | { kind: "unread" }
  | { kind: "forwarded"; segment: number; read: boolean }
  | { kind: "conditional"; segment: number; read: boolean };

export interface Projection {
  id: string;
  consumption: Consumption;
}

export interface Scenario {
  projections: Projection[];
  /** Number of async segments flushed, in order, after the shell. */
  segments: number;
}

export interface Resolution {
  /** The single chosen representation per projection. */
  representation: Record<string, Representation>;
  /** Projections that hit the occlusion escape hatch (serialize-once-suppress). */
  occluded: string[];
  /** Every emission per projection — the proof asserts each has length 1. */
  emissions: Record<string, Representation[]>;
}

/**
 * Resolve representations across a flush-ordered render. Throws if the policy
 * would ever emit two representations for one projection — so a passing run is
 * a proof that the no-double-emission invariant holds for the scenario.
 */
export function resolve(scenario: Scenario): Resolution {
  const emissions: Record<string, Representation[]> = {};
  const locked = new Set<string>();
  const occluded: string[] = [];
  for (const p of scenario.projections) emissions[p.id] = [];

  const emit = (id: string, rep: Representation) => {
    if (locked.has(id)) {
      throw new Error(`double emission for projection "${id}" (invariant violated)`);
    }
    emissions[id].push(rep);
    locked.add(id);
  };

  // --- Shell flush -----------------------------------------------------------
  for (const p of scenario.projections) {
    switch (p.consumption.kind) {
      case "sync":
        emit(p.id, "html"); // read during shell render -> HTML is the representation
        break;
      case "unread":
        emit(p.id, "serialized"); // provably not rendered -> client renders
        break;
      case "forwarded":
        break; // provably consumed later -> defer to that segment's flush
      case "conditional":
        // Read is uncertain at shell flush and cannot be deferred, so commit to
        // serialization now; any later server render of it must be suppressed.
        emit(p.id, "serialized");
        occluded.push(p.id);
        break;
    }
  }

  // --- Segment flushes, in order --------------------------------------------
  for (let seg = 0; seg < scenario.segments; seg++) {
    for (const p of scenario.projections) {
      const c = p.consumption;
      if (c.kind === "forwarded" && c.segment === seg) {
        // Deferred decision resolves here based on the actual read.
        emit(p.id, c.read ? "html" : "serialized");
      }
      // A conditional projection that turns out to be read in this segment is
      // NOT emitted as HTML — it was already serialized at shell flush, so the
      // server markup is suppressed (client renders). That suppression is what
      // keeps the invariant; removing it would trip the double-emission guard.
    }
  }

  const representation: Record<string, Representation> = {};
  for (const p of scenario.projections) {
    const emitted = emissions[p.id];
    // Any projection never emitted (e.g. forwarded into a segment that never
    // flushed) falls back to serialization — the client can always render it.
    representation[p.id] = emitted.length ? emitted[0] : "serialized";
  }

  return { representation, occluded, emissions };
}
