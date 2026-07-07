/**
 * Standalone frame-mechanism spike (Phase 1).
 *
 * This is intentionally independent of dom-expressions, Solid, SolidStart,
 * Seroval, and any JSX compiler. It proves the *client-side* frame primitive
 * against a plain DOM boundary with in-memory keyed records:
 *
 *   - root HTML apply into a boundary
 *   - a keyed resident frame store (`frame.r[key] = value`)
 *   - version replacement with stale-version discard
 *   - partial writes merged across multiple `apply(...)` calls
 *   - async segment placeholder + reveal readiness / buffering
 *   - a narrow server-owned DOM morph path that preserves protected
 *     projection ranges and segment markers
 *
 * The store is authoritative. Chunks are *writes* into a record table, not
 * events to replay, so application is prerequisite-driven and order-independent
 * by construction.
 */

import { createSerializer, type SerializedRef, type Serializer } from "./serializer.js";

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const COMMENT_NODE = 8;

/** Comment placeholder for an async segment, e.g. `<!--frame-fragment:p1-->`. */
const SEGMENT_MARKER = (name: string) => `frame-fragment:${name}`;

const PROJECTION_START = /^proj:(.+):start$/;
const projectionEnd = (id: string) => `proj:${id}:end`;

/**
 * A record value stored under a frame key. HTML is the Phase 1 payload mode;
 * `data` / `template` / `block` are reserved so later payload modes stay open.
 * Control-flow gates (`reveal`) are stored as plain values.
 */
export type FrameRecord =
  | { kind: "html"; value: string }
  | { kind: "data"; payload: string }
  | { kind: "template"; html: string; fields: string[] }
  | { kind: "block"; template: string; values: unknown[] }
  | { kind: "slot"; args: Record<string, unknown> };

/** A reference to a nested server-content region, resolved to a frame handle. */
export interface FrameRef {
  $frame: string;
}

/**
 * The resident ("store") form: a batch of record writes for a given `version`,
 * merged into a frame's authoritative record table. This is what a lone `Frame`
 * consumes directly.
 */
export interface FrameWrite {
  version: number;
  r: Record<string, unknown>;
}

/**
 * The transport ("wire") form: a single granular, addressed chunk. A
 * {@link FrameHost} maps each chunk onto resident-store writes (see
 * {@link chunkToRecords}) and routes it to the frame named by `id`. The two
 * forms are deliberately distinct — chunks cross the envelope; writes land in
 * the store.
 */
export type FrameChunk =
  | { type: "start"; id: string; version: number }
  | { type: "html"; id: string; version: number; html: string }
  | { type: "fragment"; id: string; version: number; key: string; parent?: string; html: string }
  | { type: "reveal"; id: string; version: number; keys: string[]; waitForStyles?: boolean }
  | { type: "data"; id: string; version: number; key: string; payload: string }
  | { type: "assets"; id: string; version: number; key: string; modules?: unknown; styles?: string[] }
  | { type: "slot"; id: string; version: number; key: string; args: Record<string, unknown> }
  | { type: "template"; id: string; version: number; key: string; html: string; fields: string[] }
  | { type: "block"; id: string; version: number; key: string; template: string; values: unknown[] }
  | { type: "complete"; id: string; version: number }
  | { type: "error"; id: string; version: number; error: unknown };

/**
 * Map a wire chunk onto resident-store record writes. Keeps the two forms
 * aligned in one place: `html` is the root, `fragment` a keyed segment, `reveal`
 * sets segment gates, and so on. Control chunks (`complete`/`error`) are stored
 * as flag keys rather than fired as events, consistent with the store model.
 */
export function chunkToRecords(chunk: FrameChunk): Record<string, unknown> {
  switch (chunk.type) {
    case "start":
      return {};
    case "html":
      return { "": { kind: "html", value: chunk.html } };
    case "fragment":
      return { [`seg:${chunk.key}`]: { kind: "html", value: chunk.html } };
    case "reveal": {
      const records: Record<string, unknown> = {};
      for (const key of chunk.keys) records[`seg:${key}:reveal`] = true;
      return records;
    }
    case "data":
      return { [`data:${chunk.key}`]: { kind: "data", payload: chunk.payload } };
    case "assets":
      return { [`seg:${chunk.key}:assets`]: { modules: chunk.modules, styles: chunk.styles } };
    case "slot":
      // A named slot invocation: the client render function for `key` is called
      // with these (resolved) args. Data args are serializer refs; server-content
      // args are frame refs resolved to nested reconciled regions.
      return { [`slot:${chunk.key}`]: { kind: "slot", args: chunk.args } };
    case "template":
      // Static markup sent once, stored under `tpl:<key>`; block instances
      // reference it so repeated structures never re-send their markup.
      return { [`tpl:${chunk.key}`]: { kind: "template", html: chunk.html, fields: chunk.fields } };
    case "block":
      // A keyed instance carrying only its dynamic values, revealed like any
      // other segment (`seg:<key>`), materialized from its template.
      return {
        [`seg:${chunk.key}`]: { kind: "block", template: `tpl:${chunk.template}`, values: chunk.values }
      };
    case "complete":
      return { ":complete": true };
    case "error":
      return { ":error": chunk.error };
  }
}

export interface Frame {
  apply(write: FrameWrite): void;
  /** The active version, or `undefined` before the first `apply`. */
  readonly version: number | undefined;
  /** Read-only view of the resident record store for the active version. */
  readonly store: Readonly<Record<string, unknown>>;
  /** Whether the named segment has been revealed into the boundary. */
  isRevealed(segment: string): boolean;
  /**
   * Dispose the frame: run slot cleanups (cascading to nested frames), stop
   * accepting chunks, and unregister from its host. Idempotent.
   */
  dispose(): void;
}

/**
 * Client-owned content for a server-declared slot. Called once when the slot's
 * range first appears in the boundary; the returned nodes are mounted into the
 * range interior and then preserved across server template updates. Content may
 * itself host a nested frame, which is how server/client composition recurses.
 *
 * Not reactive: a slot is a plain content producer, not a proxy/getter. Passing
 * server data into slots (render-prop args) and dedupe are deliberately out of
 * scope until recursive composition is proven.
 */
export interface SlotContext {
  /**
   * Register cleanup to run when this slot's range is removed from the server
   * template, or when the owning frame is disposed. Use it to dispose nested
   * frames a slot created, so disposal cascades through the tree.
   */
  onCleanup(fn: () => void): void;
}

/**
 * A slot's client content. Two co-equal forms, one signature:
 *  - direct-insert: ignores `props`, returns client-owned content the server
 *    only marked a position for.
 *  - render function: uses `props` — data args (resolved values) and
 *    server-content args (nested reconciled regions) the server passed in.
 * Updates are modeled agnostically as re-calling with new props; a reactive
 * adapter (Solid) would instead update proxied props without re-running.
 */
export type Slot = (props: Record<string, unknown>, ctx: SlotContext) => Node | Node[];

export interface FrameOptions {
  /**
   * Called after each `apply` flush. Useful for tests/perf probes. `reason`
   * distinguishes an initial root materialization from a repeated morph.
   */
  onApply?: (info: { version: number; reason: "materialize" | "morph" | "reveal" }) => void;
  /**
   * Client content keyed by slot id. A server template declares a slot as an
   * empty projection range `<!--proj:<key>:start--><!--proj:<key>:end-->`; the
   * matching slot here fills it. Slots owned by nested frames are never touched.
   */
  slots?: Record<string, Slot>;
  /**
   * Register this frame with a {@link FrameHost} under `id`, so a single stream
   * of addressed chunks can route to it (and any nested frames) by id.
   */
  host?: FrameHost;
  /** Address to register under when `host` is provided. */
  id?: string;
  /**
   * Adopt existing server-rendered DOM in the boundary instead of materializing:
   * the first root apply morphs against what is already there (so SSR markup is
   * reused, not rebuilt) and later updates reconcile in place.
   */
  adopt?: boolean;
  /**
   * Internal: resolve a slot callback by prop from the owning frame's slots
   * (and its ancestors). Threaded into server-content regions so a client slot
   * revealed inside streamed region content is filled by the same callbacks the
   * client threaded down — no global registry.
   */
  resolveSlot?: (prop: string) => Slot | undefined;
}

/**
 * Routes a flat stream of addressed chunks to the right frame in a (possibly
 * nested) frame tree. A chunk addressed to a frame that has not registered yet
 * is buffered and delivered when that frame registers — so server stream order
 * and client mount order are independent, exactly like the resident-store
 * readiness model one level up.
 */
export interface FrameHost {
  register(id: string, frame: Frame): void;
  /** Remove a frame and drop any chunks still buffered for its id. */
  unregister(id: string): void;
  apply(chunk: FrameChunk): void;
  get(id: string): Frame | undefined;
  /** Response-scoped data table (mock Seroval): record a value, resolve a ref. */
  serialize(value: unknown): SerializedRef;
  resolve(ref: SerializedRef): unknown;
}

export function createFrameHost(serializer: Serializer = createSerializer()): FrameHost {
  const frames = new Map<string, Frame>();
  const pending = new Map<string, FrameChunk[]>();
  const data = serializer;
  const deliver = (frame: Frame, chunk: FrameChunk) =>
    frame.apply({ version: chunk.version, r: chunkToRecords(chunk) });
  return {
    register(id, frame) {
      frames.set(id, frame);
      const buffered = pending.get(id);
      if (buffered) {
        pending.delete(id);
        for (const chunk of buffered) deliver(frame, chunk);
      }
    },
    unregister(id) {
      frames.delete(id);
      pending.delete(id);
    },
    apply(chunk) {
      const frame = frames.get(chunk.id);
      if (frame) {
        deliver(frame, chunk);
        return;
      }
      // Buffer until the frame registers, keeping only the newest version's
      // chunks so a stale chunk can never land after the frame appears.
      const buffered = pending.get(chunk.id) ?? [];
      const maxVersion = buffered.reduce((m, c) => Math.max(m, c.version), chunk.version);
      if (chunk.version < maxVersion) return;
      const kept = buffered.filter(c => c.version >= chunk.version);
      kept.push(chunk);
      pending.set(chunk.id, kept);
    },
    get(id) {
      return frames.get(id);
    },
    serialize(value) {
      return data.serialize(value);
    },
    resolve(ref) {
      return data.resolve(ref);
    }
  };
}

/** A cached server-content region: the marker range and its bound nested frame. */
interface SlotRegion {
  childId: string;
  start: Comment;
  end: Comment;
  frame: Frame | undefined;
}

class FrameImpl implements Frame {
  // A frame renders either into an element (element boundary: #start/#end null)
  // or between two comment markers within some parent (range boundary). The
  // parent of a range boundary is derived live from the start marker, so the
  // range can be moved (e.g. re-placed by a client re-call) without rebinding.
  #element: Element | null;
  #start: Comment | null;
  #end: Comment | null;
  #options: FrameOptions;
  #version: number | undefined;
  #store: Record<string, unknown> = Object.create(null);
  #appliedRootValue: string | undefined;
  #hasContent = false;
  #revealed = new Set<string>();
  #slots: Record<string, Slot> | undefined;
  #mountedSlots = new Set<string>();
  #slotCleanups = new Map<string, Array<() => void>>();
  #slotArgs = new Map<string, unknown>();
  #slotRegions = new Map<string, Map<string, SlotRegion>>();
  #disposed = false;

  constructor(
    element: Element | null,
    start: Comment | null,
    end: Comment | null,
    options: FrameOptions = {}
  ) {
    this.#element = element;
    this.#start = start;
    this.#end = end;
    this.#options = options;
    this.#slots = options.slots;
    // Adopt: the boundary already holds server-rendered content, so the first
    // root apply morphs against it rather than materializing from scratch.
    if (options.adopt) this.#hasContent = true;
    // Register last, after all fields are initialized: registration may flush
    // buffered chunks straight into `apply`.
    if (options.host && options.id !== undefined) {
      options.host.register(options.id, this);
    }
  }

  /** The node content lives in (element itself, or the range markers' parent). */
  #parent(): Node {
    return this.#element ?? this.#start!.parentNode!;
  }

  /** First content node (or `#end`/null when empty). */
  #firstContent(): ChildNode | null {
    return this.#start ? this.#start.nextSibling : this.#parent().firstChild;
  }

  get version(): number | undefined {
    return this.#version;
  }

  get store(): Readonly<Record<string, unknown>> {
    return this.#store;
  }

  isRevealed(segment: string): boolean {
    return this.#revealed.has(segment);
  }

  apply(write: FrameWrite): void {
    if (this.#disposed) return;
    const v = write.version;
    if (this.#version === undefined) {
      this.#version = v;
    } else if (v < this.#version) {
      // Stale write for an older invocation: no live store to land in.
      return;
    } else if (v > this.#version) {
      // Policy A: version only guards against stale (older) writes. A newer
      // version is an in-place update, not a reset — the store, applied-root,
      // and reveal state are kept so the reconciler morphs server content while
      // client-owned slots/regions and their state survive (e.g. across a
      // client-side navigation). Stale discard is handled by the `v < version`
      // branch above; a genuine teardown is `dispose()`.
      this.#version = v;
    }

    Object.assign(this.#store, write.r);
    this.#flush();
  }

  #flush(): void {
    const version = this.#version!;

    const root = this.#store[""] as FrameRecord | undefined;
    if (root && root.kind === "html" && root.value !== this.#appliedRootValue) {
      const reason = this.#hasContent ? "morph" : "materialize";
      this.#applyRoot(root.value);
      this.#appliedRootValue = root.value;
      this.#options.onApply?.({ version, reason });
    }

    // Re-evaluate every segment on each flush. Because readiness is checked
    // against the store + DOM (not arrival order), reveal/content/placeholder
    // may arrive in any order.
    for (const key of Object.keys(this.#store)) {
      const name = segmentName(key);
      if (name === null || this.#revealed.has(name)) continue;
      if (this.#segmentReady(name)) {
        this.#revealSegment(name);
        this.#options.onApply?.({ version, reason: "reveal" });
      }
    }

    this.#syncSlots();
  }

  /** Resolve a slot callback by prop: this frame's slots, then ancestors'. */
  #resolveSlot(prop: string): Slot | undefined {
    return this.#slots?.[prop] ?? this.#options.resolveSlot?.(prop);
  }

  #syncSlots(): void {
    if (!this.#slots && !this.#options.resolveSlot) return;

    // Range-driven discovery: find every server-owned slot occurrence in this
    // frame's content. An occurrence id is the marker key (e.g. "children" or
    // "comment#0"); the callback is looked up by its prop — the part before
    // "#" — so one callback services N occurrences from an iterated render prop.
    const found = new Map<string, Comment>();
    this.#collectSlots(found);

    for (const [occurrence, start] of found) {
      const callback = this.#resolveSlot(propOf(occurrence));
      if (!callback) continue; // no client impl for this prop up the tree
      const record = this.#store[`slot:${occurrence}`];
      if (!this.#mountedSlots.has(occurrence)) {
        // Direct-insert occurrences have no `slot:<id>` record and mount with
        // empty props; render-function occurrences mount with resolved props.
        start.after(...this.#invokeSlot(occurrence, callback, record));
        this.#mountedSlots.add(occurrence);
        this.#bindRegions(occurrence);
      } else if (record !== this.#slotArgs.get(occurrence)) {
        // Args changed (incl. late args): re-call this occurrence only, reusing
        // its cached server-content regions.
        this.#replaceRange(occurrence, start, this.#invokeSlot(occurrence, callback, record));
        this.#bindRegions(occurrence);
      }
    }

    // Unmount occurrences whose range has disappeared from the server content.
    for (const occurrence of [...this.#mountedSlots]) {
      if (!found.has(occurrence)) this.#unmountSlot(occurrence);
    }
  }

  /** Invoke a slot occurrence's callback with resolved props, returning nodes. */
  #invokeSlot(occurrence: string, callback: Slot, record: unknown): Node[] {
    const cleanups = this.#slotCleanups.get(occurrence) ?? [];
    const ctx: SlotContext = { onCleanup: fn => cleanups.push(fn) };
    const slotRecord = record as FrameRecord | undefined;
    const props =
      slotRecord && slotRecord.kind === "slot" ? this.#resolveArgs(occurrence, slotRecord.args) : {};
    const content = callback(props, ctx);
    this.#slotArgs.set(occurrence, record);
    if (cleanups.length) this.#slotCleanups.set(occurrence, cleanups);
    return Array.isArray(content) ? content : [content];
  }

  /** Replace the nodes between a slot range's start marker and its end marker. */
  #replaceRange(key: string, start: Comment, nodes: Node[]): void {
    const end = `proj:${key}:end`;
    const parent = start.parentNode!;
    let n = start.nextSibling;
    while (n && !(n.nodeType === COMMENT_NODE && (n as Comment).data === end)) {
      const next = n.nextSibling;
      parent.removeChild(n);
      n = next;
    }
    for (const node of nodes) parent.insertBefore(node, n);
  }

  #unmountSlot(key: string): void {
    this.#mountedSlots.delete(key);
    this.#runSlotCleanups(key);
    const regions = this.#slotRegions.get(key);
    if (regions) {
      for (const { frame } of regions.values()) frame?.dispose();
      this.#slotRegions.delete(key);
    }
    this.#slotArgs.delete(key);
  }

  #runSlotCleanups(key: string): void {
    const cleanups = this.#slotCleanups.get(key);
    if (!cleanups) return;
    this.#slotCleanups.delete(key);
    for (const fn of cleanups) fn();
  }

  /**
   * Resolve a slot's raw args into client-facing props:
   *  - data ref `{$ref}`      -> the response-scoped serialized value.
   *  - frame ref `{$frame}`   -> a nested reconciled region delivered as a
   *    marker range (no wrapper element), **cached per slot** so a re-call reuses
   *    the same range and its bound frame. The client places the returned
   *    fragment; the region's frame renders/reconciles between the markers.
   *  - anything else          -> passed through as a literal.
   */
  #resolveArgs(slotKey: string, args: Record<string, unknown>): Record<string, unknown> {
    const host = this.#options.host;
    let regions = this.#slotRegions.get(slotKey);
    if (!regions) {
      regions = new Map();
      this.#slotRegions.set(slotKey, regions);
    }
    const props: Record<string, unknown> = {};
    for (const key of Object.keys(args)) {
      const value = args[key];
      if (isDataRef(value)) {
        props[key] = host ? host.resolve(value) : undefined;
      } else if (isFrameRef(value)) {
        const fragment = document.createDocumentFragment();
        let entry = regions.get(value.$frame);
        if (!entry) {
          const start = document.createComment(`frame:${value.$frame}:start`);
          const end = document.createComment(`frame:${value.$frame}:end`);
          entry = { childId: value.$frame, start, end, frame: undefined };
          regions.set(value.$frame, entry);
          fragment.append(start, end);
        } else {
          // Re-call: move the existing range (markers + content) into a fragment
          // so the client re-places it; the bound frame's parent follows live.
          let n: ChildNode | null = entry.start;
          while (n) {
            const next: ChildNode | null = n.nextSibling;
            fragment.append(n);
            if (n === entry.end) break;
            n = next;
          }
        }
        props[key] = fragment;
      } else {
        props[key] = value;
      }
    }
    return props;
  }

  /** Bind nested frames for a slot's regions once their markers are in the DOM. */
  #bindRegions(slotKey: string): void {
    const regions = this.#slotRegions.get(slotKey);
    if (!regions) return;
    for (const entry of regions.values()) {
      if (!entry.frame && entry.start.parentNode) {
        // parentNode (not isConnected) so regions also bind during detached
        // server-side rendering. Host buffering flushes any queued childId chunks.
        // The region inherits this frame's slot resolution, so client slots
        // revealed in its streamed content are filled by the threaded callbacks.
        entry.frame = new FrameImpl(null, entry.start, entry.end, {
          id: entry.childId,
          host: this.#options.host,
          resolveSlot: prop => this.#resolveSlot(prop)
        });
      }
    }
  }

  /** Collect this frame's own top-level slot ranges (bounded to its content). */
  #collectSlots(found: Map<string, Comment>): void {
    let n = this.#firstContent();
    const end = this.#end;
    while (n && n !== end) {
      const id = projectionStartId(n);
      if (id !== null) {
        if (!found.has(id)) found.set(id, n as Comment);
        n = afterRange(n, id);
        continue;
      }
      if (n.nodeType === ELEMENT_NODE) collectSlots(n, found);
      n = n.nextSibling;
    }
  }

  /** Depth-first search for a comment, bounded to this frame's content. */
  #findInRange(data: string): Comment | null {
    let n = this.#firstContent();
    const end = this.#end;
    while (n && n !== end) {
      if (n.nodeType === COMMENT_NODE && (n as Comment).data === data) return n as Comment;
      if (n.nodeType === ELEMENT_NODE) {
        const found = findComment(n, data);
        if (found) return found;
      }
      n = n.nextSibling;
    }
    return null;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const key of [...this.#slotCleanups.keys()]) this.#runSlotCleanups(key);
    for (const regions of this.#slotRegions.values()) {
      for (const { frame } of regions.values()) frame?.dispose();
    }
    this.#slotRegions.clear();
    this.#mountedSlots.clear();
    const { host, id } = this.#options;
    if (host && id !== undefined) host.unregister(id);
  }

  #applyRoot(html: string): void {
    const fragment = parseFragment(html);
    const parent = this.#parent();
    if (!this.#hasContent) {
      this.#clearContent();
      parent.insertBefore(fragment, this.#end);
      this.#hasContent = true;
    } else {
      reconcileChildren(parent, fragment, this.#start, this.#end);
    }
  }

  /** Remove the frame's current content (bounded to its range). */
  #clearContent(): void {
    const parent = this.#parent();
    let n = this.#firstContent();
    while (n && n !== this.#end) {
      const next = n.nextSibling;
      parent.removeChild(n);
      n = next;
    }
  }

  #segmentReady(name: string): boolean {
    const content = this.#store[`seg:${name}`] as FrameRecord | undefined;
    if (!content) return false;
    if (content.kind === "block") {
      // A block also depends on its template being present — so a block that
      // arrives before its template is buffered until the template lands.
      const template = this.#store[content.template] as FrameRecord | undefined;
      if (!template || template.kind !== "template") return false;
    } else if (content.kind !== "html") {
      return false;
    }
    // Reveal gate must be present and truthy.
    if (!this.#store[`seg:${name}:reveal`]) return false;
    // Structural prerequisite: the placeholder must exist in this frame's range.
    if (!this.#findInRange(SEGMENT_MARKER(name))) return false;
    return true;
  }

  #revealSegment(name: string): void {
    const content = this.#store[`seg:${name}`] as FrameRecord;
    const placeholder = this.#findInRange(SEGMENT_MARKER(name));
    if (!placeholder) return;
    placeholder.replaceWith(this.#materialize(content));
    this.#revealed.add(name);
  }

  /** Materialize a content record into nodes: HTML directly, or a block by
   *  cloning its template and filling fields with the block's values. */
  #materialize(record: FrameRecord): DocumentFragment {
    if (record.kind === "html") return parseFragment(record.value);
    if (record.kind === "block") {
      const template = this.#store[record.template] as FrameRecord | undefined;
      // Readiness guarantees the template is present; guard defensively anyway.
      if (!template || template.kind !== "template") return parseFragment("");
      return materializeBlock(template, record.values);
    }
    return parseFragment("");
  }
}

/** Clone a template's markup and fill each `<!--field:<name>-->` marker with the
 *  matching value, positionally aligned to the template's `fields`. */
function materializeBlock(
  template: Extract<FrameRecord, { kind: "template" }>,
  values: unknown[]
): DocumentFragment {
  const fragment = parseFragment(template.html);
  for (let i = 0; i < template.fields.length; i++) {
    const marker = `field:${template.fields[i]}`;
    const value = values[i] == null ? "" : String(values[i]);
    let hole = findComment(fragment, marker);
    while (hole) {
      hole.replaceWith(document.createTextNode(value));
      hole = findComment(fragment, marker);
    }
  }
  return fragment;
}

export function createFrame(boundary: Element, options?: FrameOptions): Frame {
  return new FrameImpl(boundary, null, null, options);
}

/** Returns the segment name for a `seg:<name>` content key, else `null`. */
function segmentName(key: string): string | null {
  const m = /^seg:([^:]+)$/.exec(key);
  return m ? m[1] : null;
}

/** The prop name for a slot occurrence id: `comment#0` -> `comment`, `x` -> `x`. */
function propOf(occurrence: string): string {
  const hash = occurrence.indexOf("#");
  return hash === -1 ? occurrence : occurrence.slice(0, hash);
}

function isDataRef(value: unknown): value is SerializedRef {
  return typeof value === "object" && value !== null && typeof (value as SerializedRef).$ref === "string";
}

function isFrameRef(value: unknown): value is FrameRef {
  return typeof value === "object" && value !== null && typeof (value as FrameRef).$frame === "string";
}

/** Parse an HTML string into a document fragment, preserving comments. */
function parseFragment(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

/**
 * Collect this frame's own slot ranges (`proj:<key>:start`) into `out`, keyed by
 * slot id. Descends through server-owned elements but never into a range's
 * interior, so slots belonging to nested frames / client content are ignored.
 */
function collectSlots(root: Node, out: Map<string, Comment>): void {
  let n: ChildNode | null = root.firstChild;
  while (n) {
    const id = projectionStartId(n);
    if (id !== null) {
      if (!out.has(id)) out.set(id, n as Comment);
      n = afterRange(n, id);
      continue;
    }
    if (n.nodeType === ELEMENT_NODE) collectSlots(n, out);
    n = n.nextSibling;
  }
}

/** Depth-first search for a comment node with exact `data`. */
function findComment(root: Node, data: string): Comment | null {
  const children = root.childNodes;
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    if (node.nodeType === COMMENT_NODE && (node as Comment).data === data) {
      return node as Comment;
    }
    if (node.nodeType === ELEMENT_NODE) {
      const found = findComment(node, data);
      if (found) return found;
    }
  }
  return null;
}

// --- Morph -----------------------------------------------------------------
//
// A zero-allocation, two-cursor server-owned DOM patch path: text/attribute
// updates, child insertion/removal, and preservation of two protected marker
// kinds — async segment placeholders and projection ranges. It walks the live
// children and the freshly parsed source in lockstep instead of building
// intermediate token/result arrays, so the common "server churn around client
// anchors" case stays competitive with hand-written morphers.
//
// This is *not* the projection-aware reconciler; there are no mount/move/dispose
// callbacks yet. Projection ranges are opaque protected units: their interior is
// never diffed, and a range already in the right position is never touched —
// which is what preserves focus/selection/media inside it (see the RFC).

const PROJECTION_END = /^proj:(.+):end$/;

/** If `node` is a `proj:<id>:start` comment, return its id; else `null`. */
function projectionStartId(node: Node): string | null {
  if (node.nodeType !== COMMENT_NODE) return null;
  const m = PROJECTION_START.exec((node as Comment).data);
  return m ? m[1] : null;
}

/** Whether `node` is any projection marker (start or end). */
function isProjectionMarker(node: Node): boolean {
  if (node.nodeType !== COMMENT_NODE) return false;
  const data = (node as Comment).data;
  return PROJECTION_START.test(data) || PROJECTION_END.test(data);
}

function compatible(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (a.nodeType === ELEMENT_NODE) return a.nodeName === b.nodeName;
  return a.nodeType === TEXT_NODE || a.nodeType === COMMENT_NODE;
}

function morphAttributes(oldEl: Element, newEl: Element): void {
  const oldAttrs = oldEl.attributes;
  for (let i = oldAttrs.length - 1; i >= 0; i--) {
    const name = oldAttrs[i].name;
    if (!newEl.hasAttribute(name)) oldEl.removeAttribute(name);
  }
  const newAttrs = newEl.attributes;
  for (let i = 0; i < newAttrs.length; i++) {
    const attr = newAttrs[i];
    if (oldEl.getAttribute(attr.name) !== attr.value) oldEl.setAttribute(attr.name, attr.value);
  }
}

/** Morph `oldNode` in place to match `newNode` (assumed `compatible`). */
function morphNode(oldNode: Node, newNode: Node): void {
  if (oldNode.nodeType === ELEMENT_NODE) {
    morphAttributes(oldNode as Element, newNode as Element);
    reconcileChildren(oldNode, newNode);
  } else if ((oldNode as CharacterData).data !== (newNode as CharacterData).data) {
    (oldNode as CharacterData).data = (newNode as CharacterData).data;
  }
}

/** The sibling immediately after the `proj:<id>:end` marker for `start`. */
function afterRange(start: ChildNode, id: string): ChildNode | null {
  const end = projectionEnd(id);
  let n: ChildNode | null = start.nextSibling;
  while (n) {
    if (n.nodeType === COMMENT_NODE && (n as Comment).data === end) return n.nextSibling;
    n = n.nextSibling;
  }
  return null;
}

/** The sibling after the `proj:<id>:end` marker in the incoming source. */
function skipRange(start: ChildNode, id: string): ChildNode | null {
  return afterRange(start, id);
}

/** Find a `proj:<id>:start` comment among siblings in `[from, bound)`. */
function findRangeStart(from: ChildNode | null, id: string, bound: ChildNode | null): ChildNode | null {
  const target = `proj:${id}:start`;
  let n: ChildNode | null = from;
  while (n && n !== bound) {
    if (n.nodeType === COMMENT_NODE && (n as Comment).data === target) return n;
    n = n.nextSibling;
  }
  return null;
}

/** Move the range `[start .. proj:<id>:end]` to before `ref` within `parent`. */
function moveRangeBefore(parent: Node, start: ChildNode, id: string, ref: ChildNode | null): void {
  const end = projectionEnd(id);
  let n: ChildNode | null = start;
  while (n) {
    const next: ChildNode | null = n.nextSibling;
    const isEnd = n.nodeType === COMMENT_NODE && (n as Comment).data === end;
    parent.insertBefore(n, ref);
    if (isEnd) break;
    n = next;
  }
}

/**
 * Move an incoming projection range from the source into `parent` before `ref`,
 * returning the source cursor just past the range's end marker.
 */
function adoptRange(parent: Node, start: ChildNode, id: string, ref: ChildNode | null): ChildNode | null {
  const end = projectionEnd(id);
  let n: ChildNode | null = start;
  let after: ChildNode | null = null;
  while (n) {
    const next: ChildNode | null = n.nextSibling;
    const isEnd = n.nodeType === COMMENT_NODE && (n as Comment).data === end;
    parent.insertBefore(n, ref);
    if (isEnd) {
      after = next;
      break;
    }
    n = next;
  }
  return after;
}

/**
 * Reconcile the children of `parent` toward the children of `source`, reusing
 * existing DOM in place. `source` is a freshly parsed, disposable node whose
 * children are moved into `parent` only when they are genuinely new.
 *
 * When `boundStart`/`boundEnd` are given, only the nodes in `(boundStart,
 * boundEnd)` are reconciled and new nodes are inserted before `boundEnd` — this
 * is how a range-boundary frame reconciles between its markers without touching
 * the client content around them.
 */
function reconcileChildren(
  parent: Node,
  source: Node,
  boundStart: ChildNode | null = null,
  boundEnd: ChildNode | null = null
): void {
  let oldChild = boundStart ? boundStart.nextSibling : parent.firstChild;
  let newChild = source.firstChild;

  while (newChild) {
    const nextNew: ChildNode | null = newChild.nextSibling;
    const pid = projectionStartId(newChild);
    // Treat reaching the upper bound as "no more old nodes".
    const old = oldChild === boundEnd ? null : oldChild;

    if (pid !== null) {
      if (old && projectionStartId(old) === pid) {
        // Same projection already here: preserve its live interior untouched
        // (this is what keeps focus/selection/media alive) and skip both ranges.
        oldChild = afterRange(old, pid);
        newChild = skipRange(newChild, pid);
      } else {
        const existing = findRangeStart(old, pid, boundEnd);
        if (existing) {
          // Reorder: relocate the existing client-owned range into position.
          moveRangeBefore(parent, existing, pid, old ?? boundEnd);
          newChild = skipRange(newChild, pid);
        } else {
          // New projection: adopt the server-sent placeholder range as-is.
          newChild = adoptRange(parent, newChild, pid, old ?? boundEnd);
        }
      }
      continue;
    }

    if (!old) {
      parent.insertBefore(newChild, boundEnd);
      newChild = nextNew;
      continue;
    }
    if (isProjectionMarker(old)) {
      // Old projection anchor: flow new server content in front of it without
      // disturbing the client-owned range.
      parent.insertBefore(newChild, old);
      newChild = nextNew;
      continue;
    }
    if (compatible(old, newChild)) {
      morphNode(old, newChild);
      oldChild = old.nextSibling;
      newChild = nextNew;
      continue;
    }
    // Incompatible: place the new node and leave the old one for later matching
    // or removal.
    parent.insertBefore(newChild, old);
    newChild = nextNew;
  }

  while (oldChild && oldChild !== boundEnd) {
    const next: ChildNode | null = oldChild.nextSibling;
    parent.removeChild(oldChild);
    oldChild = next;
  }
}
