import { beforeEach, describe, expect, it } from "vitest";
import { createFrame, createFrameHost } from "./frame.js";
import { renderToFrameStream, type FrameBuilder } from "./producer.js";

let boundary: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "";
  boundary = document.createElement("div");
  document.body.appendChild(boundary);
});

interface Comment {
  text: string;
  replies?: Comment[];
}

// A demo server producer: render a comment tree. Each comment invokes the
// client `comment` callback with its serialized text and, when it has replies,
// a nested server frame region holding the child comments.
function renderComments(f: FrameBuilder, comments: Comment[]): void {
  const markers = comments
    .map((_, i) => `<!--proj:comment#${i}:start--><!--proj:comment#${i}:end-->`)
    .join("");
  comments.forEach((comment, i) => {
    const args: Record<string, unknown> = { text: f.data(comment.text) };
    if (comment.replies?.length) {
      args.children = f.frame(child => renderComments(child, comment.replies!));
    }
    f.slot(`comment#${i}`, args);
  });
  f.html(`<ul>${markers}</ul>`);
}

// The client side: one recursive callback rendering a comment and its children.
const commentSlot = {
  comment: (props: Record<string, unknown>) => {
    const li = document.createElement("li");
    li.append(props.text as string);
    if (props.children) li.append(props.children as Node);
    return li;
  }
};

describe("server producer -> host -> client", () => {
  it("produces a recursive comment stream consumed end-to-end", () => {
    const host = createFrameHost();
    createFrame(boundary, { id: "root", host, slots: commentSlot });

    const tree: Comment[] = [
      { text: "A", replies: [{ text: "A1", replies: [{ text: "A1a" }] }, { text: "A2" }] },
      { text: "B" }
    ];

    // Server side: generate the chunk stream (with serialization + nesting).
    const stream = renderToFrameStream(host.serialize, "root", f => renderComments(f, tree));

    // Transport: feed the stream to the host. (Producer emits children before
    // their parent, so this also exercises out-of-order buffering.)
    for (const chunk of stream) host.apply(chunk);

    expect(boundary.querySelectorAll("li").length).toBe(5);
    ["A", "A1", "A1a", "A2", "B"].forEach(t => expect(boundary.textContent).toContain(t));

    // Nesting: A contains A1 contains A1a; B is a sibling of A.
    const a = [...boundary.querySelectorAll("li")].find(li => li.textContent?.startsWith("A"))!;
    const a1 = [...a.querySelectorAll("li")].find(li => li.textContent?.startsWith("A1"))!;
    expect(a1.textContent).toContain("A1a");
  });

  it("dedupes a repeated value across the produced stream", () => {
    const host = createFrameHost();
    createFrame(boundary, { id: "root", host, slots: commentSlot });

    // Two comments share the same value.
    const shared = "same";

    let refA: unknown;
    let refB: unknown;
    const stream = renderToFrameStream(host.serialize, "root", f => {
      refA = f.data(shared);
      refB = f.data(shared);
      f.slot("comment#0", { text: refA });
      f.slot("comment#1", { text: refB });
      f.html(
        "<ul><!--proj:comment#0:start--><!--proj:comment#0:end--><!--proj:comment#1:start--><!--proj:comment#1:end--></ul>"
      );
    });
    for (const chunk of stream) host.apply(chunk);

    // One serialized value, referenced twice; both comments render it.
    expect(refA).toEqual(refB);
    expect([...boundary.querySelectorAll("li")].map(li => li.textContent)).toEqual(["same", "same"]);
  });
});
