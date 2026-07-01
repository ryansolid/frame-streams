# Frame Streams

Standalone prototype workspace for exploring frame streams before deciding
whether any runtime belongs in `dom-expressions`.

The first spike is intentionally independent of Solid, SolidStart,
`dom-expressions`, Seroval, and JSX compiler internals. It should prove the
plain DOM frame mechanism with in-memory records first:

- keyed frame store writes
- partial/streamed updates
- segment reveal readiness
- stale-version discard
- minimal server-owned DOM morphing
- protected projection range preservation

See:

- [`RFC-frame-streams.md`](./RFC-frame-streams.md)
- [`IMPLEMENTATION_PLAN.md`](./IMPLEMENTATION_PLAN.md)
