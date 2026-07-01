---
name: solid-server-components
overview: Refine the work around a native dom-expressions frame stream producer/consumer. Solid Server Components remain the motivating integration, but the first implementation target is producing and consuming transport-agnostic frame streams directly in dom-expressions.
todos:
  - id: client-frame-spike
    content: Start an isolated experimental standalone frame mechanism spike with in-memory records and streamed/partial updates before deciding dom-expressions ownership.
    status: pending
  - id: shared-serialization
    content: Extract shared Seroval/chunk-stream primitives in dom-expressions so SolidStart and future frame streams can use one serialization substrate.
    status: pending
  - id: rfc-boundaries
    content: Finalize the lifted dom-expressions frame-streams RFC (RFC-frame-streams.md), resolving its open questions before broad implementation.
    status: pending
  - id: frame-stream-format
    content: Define and prototype the transport-agnostic server frame stream format before implementing client-side projection slotting.
    status: pending
  - id: double-data
    content: Do an early design-only proof for server-frame projection double-data avoidance and the flush/client-async occlusion fallback.
    status: pending
  - id: manual-dom-spike
    content: Prototype dom-expressions frame producer and consumer APIs without requiring SolidStart or compiler integration.
    status: pending
  - id: compiler-client-refs
    content: Add compiler support for known server function frame references after the dynamic-based runtime payload is validated.
    status: pending
  - id: frame-reconciler
    content: Design a projection-aware dom-expressions frame reconciler after the server frame stream format is proven.
    status: pending
  - id: streaming-tests
    content: Cover streamed frame chunks for initial SSR and client updates, including stale response handling and hydration handoff.
    status: pending
  - id: universal-protocol
    content: Extract boundary operations into a renderer-neutral contract and validate with a minimal universal renderer.
    status: pending
isProject: false
---

# dom-expressions Frame Streams Plan

## Current Grounding

- `[packages/dom-expressions/src/server.js](packages/dom-expressions/src/server.js)` already has the core transport primitives: `renderToStream`, `sharedConfig.context.serialize`, streamed `registerFragment`, boundary asset tracking via `registerModule`, and HTML marker replacement.
- `[packages/dom-expressions/src/client.js](packages/dom-expressions/src/client.js)` already knows how to hydrate keyed DOM, replay events, read `_$HY.r`, and lazy-load boundary assets.
- `[packages/babel-plugin-jsx-dom-expressions/src/shared/component.ts](packages/babel-plugin-jsx-dom-expressions/src/shared/component.ts)` currently compiles components as direct function calls on SSR and `createComponent` on DOM/universal. There is no boundary-aware client/server split yet.
- `[packages/babel-plugin-jsx-dom-expressions/src/shared/transform.ts](packages/babel-plugin-jsx-dom-expressions/src/shared/transform.ts)` routes native elements by `generate: "dom" | "ssr" | "universal" | "dynamic"`, which is useful precedent for DOM-first plus non-DOM adaptability.
- `[packages/dom-expressions/src/universal.js](packages/dom-expressions/src/universal.js)` has no hydration or streamed patch protocol today, so non-DOM support should start as an abstract protocol design, not a full v1 runtime promise.

Earlier SolidStart-level experiments suggest this cannot be implemented cleanly as only a framework feature. SolidStart can own the protocol and server-function integration, but `dom-expressions` needs awareness on both sides:

- Server: render server-owned frame content through the existing JSX SSR renderer, using existing `noHydrate` semantics for frame-owned regions when mixed with normal hydratable SSR, while emitting projection markers and frame chunks instead of document-level inline script tags.
- Client: reconcile server frame updates with knowledge of Solid-owned projection ranges, hydration markers, insertion semantics, delegated events, and cleanup.

## Proposed Direction

Focus the first implementation on a native `dom-expressions` primitive:

```ts
const stream = renderToFrameStream(() => <Page />);
consumeFrameStream(boundary, stream);
```

The full design — frame stream format, producer/consumer APIs, data vs.
control-flow serialization, projection model, double-data scope, reconciliation
contract, envelope adapters, layered ownership, and design-space alternatives —
lives in [`RFC-frame-streams.md`](RFC-frame-streams.md).
This plan covers execution: grounding, phases, prototype constraints, and
validation. Resolve the RFC's open questions before broad implementation.

The open questions are no longer primarily about Solid authoring. They are about
whether `dom-expressions` can produce and consume a native frame stream
(producer, consumer, envelope adapters). Solid Server Components are the
motivating consumer; once the substrate exists, the intended Solid shape is:

```tsx
async function getServerComp(...args) {
  "use server";
  const data = await getData();

  return props => <div>{data}{props.children}</div>;
}

const ServerComp = dynamic(() => getServerComp(...args));
```

In this model, `...args` are server inputs that drive fetching, caching,
invalidation, preload, and re-execution. `props` are local templating inputs.
JSX children and render props become projections/slots and should not by
themselves re-run the server function.

## Sequencing Risk

The two things that most threaten the project are validated latest in the phase
list below. Pull a thin proof of each forward before committing the full
substrate:

- **Double-data / projection-usage occlusion** (RFC open question 2). This
  invariant is the main value over plain islands/hypermedia. A design-only proof
  that the "uncertain before flush" escape hatch is rare must happen before the
  serialization substrate work, not after the client/server mechanics are already
  built.
- **`FrameSink` seam extraction** (RFC open question 3). Confirm a clean sink can
  be extracted from `renderToStream` before committing to the "sink refactor, not
  parallel renderer" framing. If document entanglement forces a near-parallel
  renderer, that changes the cost calculus and should be known in the first slice.

## North-Star Acceptance Scenario

Use the Hacker News recursive comments demo as the long-term success criterion.
This is the concrete version of the problem the frame work is meant to solve:

```txt
Astro-like initial payload
+ RSC-like server/client composition
+ SPA-like persistent client state
+ streaming server updates
```

Scenario:

- Listing pages render the normal top/new/best sections.
- Story pages render recursive comments.
- A global client-only `collapsed` toggle lives in the header, defaults to
  `false`, and affects all comments on the current story and future client-side
  navigated stories.
- Per-comment toggles can override the global setting.
- The global and per-comment collapse state must not be sent to the server on
  story requests.
- Client-side routing must fetch/apply new story content without losing that
  local state.
- On a full page load of a story, comment content must appear no more than once
  across server-rendered HTML and script/serialized payloads.

This deliberately filters existing approaches:

- Next/RSC, SolidStart, and Qwik-like approaches can preserve client state but
  tend to pay double data/content for recursive server-rendered trees.
- Astro/islands can avoid double data on the initial page, but future
  client-side navigation with persistent client-only state breaks the model.
- Hypermedia/Datastar-style approaches can morph server HTML efficiently, but
  usually make this state server-visible or require bespoke client scripting,
  which violates the premise.

If the eventual design cannot pass this scenario cleanly, the frame mechanism may
still be useful, but it has not solved the motivating problem.

## Implementation Phases

1. Start with a standalone frame mechanism spike outside this repository.
   Create a separate prototype repo/package with its own `package.json`, test setup, dependencies, and copy of the RFC. Do not place the first spike inside this repo, even under `experiments/`. Use plain DOM boundaries and in-memory frame records first. Do not depend on `dom-expressions`, Solid, SolidStart, Seroval, the JSX compiler, or any package internals in the first slice.

   This is not an insertable-value proof and not yet a `dom-expressions` feature. The first question is whether the core frame mechanism works at all: keyed record writes, root application, partial/streamed segment updates, reveal readiness, and stale-version discard. Treat `dom-expressions` integration as a later adapter/hook decision informed by the spike.

   First slice scope:

   - root HTML apply into a boundary
   - keyed frame record store (`frame.r[id] = value`) rather than an imperative event-log model
   - frame version/stale update discard
   - partial updates applied as separate `apply(...)` calls, simulating streamed chunks
   - one async segment placeholder + segment reveal case where content and reveal can arrive separately
   - readiness buffering when reveal arrives before segment content or required placeholder
   - an early minimal morph/patch path for server-owned DOM, after the replace baseline works
   - projection marker preservation as part of the morph design, without full projection lifecycle yet
   - lightweight performance checks to decide whether the approach is viable before deeper integration
   - payload shape open to future `html`, `block`, and `ops` records

## First Spike Directed Plan

This section is the implementation checklist for phase 1. It intentionally stays
smaller than the full RFC. Use [`RFC-frame-streams.md`](RFC-frame-streams.md) as
the design reference, especially:

- [First Spike](RFC-frame-streams.md#first-spike)
- [Frame Stream Format](RFC-frame-streams.md#frame-stream-format)
- [Frame Reconciliation](RFC-frame-streams.md#frame-reconciliation)

### Goal

Prove the standalone client-side frame mechanism:

```txt
plain DOM boundary + in-memory keyed records -> partial updates apply correctly
```

This spike answers one question: can a resident frame store apply root and
segment records over time, with readiness buffering and stale-version discard,
before any renderer integration exists?

### Location

Use a separate prototype package/repo. This is strict: do not put the first
implementation in `dom-expressions`, even under an experiment folder.

```txt
frame-streams/
  RFC-frame-streams.md
  package.json
  src/frame.ts
  src/frame.test.ts
  vitest.config.ts
```

The spike should use only plain DOM APIs plus its own test environment
(`vitest` + `jsdom`/`happy-dom`, or equivalent). If the mechanism cannot be
proven without importing `dom-expressions`, that is a finding and the spike
should fail rather than quietly leaning on runtime internals.

Move or copy the current `RFC-frame-streams.md` into the standalone spike repo as
part of setup. The copy currently in `dom-expressions` is temporary planning
material; once the spike repo exists, the design should live with the prototype.
This repo can keep at most a short pointer later if `dom-expressions` adopts
hooks based on the spike.

### Prototype API

Start with a tiny API shaped for tests:

```ts
const frame = createFrame(boundary);

frame.apply({
  id: "f0",
  version: 1,
  r: {
    "": { kind: "html", value: "<section>Hello</section>" }
  }
});
```

Records are intentionally in-memory objects. Do not introduce Seroval, byte
chunking, fetch streams, or SSR output yet.

### Required Behaviors

- Root apply:
  Applying `r[""] = { kind: "html" }` materializes the root HTML inside the
  boundary.

- Version replacement:
  A newer `version` replaces the active frame store. Late writes for older
  versions are ignored.

- Partial writes:
  Multiple `apply(...)` calls for the same `{ id, version }` merge into the
  resident frame store.

- Segment placeholder:
  Root HTML can contain a segment placeholder such as
  `<!--frame-fragment:p1-->`.

- Segment content:
  A later record like `r["seg:p1"] = { kind: "html", value: "<p>Loaded</p>" }`
  stores segment content without applying it until reveal readiness is satisfied.

- Reveal gate:
  A record like `r["seg:p1:reveal"] = true` reveals the segment when content and
  placeholder are both available.

- Readiness buffering:
  Reveal may arrive before content, or content before root placeholder. The
  segment applies only when all prerequisites exist.

- Minimal morph/patch:
  After replace semantics work, add a small server-owned DOM patch path for
  repeated root updates in the same boundary. Keep it intentionally narrow:
  text changes, attribute changes, simple child insertion/removal, and segment
  markers. This is not yet the projection-aware reconciler, but it should expose
  whether the frame-store approach can avoid full replacement in the common case.

- Projection marker preservation:
  Include placeholder projection markers in morph fixtures early, even before
  implementing mount/move/dispose callbacks. The patcher must treat projection
  marker ranges as protected regions: skip their interiors, preserve them when
  the surrounding server-owned DOM changes, and avoid designing a morph path that
  later makes projection ownership difficult.

  "Projection reconciliation" in this spike means matching and preserving the
  projection **range**, not reconciling the projection's internals. Client code
  owns whatever lives inside the range. The frame mechanism owns marker/range
  matching, moving, placeholder creation, and eventual boundary-level disposal.

- Perf viability:
  Add basic measurements or benchmark-style tests comparing:

  - full `innerHTML`/replace of a root frame
  - minimal morph/patch of the same frame
  - segment reveal into an existing placeholder

  The goal is directional signal, not final benchmark rigor.

### Test Fixtures

Create focused tests for:

- synchronous root HTML
- stale version discard
- content then reveal
- reveal then content
- segment before root placeholder
- replacing version while old segment is pending
- multiple segments revealed independently
- simple text/attribute morph
- simple child insert/remove morph
- marker preservation during morph
- protected projection marker/range preservation during morph, without lifecycle callbacks
- coarse perf fixture for replace vs morph vs segment reveal

Keep assertions DOM-level and direct: boundary HTML, marker presence/removal, and
store state where useful.

### Non-goals

Do not implement:

- any `dom-expressions` dependency
- any in-repo experiment under this repository
- `insert` integration
- branded insertable values
- SSR value protocol
- `renderToFrameStream`
- Seroval serialization
- network/stream envelope
- projection slots
- full projection lifecycle (mount/move/dispose callbacks)
- DOM morphing beyond what the test needs
- public exports

### Success Criteria

The spike is successful if:

- the record-store model feels natural in code,
- partial/reveal ordering does not require event-log replay semantics,
- stale versions are easy to discard,
- segment placement can be expressed with explicit markers,
- minimal morph/patch is straightforward enough to justify continuing,
- projection marker/range preservation fits naturally into the morph algorithm,
- early perf checks suggest patching/reveal can beat wholesale replacement in the
  cases this architecture cares about,
- and the mechanism still leaves room for later `html`, `block`, and `ops`
  payload records.

If the spike requires a large generic morphing engine, implicit global state,
event ordering assumptions, or shows no meaningful perf path beyond wholesale
replacement, revisit the frame-store design before touching `dom-expressions`
core.

2. Prove the projection double-data policy on paper.
   Before investing in shared serialization or producer work, model the projection representation choices in the RFC's [Projection usage tracking and the streaming-occlusion case](RFC-frame-streams.md#projection-usage-tracking-and-the-streaming-occlusion-case). Cover at least:

   - sync server read -> stream HTML/adopt, no serialized projection copy
   - known unread -> serialize/client render
   - async segment read after shell flush
   - client-async/flush-occluded usage -> serialize once, suppress later server projection markup

   The goal is not implementation; it is to decide whether the occlusion fallback is rare and predictable enough to preserve the value proposition.

3. Extract shared serialization primitives in `dom-expressions`.
   Audit `packages/dom-expressions/src/serializer.js` and SolidStart's `packages/start/src/fns/serialization.ts`. Centralize the Seroval web plugin list, disabled features, scoped serializer factories, and length-prefixed stream chunk reader/writer in `dom-expressions`, then expose them through the `solid-js/web` facade for Start. This is useful for Solid 2.0 regardless of frame streams.

4. Finalize the lifted frame-streams RFC.
   The design is captured in [`RFC-frame-streams.md`](RFC-frame-streams.md). Resolve its open questions — positional vs. keyed projection identity, the occlusion escape-hatch frequency, `FrameSink` extractability, network out-of-order buffering, early `template`/`block` payloads, and the `solid-js/web` facade surface — before broad implementation. Position Solid Server Components as the motivating integration, not the first implementation surface.

5. Define the server frame stream format first.
   Implement the chunk schema specified in the RFC ([Frame Stream Format](RFC-frame-streams.md#frame-stream-format)): chunk types, boundary/version ids, location/segment ids, HTML payload chunks, Seroval-style serialized records, asset records, completion/error chunks, and envelope boundaries. Keep projection records in the schema as planned extension points, but do not make client-side slotting the first implementation blocker. Start with an explicit object shape for readability, designed so it can later be encoded more compactly.

6. Decide ownership and integration points.
   After the standalone mechanism works, decide whether the client frame runtime belongs in `dom-expressions`, above it as a separate package/framework layer, or as an experiment that only requires tiny `dom-expressions` hooks. Candidate hooks include an insertable-value brand on the client and an SSR-value brand on the server, but do not add them until the mechanism proves its shape.

7. Build a DOM frame producer spike with explicit APIs.
   Prototype `renderToFrameStream(() => <Page />)` by extracting the existing `renderToStream` machinery behind a pluggable output sink. Reuse `serialize`, `registerFragment`, `resolveSSRNode`, root hole resolution, escaping, asset tracking, fragment replacement, reveal task scheduling, and completion handling. Favor HTML string chunks because that matches current SSR compiler output. Use Seroval for data records, but deliver them as frame chunks rather than inline hydration scripts. Avoid document-specific inline script flushing for frame responses. The server side should use the same opt-in value protocol: branded values encountered by SSR resolution can contribute normal SSR output, including `{ t, h, p }`, so internal streaming is preserved.

8. Prove envelope reuse.
   Consume the same `ServerFrameStream` directly during SSR, through a simple API/fetch response envelope, and in same-process tests. This validates the core renderer/transport split before client-side projection reconciliation.

9. Build a minimal DOM frame consumer.
   Consume shell/segment/complete/error chunks into a boundary, handle boundary/version ids, interpret location/segment metadata, and ignore stale chunks. Start with server-owned HTML replacement or simple patching, but keep the placement logic in a bundled frame consumer separate from the current document-level `$HY` / `$df*` inline helpers.

10. Add projection markers and client slotting.
   Once producer and consumer agree on the stream format, implement projection marker emission, local projection execution, and the projection-aware DOM reconciler based on the playground experiment.

11. Implement server-frame double-data deduplication mechanics.
   After the early design proof and projection markers exist, implement the representation lock-in mechanics. Keep this scoped to server-owned frames and projection args. Do not attempt to dedupe normal client component hydration data. Explore whether the frame store can dedupe repeated projection args by reference first, then investigate whether structured SSR holes or template+values payloads can avoid duplicating data that is both rendered into HTML and sent to client projections.

12. Integrate bundler manifest/module IDs.
   Reuse the existing server asset tracking shape where possible: `registerModule(moduleUrl, entryUrl)` and serialized `_assets` records are already close to what client references need.

13. Add advanced streaming semantics.
   Map async server frame chunks onto `registerFragment` so shell flush, nested reveal, fallback reveal, and CSS ordering remain aligned with current SSR streaming behavior. The same stream format should also be consumable by the client update path after hydration.

14. Build the frame reconciler as a dom-expressions primitive.
   Use micromorph as a reference or benchmark, not the architecture. The reconciler can be simpler and more correct than generic DOM morphing because projection markers are explicit, boundaries are scoped, and server-owned DOM is separate from client-owned projection ranges.

15. Add Solid integration.
   Map `use server` functions returning component factories to the native frame stream substrate and consume them through Solid 2.0 `dynamic`. Add query/preload integration, cache keys, invalidation, and compiler transforms only after the native frame stream is working.

16. Generalize the protocol after DOM v1.
   Extract the boundary operations from DOM comment/template specifics and prove them against `universal.js` with a small test renderer.

## First Prototype Constraint

Do not try to implement full React Flight compatibility. The first prototype is a shared `dom-expressions` serialization substrate plus a native frame stream producer/consumer, not a complete Server Components framework.

Do not start with Solid authoring semantics, compiler transforms, network serialization, `insert` integration, `dom-expressions` core integration, or client-side projection slotting. Those remain motivating constraints, but the first proof is whether an isolated standalone frame mechanism can apply in-memory frame records correctly, including streamed/partial updates.

The first prototype should prioritize the client frame primitive over server production and transport. It is acceptable for the first frame records to be hand-authored in tests. Once root apply, version discard, partial record writes, readiness buffering, and segment reveal work against in-memory records, decide ownership and integration points before moving on to renderer integration, SSR production, and serialization.

For the later Solid integration, do not model `use server` component factories as closure serialization. Captured server state is consumed while rendering the frame on the server. The wire format carries frame chunks, rendered HTML or renderer operations, projection markers, and explicit projection arguments. The client receives a proxy component, not the returned server closure.

## Design Reference

The design rationale, format, projection model, double-data scope, reconciliation
contract, streaming details, alternatives (Datastar, Mikado), and example chunk
shapes are specified in [`RFC-frame-streams.md`](RFC-frame-streams.md).
Sections relevant while executing the phases above:

- [Frame Stream Format](RFC-frame-streams.md#frame-stream-format) and [Example Chunk Shapes](RFC-frame-streams.md#example-chunk-shapes) — phases 1, 4, 5, 7, 11.
- Treat `consumeFrameStream` in the RFC as a provisional harness name. The first spike can use it, but the final client integration should stay open to an `insert`-adjacent branded frame value.
- [Streaming and SSR](RFC-frame-streams.md#streaming-and-ssr) (`FrameSink`) — phases 5, 6, 11.
- [Projection Model](RFC-frame-streams.md#projection-model) and [Frame Reconciliation](RFC-frame-streams.md#frame-reconciliation) — phases 8, 12.
- [Double data](RFC-frame-streams.md#double-data-server-frame-only) and usage tracking — phase 9 (pull a design-only proof forward per [Sequencing Risk](#sequencing-risk)).
- [Shared Serialization Substrate](RFC-frame-streams.md#shared-serialization-substrate) — phase 2.
- [Renderer Neutrality](RFC-frame-streams.md#renderer-neutrality) — phase 14.

## Validation Plan

- Add fixture-style tests for SSR output markers, serialized frame records, projection markers, and asset registration.
- Add transport tests proving the same frame stream can be consumed by initial SSR and an API/server-function response envelope.
- Add client runtime tests where `dynamic` applies a new server frame without remounting preserved projections.
- Add streaming tests for nested async server frame chunks, reveal ordering, stale chunk discard, and CSS/asset ordering.
- Add hydration tests proving a client component can receive server-rendered projection content through markers.
- Add reconciliation tests for moved projections, removed projections, newly inserted projections, text/attribute updates around projections, and SSR-hydrated projection ranges.
- Add at least one universal-renderer protocol test once the DOM spike stabilizes, even if it only validates abstract boundary operations.