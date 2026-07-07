/**
 * Server producer spike — the server side of the frame stream.
 *
 * A stand-in for `renderToFrameStream(() => <Page />)` without a JSX compiler:
 * server code drives a small builder that emits the transport-agnostic wire
 * `FrameChunk` sequence the client already consumes. It exercises the produce
 * side end-to-end — HTML emission, slot invocation with args, response-scoped
 * data serialization, and nested server frames addressed by id — feeding the
 * exact same `FrameHost` -> client path.
 *
 * Transport-agnostic: the output is a plain chunk array. In-process tests feed
 * it straight to a host; a real envelope would encode/stream it.
 */

import type { FrameChunk, FrameRef } from "./frame.js";
import type { SerializedRef } from "./serializer.js";

export interface FrameBuilder {
  /** Emit the frame's server-owned root HTML (may contain slot/segment markers). */
  html(html: string): void;
  /** Invoke a client slot occurrence with (already-resolved) args. */
  slot(key: string, args: Record<string, unknown>): void;
  /** Emit an async segment's content, revealed later via {@link reveal}. */
  fragment(key: string, html: string): void;
  /** Reveal one or more segments once their content is present. */
  reveal(...keys: string[]): void;
  /** Serialize a value for a client slot arg (response-scoped, deduped). */
  data(value: unknown): SerializedRef;
  /** Render a nested server frame; returns the ref to place in a slot arg. */
  frame(render: (f: FrameBuilder) => void): FrameRef;
}

/**
 * Render a server tree into an addressed chunk stream. `serialize` is the
 * response-scoped serializer shared with the consumer, so data refs resolve and
 * repeated values dedupe across the whole stream.
 */
export function renderToFrameStream(
  serialize: (value: unknown) => SerializedRef,
  rootId: string,
  render: (f: FrameBuilder) => void
): FrameChunk[] {
  const chunks: FrameChunk[] = [];
  const version = 1;
  let childCounter = 0;

  const makeBuilder = (id: string): FrameBuilder => ({
    html(html) {
      chunks.push({ type: "html", id, version, html });
    },
    slot(key, args) {
      chunks.push({ type: "slot", id, version, key, args });
    },
    fragment(key, html) {
      chunks.push({ type: "fragment", id, version, key, html });
    },
    reveal(...keys) {
      chunks.push({ type: "reveal", id, version, keys });
    },
    data(value) {
      return serialize(value);
    },
    frame(renderChild) {
      const childId = `${id}.${childCounter++}`;
      renderChild(makeBuilder(childId));
      return { $frame: childId };
    }
  });

  render(makeBuilder(rootId));
  return chunks;
}
