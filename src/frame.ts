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
  | { kind: "block"; template: string; values: unknown[] };

/** One incremental write into the resident store for a given `(version)`. */
export interface FrameChunk {
  /** Optional boundary id. A single `Frame` owns one boundary, so it is only
   *  used for diagnostics in the spike. */
  id?: string;
  version: number;
  r: Record<string, unknown>;
}

export interface Frame {
  apply(chunk: FrameChunk): void;
  /** The active version, or `undefined` before the first `apply`. */
  readonly version: number | undefined;
  /** Read-only view of the resident record store for the active version. */
  readonly store: Readonly<Record<string, unknown>>;
  /** Whether the named segment has been revealed into the boundary. */
  isRevealed(segment: string): boolean;
}

export interface FrameOptions {
  /**
   * Called after each `apply` flush. Useful for tests/perf probes. `reason`
   * distinguishes an initial root materialization from a repeated morph.
   */
  onApply?: (info: { version: number; reason: "materialize" | "morph" | "reveal" }) => void;
}

class FrameImpl implements Frame {
  #boundary: Element;
  #options: FrameOptions;
  #version: number | undefined;
  #store: Record<string, unknown> = Object.create(null);
  #appliedRootValue: string | undefined;
  #hasContent = false;
  #revealed = new Set<string>();

  constructor(boundary: Element, options: FrameOptions = {}) {
    this.#boundary = boundary;
    this.#options = options;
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

  apply(chunk: FrameChunk): void {
    const v = chunk.version;
    if (this.#version === undefined) {
      this.#version = v;
    } else if (v < this.#version) {
      // Stale write for an older invocation: no live store to land in.
      return;
    } else if (v > this.#version) {
      // A newer invocation allocates a fresh store and drops the old one.
      this.#version = v;
      this.#store = Object.create(null);
      this.#appliedRootValue = undefined;
      this.#revealed = new Set<string>();
    }

    Object.assign(this.#store, chunk.r);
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
  }

  #applyRoot(html: string): void {
    const fragment = parseFragment(html);
    if (!this.#hasContent) {
      this.#boundary.replaceChildren();
      this.#boundary.appendChild(fragment);
      this.#hasContent = true;
    } else {
      reconcileChildren(this.#boundary, fragment);
    }
  }

  #segmentReady(name: string): boolean {
    const content = this.#store[`seg:${name}`] as FrameRecord | undefined;
    if (!content || content.kind !== "html") return false;
    // Reveal gate must be present and truthy.
    if (!this.#store[`seg:${name}:reveal`]) return false;
    // Structural prerequisite: the placeholder must exist in the boundary.
    if (!findComment(this.#boundary, SEGMENT_MARKER(name))) return false;
    return true;
  }

  #revealSegment(name: string): void {
    const content = this.#store[`seg:${name}`] as Extract<FrameRecord, { kind: "html" }>;
    const placeholder = findComment(this.#boundary, SEGMENT_MARKER(name));
    if (!placeholder) return;
    placeholder.replaceWith(parseFragment(content.value));
    this.#revealed.add(name);
  }
}

export function createFrame(boundary: Element, options?: FrameOptions): Frame {
  return new FrameImpl(boundary, options);
}

/** Returns the segment name for a `seg:<name>` content key, else `null`. */
function segmentName(key: string): string | null {
  const m = /^seg:([^:]+)$/.exec(key);
  return m ? m[1] : null;
}

/** Parse an HTML string into a document fragment, preserving comments. */
function parseFragment(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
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

/** Find a `proj:<id>:start` comment among siblings starting at `from`. */
function findRangeStart(from: ChildNode | null, id: string): ChildNode | null {
  const target = `proj:${id}:start`;
  let n: ChildNode | null = from;
  while (n) {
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
 */
function reconcileChildren(parent: Node, source: Node): void {
  let oldChild = parent.firstChild;
  let newChild = source.firstChild;

  while (newChild) {
    const nextNew: ChildNode | null = newChild.nextSibling;
    const pid = projectionStartId(newChild);

    if (pid !== null) {
      if (oldChild && projectionStartId(oldChild) === pid) {
        // Same projection already here: preserve its live interior untouched
        // (this is what keeps focus/selection/media alive) and skip both ranges.
        oldChild = afterRange(oldChild, pid);
        newChild = skipRange(newChild, pid);
      } else {
        const existing = findRangeStart(oldChild, pid);
        if (existing) {
          // Reorder: relocate the existing client-owned range into position.
          moveRangeBefore(parent, existing, pid, oldChild);
          newChild = skipRange(newChild, pid);
        } else {
          // New projection: adopt the server-sent placeholder range as-is.
          newChild = adoptRange(parent, newChild, pid, oldChild);
        }
      }
      continue;
    }

    if (!oldChild) {
      parent.appendChild(newChild);
      newChild = nextNew;
      continue;
    }
    if (isProjectionMarker(oldChild)) {
      // Old projection anchor: flow new server content in front of it without
      // disturbing the client-owned range.
      parent.insertBefore(newChild, oldChild);
      newChild = nextNew;
      continue;
    }
    if (compatible(oldChild, newChild)) {
      morphNode(oldChild, newChild);
      oldChild = oldChild.nextSibling;
      newChild = nextNew;
      continue;
    }
    // Incompatible: place the new node and leave the old one for later matching
    // or removal.
    parent.insertBefore(newChild, oldChild);
    newChild = nextNew;
  }

  while (oldChild) {
    const next: ChildNode | null = oldChild.nextSibling;
    parent.removeChild(oldChild);
    oldChild = next;
  }
}
