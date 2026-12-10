import { describe, expect, it } from "vitest";
import {
  type ApplyFailure,
  type ApplyResult,
  applyOps,
  boxOf,
  checkScene,
  checkSceneVersion,
  type Doc,
  type DrawingBlock,
  type DrawingElement,
  facingSide,
  type GraphSpec,
  layoutGraph,
  moveChanges,
  parsePath,
  pathDataOf,
  revisionOf,
  routeOf,
  type Scene,
  writePath,
} from "../src/index.ts";
import { demoDoc } from "./helpers.ts";

const run = (doc: Doc, ops: unknown) => applyOps(doc, ops, revisionOf(doc));

function success(result: ApplyResult) {
  if (!result.ok)
    throw new Error(`expected success, got ${result.code}: ${JSON.stringify(result.diagnostics)}`);
  return result;
}

function failure(result: ApplyResult): ApplyFailure {
  if (result.ok) throw new Error("expected the transaction to fail");
  return result;
}

const box = (id: string, x: number, y: number): DrawingElement => ({
  id,
  kind: "shape",
  shape: "round",
  x,
  y,
  w: 200,
  h: 100,
  label: id,
});

/** One element of every kind, written to the hand-made type, so the type and the schema are held to each other. */
const everyKind: DrawingElement[] = [
  {
    ...box("step-a", 100, 100),
    fill: "surface",
    stroke: "action",
    width: 2,
    dash: "dash",
    rotate: 15,
    opacity: 0.8,
  },
  {
    id: "note",
    kind: "text",
    x: 100,
    y: 400,
    w: 400,
    h: 120,
    text: "A **note**",
    tone: "muted",
    size: "s",
    align: "center",
  },
  {
    id: "arrow",
    kind: "line",
    points: [
      [600, 100],
      [800, 300],
    ],
    route: "elbow",
    start: "dot",
    end: "arrow",
    label: "then",
  },
  { ...box("step-b", 1000, 100), group: "pair", locked: true },
  {
    id: "link-ab",
    kind: "connector",
    from: { id: "step-a", side: "auto" },
    to: { id: "step-b", side: "left" },
    route: "curved",
    end: "arrow",
  },
  {
    id: "scribble",
    kind: "path",
    d: "M10 10 L50 60 Q80 90 120 40 C150 10 180 10 200 50 Z",
    stroke: "evidence",
  },
];

const drawing = (elements: DrawingElement[] = everyKind): DrawingBlock => ({
  id: "flow",
  type: "drawing",
  alt: "How a request moves from A to B",
  frame: { x: 0, y: 0, w: 100, h: 100 },
  elements,
});

const withDrawing = (block: DrawingBlock = drawing()) =>
  success(run(demoDoc(), [{ op: "block.add", scene: "opening", block }])).doc;

const drawingIn = (doc: Doc, id = "flow") =>
  doc.scenes.opening?.blocks.find((block) => block.id === id) as DrawingBlock;

describe("a drawing block", () => {
  it("holds an element of every kind and raises its scene to 0.8", () => {
    const doc = withDrawing();
    expect(doc.scenes.opening?.schemaVersion).toBe("0.8");
    expect(drawingIn(doc).elements.map((e) => e.kind)).toEqual([
      "shape",
      "text",
      "line",
      "shape",
      "connector",
      "path",
    ]);
  });

  it("needs alt text unless it is decorative", () => {
    const { alt: _, ...bare } = drawing();
    expect(failure(run(demoDoc(), [{ op: "block.add", scene: "opening", block: bare }])).code).toBe(
      "invalid-deck",
    );
    success(run(demoDoc(), [{ op: "block.add", scene: "opening", block: { ...bare, decorative: true } }]));
  });

  it("is refused in a scene that says 0.7", () => {
    const scene = { ...(withDrawing().scenes.opening as Scene), schemaVersion: "0.7" } as Scene;
    expect(checkSceneVersion(scene, "scenes/opening.json")).toEqual([
      expect.objectContaining({ code: "drawing-needs-version", path: "/blocks/2" }),
    ]);
  });

  it("refuses an element of an unknown kind, colour or shape", () => {
    for (const bad of [
      { ...box("odd", 0, 0), kind: "star" },
      { ...box("odd", 0, 0), fill: "#ff0000" },
      { ...box("odd", 0, 0), shape: "star" },
    ]) {
      const result = run(demoDoc(), [
        { op: "block.add", scene: "opening", block: drawing([bad as DrawingElement]) },
      ]);
      expect(failure(result).code).toBe("invalid-deck");
    }
  });

  it("refuses an element that runs off its view, and accepts it in a larger view", () => {
    const far = box("far", 1500, 100);
    const result = failure(run(demoDoc(), [{ op: "block.add", scene: "opening", block: drawing([far]) }]));
    expect(result.diagnostics.map((d) => d.code)).toContain("element-off-view");
    success(
      run(demoDoc(), [
        { op: "block.add", scene: "opening", block: { ...drawing([far]), view: { w: 1800, h: 900 } } },
      ]),
    );
  });

  it("refuses path data it cannot read", () => {
    const result = failure(
      run(demoDoc(), [
        { op: "block.add", scene: "opening", block: drawing([{ id: "bent", kind: "path", d: "M0 0 L5" }]) },
      ]),
    );
    expect(result.diagnostics[0]).toMatchObject({ code: "bad-path", path: "/blocks/2/elements/0/d" });
  });

  it("refuses a connector whose end is not a shape or text of its drawing", () => {
    const result = failure(
      run(demoDoc(), [
        {
          op: "block.add",
          scene: "opening",
          block: drawing([
            box("na", 0, 0),
            { id: "nc", kind: "connector", from: { id: "na" }, to: { id: "nowhere" } },
          ]),
        },
      ]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      code: "bad-connector-end",
      path: "/blocks/2/elements/1/to/id",
    });
  });

  it("shares the scene's ids: an element cannot take a block's id", () => {
    const result = failure(
      run(demoDoc(), [{ op: "block.add", scene: "opening", block: drawing([box("opening-title", 0, 0)]) }]),
    );
    expect(result.diagnostics[0]?.code).toBe("duplicate-id");
  });

  it("lets a reveal step show an element", () => {
    const doc = withDrawing();
    const next = success(
      run(doc, [
        { op: "scene.set", id: "opening", set: { steps: [{ id: "show-b", reveal: ["step-b", "link-ab"] }] } },
      ]),
    );
    expect(next.doc.scenes.opening?.steps).toHaveLength(1);
  });
});

describe("the element operations", () => {
  it("add an element on top, or after a named one", () => {
    const doc = withDrawing(drawing([box("na", 0, 0), box("nb", 300, 0)]));
    const top = success(
      run(doc, [{ op: "element.add", scene: "opening", block: "flow", element: box("nc", 600, 0) }]),
    );
    expect(drawingIn(top.doc).elements.map((e) => e.id)).toEqual(["na", "nb", "nc"]);
    const back = success(
      run(doc, [
        { op: "element.add", scene: "opening", block: "flow", element: box("nc", 600, 0), after: null },
      ]),
    );
    expect(drawingIn(back.doc).elements.map((e) => e.id)).toEqual(["nc", "na", "nb"]);
  });

  it("change an element and keep its id and kind", () => {
    const doc = withDrawing(drawing([box("na", 0, 0)]));
    const moved = success(
      run(doc, [
        { op: "element.set", scene: "opening", block: "flow", id: "na", set: { x: 40, label: null } },
      ]),
    );
    expect(drawingIn(moved.doc).elements[0]).toMatchObject({ x: 40 });
    expect(drawingIn(moved.doc).elements[0]).not.toHaveProperty("label");
    const kind = failure(
      run(doc, [{ op: "element.set", scene: "opening", block: "flow", id: "na", set: { kind: "text" } }]),
    );
    expect(kind.diagnostics[0]).toMatchObject({ code: "forbidden-property", path: "/0/set/kind" });
  });

  it("move an element in paint order", () => {
    const doc = withDrawing(drawing([box("na", 0, 0), box("nb", 300, 0), box("nc", 600, 0)]));
    const result = success(
      run(doc, [{ op: "element.move", scene: "opening", block: "flow", id: "nc", after: "na" }]),
    );
    expect(drawingIn(result.doc).elements.map((e) => e.id)).toEqual(["na", "nc", "nb"]);
  });

  it("remove an element with the connectors that join it and its reveal entries", () => {
    const doc = success(
      run(withDrawing(), [
        {
          op: "scene.set",
          id: "opening",
          set: {
            steps: [
              { id: "s1", reveal: ["link-ab"] },
              { id: "s2", reveal: ["step-b", "note"] },
            ],
          },
        },
      ]),
    ).doc;
    const result = success(
      run(doc, [{ op: "element.remove", scene: "opening", block: "flow", id: "step-b" }]),
    );
    expect(drawingIn(result.doc).elements.map((e) => e.id)).toEqual(["step-a", "note", "arrow", "scribble"]);
    expect(result.doc.scenes.opening?.steps).toEqual([{ id: "s2", reveal: ["note"] }]);
  });

  it("name what is wrong: an unknown element, a block that is not a drawing, an element without an id", () => {
    const doc = withDrawing(drawing([box("na", 0, 0)]));
    expect(
      failure(run(doc, [{ op: "element.remove", scene: "opening", block: "flow", id: "nb" }])).diagnostics[0],
    ).toMatchObject({
      code: "unknown-element",
      fix: 'Did you mean "na"? Existing elements: na.',
    });
    expect(
      failure(
        run(doc, [{ op: "element.add", scene: "opening", block: "opening-title", element: box("x", 0, 0) }]),
      ).diagnostics[0],
    ).toMatchObject({ code: "not-a-drawing", path: "/0/block", fix: "Drawings in this scene: flow." });
    expect(
      failure(run(doc, [{ op: "element.add", scene: "opening", block: "nothing", element: box("x", 0, 0) }]))
        .diagnostics[0],
    ).toMatchObject({ code: "unknown-block", path: "/0/block" });
    const { id: _, ...anonymous } = box("x", 0, 0);
    expect(
      failure(run(doc, [{ op: "element.add", scene: "opening", block: "flow", element: anonymous }]))
        .diagnostics[0],
    ).toMatchObject({ code: "missing-property", path: "/0/element/id" });
  });

  it("refuse a stale revision", () => {
    const doc = withDrawing(drawing([box("na", 0, 0)]));
    const result = applyOps(
      doc,
      [{ op: "element.remove", scene: "opening", block: "flow", id: "na" }],
      "stale",
    );
    expect(failure(result).code).toBe("stale-revision");
  });
});

describe("a pinned block's z", () => {
  it("raises its scene to 0.8 and stays within ten either way", () => {
    const doc = demoDoc();
    const result = success(
      run(doc, [
        {
          op: "block.frame",
          scene: "opening",
          id: "opening-sub",
          frame: { x: 10, y: 10, w: 40, h: 20, z: -2 },
        },
      ]),
    );
    expect(result.doc.scenes.opening?.schemaVersion).toBe("0.8");
    expect(
      failure(
        run(doc, [
          {
            op: "block.frame",
            scene: "opening",
            id: "opening-sub",
            frame: { x: 10, y: 10, w: 40, h: 20, z: 11 },
          },
        ]),
      ).code,
    ).toBe("bad-op");
  });
});

describe("drawing geometry", () => {
  const d = drawing();
  const element = (id: string) => d.elements.find((e) => e.id === id) as DrawingElement;

  it("picks the side that faces the other element", () => {
    expect(facingSide({ x: 0, y: 0, w: 100, h: 100 }, { x: 400, y: 20, w: 100, h: 100 })).toBe("right");
    expect(facingSide({ x: 0, y: 400, w: 100, h: 100 }, { x: 20, y: 0, w: 100, h: 100 })).toBe("top");
  });

  it("routes a connector from the side it faces to the side it names", () => {
    const route = routeOf(d, element("link-ab") as Extract<DrawingElement, { kind: "connector" }>);
    expect(route[0]).toEqual([300, 150]);
    expect(route[route.length - 1]).toEqual([1000, 150]);
    expect(pathDataOf(d, element("link-ab"))).toMatch(/^M300 150 C/);
  });

  it("turns an elbow line's slanted steps into corners", () => {
    expect(routeOf(d, element("arrow") as Extract<DrawingElement, { kind: "line" }>)).toEqual([
      [600, 100],
      [800, 100],
      [800, 300],
    ]);
  });

  it("draws nothing for a connector whose end has gone", () => {
    const orphan = drawing([
      box("na", 0, 0),
      { id: "nc", kind: "connector", from: { id: "na" }, to: { id: "nb" } },
    ]);
    expect(pathDataOf(orphan, orphan.elements[1] as DrawingElement)).toBe("");
  });

  it("reads and writes path data, and moves it", () => {
    const segments = parsePath("M10 10 20 20 Q30 30 40 40 Z");
    expect(segments).not.toBeTypeOf("string");
    expect(writePath(segments as Exclude<typeof segments, string>)).toBe("M10 10 L20 20 Q30 30 40 40 Z");
    expect(parsePath("L0 0")).toBe("does not start with M");
    expect(moveChanges(element("scribble"), 5, -5)).toEqual({
      d: "M15 5 L55 55 Q85 85 125 35 C155 5 185 5 205 45 Z",
    });
    expect(boxOf(d, element("scribble"))).toEqual({ x: 10, y: 10, w: 190, h: 80 });
  });
});

describe("layoutGraph", () => {
  const overlaps = (a: DrawingElement, b: DrawingElement) => {
    if (a.kind !== "shape" || b.kind !== "shape") return false;
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  };
  const chain = (count: number, kind: GraphSpec["kind"]): GraphSpec => ({
    kind,
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `node-${i}`,
      label: `Step number ${i} of the process`,
    })),
    edges: Array.from({ length: count - 1 }, (_, i) => ({
      from: `node-${i}`,
      to: `node-${(i * 7 + 1) % count}`,
    })),
  });

  for (const kind of ["flow", "tree", "cycle", "timeline"] as const) {
    for (const count of [3, 8, 30]) {
      it(`lays out a ${kind} of ${count} nodes with no overlaps, inside its view, as a valid drawing`, () => {
        const { view, elements } = layoutGraph(chain(count, kind));
        const shapes = elements.filter((e) => e.kind === "shape");
        expect(shapes).toHaveLength(count);
        for (const [i, a] of shapes.entries())
          for (const b of shapes.slice(i + 1)) expect(overlaps(a, b), `${a.id} and ${b.id}`).toBe(false);
        const block: DrawingBlock = { id: "graph", type: "drawing", alt: "A graph", view, elements };
        const scene: Scene = {
          schemaVersion: "0.8",
          id: "graph-scene",
          title: "Graph",
          layout: "title",
          blocks: [block],
        };
        const diagnostics = checkScene(scene, "scenes/graph-scene.json");
        expect(diagnostics).toEqual([]);
        for (const e of elements) {
          const b = boxOf(block, e);
          expect(b.x + b.w).toBeLessThanOrEqual(view.w + 0.5);
          expect(b.y + b.h).toBeLessThanOrEqual(view.h + 0.5);
        }
      });
    }
  }

  it("puts each node of a flow after the ones that point at it, even round a loop", () => {
    const { elements } = layoutGraph({
      kind: "flow",
      nodes: [
        { id: "plan", label: "Plan" },
        { id: "build", label: "Build" },
        { id: "check", label: "Check" },
      ],
      edges: [
        { from: "plan", to: "build" },
        { from: "build", to: "check" },
        { from: "check", to: "build", label: "again" },
      ],
    });
    const x = (id: string) =>
      (elements.find((e) => e.id === id) as Extract<DrawingElement, { kind: "shape" }>).x;
    expect(x("plan")).toBeLessThan(x("build"));
    expect(x("build")).toBeLessThan(x("check"));
    expect(elements.filter((e) => e.kind === "connector").map((e) => e.id)).toEqual([
      "plan-link-1",
      "plan-link-2",
      "plan-link-3",
    ]);
  });

  it("joins a cycle's nodes in a ring when it names no edges", () => {
    const { elements } = layoutGraph({
      kind: "cycle",
      prefix: "ring-",
      nodes: ["a1", "b1", "c1"].map((id) => ({ id, label: id })),
    });
    expect(elements.filter((e) => e.kind === "connector")).toHaveLength(3);
    expect(elements.find((e) => e.id === "ring-3")).toMatchObject({ from: { id: "c1" }, to: { id: "a1" } });
  });
});
