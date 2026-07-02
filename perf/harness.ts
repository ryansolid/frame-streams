import { createFrame } from "../src/frame.js";
import morphdom from "morphdom";
import { Idiomorph } from "idiomorph";
import micromorph from "micromorph";

// Compare our specialized frame reconciler against the popular general-purpose
// DOM morphers (morphdom = classic, idiomorph = HTMX 2, micromorph = tiny).
// Two axes the user asked about: perf and (implicitly) correctness for our
// use case — server updates that carry EMPTY projection markers while the
// client owns the DOM inside them.

const html = (value: string) => ({ kind: "html" as const, value });
const makeDiv = (inner: string): HTMLDivElement => {
  const d = document.createElement("div");
  d.innerHTML = inner;
  return d;
};
const findComment = (root: Node, data: string): Comment | null => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  let n: Node | null;
  while ((n = walker.nextNode())) if ((n as Comment).data === data) return n as Comment;
  return null;
};

const N = 2000;
const K = 20;
const TARGET = Math.floor(K / 2);

/** Build the inner HTML of a boundary: N server <p> rows, optionally with K
 *  empty projection ranges interspersed (client owns their interior). */
function buildRows(prefix: string, withProjections: boolean, changeAll: boolean, changeOne = -1): string {
  const parts: string[] = [];
  const gap = Math.floor(N / K);
  let p = 0;
  for (let i = 0; i < N; i++) {
    const text = changeAll || i === changeOne ? `${prefix}!${i}` : `row ${i}`;
    parts.push(`<p>${text}</p>`);
    if (withProjections && i % gap === gap - 1 && p < K) {
      parts.push(`<!--proj:${p}:start--><!--proj:${p}:end-->`);
      p++;
    }
  }
  while (withProjections && p < K) {
    parts.push(`<!--proj:${p}:start--><!--proj:${p}:end-->`);
    p++;
  }
  return parts.join("");
}

function mountClients(el: Element): Map<number, HTMLInputElement> {
  const map = new Map<number, HTMLInputElement>();
  for (let k = 0; k < K; k++) {
    const start = findComment(el, `proj:${k}:start`)!;
    const input = document.createElement("input");
    input.value = `typed-${k}`;
    start.after(input);
    map.set(k, input);
  }
  return map;
}

interface Scenario {
  name: string;
  detail: string;
  client: boolean;
  initial: string;
  update: string;
}

const scenarios: Scenario[] = [
  {
    name: "server-single",
    detail: `${N} server rows, 1 row changed (no client content)`,
    client: false,
    initial: buildRows("x", false, false),
    update: buildRows("x", false, false, N / 2)
  },
  {
    name: "server-all",
    detail: `${N} server rows, every row changed (no client content)`,
    client: false,
    initial: buildRows("x", false, false),
    update: buildRows("NEW", false, true)
  },
  {
    name: "client-anchors",
    detail: `${N} server rows + ${K} client inputs; server update has EMPTY projection markers`,
    client: true,
    initial: buildRows("x", true, false),
    update: buildRows("NEW", true, true)
  }
];

interface Strategy {
  key: string;
  label: string;
  materialize: (el: HTMLElement, initial: string) => { frame?: ReturnType<typeof createFrame> };
  update: (el: HTMLElement, ctx: { frame?: ReturnType<typeof createFrame> }, update: string) => void | Promise<void>;
}

const strategies: Strategy[] = [
  {
    key: "ours",
    label: "ours (frame reconciler)",
    materialize: (el, initial) => {
      const frame = createFrame(el);
      frame.apply({ version: 1, r: { "": html(initial) } });
      return { frame };
    },
    update: (_el, ctx, update) => ctx.frame!.apply({ version: 2, r: { "": html(update) } })
  },
  {
    key: "morphdom",
    label: "morphdom",
    materialize: (el, initial) => {
      el.innerHTML = initial;
      return {};
    },
    update: (el, _ctx, update) => {
      morphdom(el, makeDiv(update), { childrenOnly: true });
    }
  },
  {
    key: "idiomorph",
    label: "idiomorph",
    materialize: (el, initial) => {
      el.innerHTML = initial;
      return {};
    },
    update: (el, _ctx, update) => {
      Idiomorph.morph(el, update, { morphStyle: "innerHTML" });
    }
  },
  {
    key: "micromorph",
    label: "micromorph",
    materialize: (el, initial) => {
      el.innerHTML = initial;
      return {};
    },
    update: (el, _ctx, update) => micromorph(el, makeDiv(update)) as unknown as Promise<void>
  },
  {
    key: "replace",
    label: "innerHTML replace (reference)",
    materialize: (el, initial) => {
      el.innerHTML = initial;
      return {};
    },
    update: (el, _ctx, update) => {
      el.innerHTML = update;
    }
  }
];

const ITERS = 25;
const WARMUP = 5;
const median = (nums: number[]): number => {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

interface Result {
  scenario: string;
  detail: string;
  strategy: string;
  ms: number;
  clientPreserved: number | null;
  focusKept: boolean | null;
}

async function measure(scenario: Scenario, strat: Strategy): Promise<Result> {
  const samples: number[] = [];
  let clientPreserved: number | null = scenario.client ? 0 : null;
  let focusKept: boolean | null = scenario.client ? false : null;

  for (let it = 0; it < ITERS + WARMUP; it++) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const ctx = strat.materialize(el, scenario.initial);

    let map: Map<number, HTMLInputElement> | null = null;
    let target: HTMLInputElement | null = null;
    if (scenario.client) {
      map = mountClients(el);
      target = map.get(TARGET)!;
      target.focus();
      target.setSelectionRange(2, 4);
    }

    const t0 = performance.now();
    await strat.update(el, ctx, scenario.update);
    const dt = performance.now() - t0;

    if (scenario.client && map && target) {
      let ok = 0;
      for (const [k, input] of map) if (input.isConnected && input.value === `typed-${k}`) ok++;
      clientPreserved = ok;
      focusKept = document.activeElement === target;
    }

    if (it >= WARMUP) samples.push(dt);
    el.remove();
  }

  return {
    scenario: scenario.name,
    detail: scenario.detail,
    strategy: strat.label,
    ms: median(samples),
    clientPreserved,
    focusKept
  };
}

const sizes: Record<string, string> = {
  "ours (frame reconciler)": "1.25 KB",
  morphdom: "2.16 KB",
  idiomorph: "3.25 KB",
  micromorph: "1.26 KB",
  "innerHTML replace (reference)": "0 (native)"
};

function render(results: Result[]): void {
  const root = document.getElementById("out")!;
  const yn = (b: boolean | null) => (b === null ? "—" : b ? "✓" : "✗");
  const cls = (b: boolean | null) => (b === null ? "" : b ? "win" : "lose");
  let body = "";
  let last = "";
  for (const r of results) {
    if (r.scenario !== last) {
      body += `<tr class="group"><td colspan="5"><b>${r.scenario}</b> — ${r.detail}</td></tr>`;
      last = r.scenario;
    }
    const clientOk = r.clientPreserved === null ? null : r.clientPreserved === K;
    body += `<tr>
      <td>${r.strategy}<br><small>${sizes[r.strategy] ?? ""} min+gz</small></td>
      <td>${r.ms.toFixed(3)} ms</td>
      <td class="${cls(clientOk)}">${r.clientPreserved === null ? "—" : `${r.clientPreserved}/${K}`}</td>
      <td class="${cls(r.focusKept)}">${yn(r.focusKept)}</td>
    </tr>`;
  }
  root.innerHTML = `<table>
    <thead><tr><th>library (size)</th><th>update cost (median)</th><th>client content kept</th><th>focus kept</th></tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}

const results: Result[] = [];
for (const s of scenarios) for (const strat of strategies) results.push(await measure(s, strat));
render(results);
(window as unknown as { __RESULTS__: Result[] }).__RESULTS__ = results;
document.title = "frame-streams morpher compare: done";
console.log("[compare]", JSON.stringify(results, null, 2));
