import {
  checkScene,
  type DrawingBlock,
  type DrawingElement,
  type Op,
  parsePath,
  type Scene,
} from "@depthcue/core";
import { describe, expect, it } from "vitest";
import {
  boxedAt,
  copyOps,
  groupOps,
  lockOps,
  newElement,
  ordered,
  orderOps,
  type Point,
  penPath,
  SNAP_GRID,
  simplify,
  smoothPath,
  snapMove,
  ungroupOps,
} from "../src/drawops.ts";

const box = (id: string, x: number, y: number, extra: Partial<DrawingElement> = {}): DrawingElement =>
  ({ id, kind: "shape", shape: "rect", x, y, w: 100, h: 50, ...extra }) as DrawingElement;
const drawingWith = (...elements: DrawingElement[]): DrawingBlock => ({
  id: "d",
  type: "drawing",
  alt: "A drawing",
  elements,
});
const sceneWith = (drawing: DrawingBlock): Scene =>
  ({
    schemaVersion: "0.8",
    id: "s",
    title: "S",
    template: "statement",
    blocks: [drawing],
  }) as unknown as Scene;
const view = { w: 1600, h: 900 };

describe("snapping a move", () => {
  it("lines an edge up with another element's when it comes near", () => {
    const d = drawingWith(box("a", 100, 100), box("b", 400, 300));
    // a's left edge would be at 397, three short of b's at 400.
    const snap = snapMove(d, ["a"], 297, 0, 6);
    expect(snap.dx).toBe(300);
    expect(snap.guides.x).toContain(400);
  });

  it("lines up middles too, and the middle of the view", () => {
    const d = drawingWith(box("a", 100, 100));
    // a's middle, 150 + dx, near the view's middle, 800.
    const snap = snapMove(d, ["a"], 648, 0, 6);
    expect(snap.dx).toBe(650);
    expect(snap.guides.x).toContain(800);
  });

  it("falls back to the grid when nothing is near", () => {
    const d = drawingWith(box("a", 103, 100), box("b", 900, 600));
    const snap = snapMove(d, ["a"], 31, 17, 6);
    expect((103 + snap.dx) % SNAP_GRID).toBe(0);
    expect((100 + snap.dy) % SNAP_GRID).toBe(0);
    expect(snap.guides).toEqual({ x: [], y: [] });
  });

  it("leaves a move of nothing that moves as it is", () => {
    const d = drawingWith(box("a", 100, 100, { locked: true }));
    expect(snapMove(d, ["a"], 7, 7, 6)).toEqual({ dx: 7, dy: 7, guides: { x: [], y: [] } });
  });
});

describe("a pen stroke", () => {
  it("keeps only the points that bend the stroke", () => {
    const straight: Point[] = Array.from({ length: 20 }, (_, i) => [i * 10, 100]);
    expect(simplify(straight, 1)).toEqual([
      [0, 100],
      [190, 100],
    ]);
    const corner: Point[] = [
      [0, 0],
      [50, 1],
      [100, 0],
      [100, 50],
      [100, 100],
    ];
    expect(simplify(corner, 2)).toEqual([
      [0, 0],
      [100, 0],
      [100, 100],
    ]);
  });

  it("is written as absolute moves and curves the format keeps, inside the view", () => {
    const d = smoothPath(
      [
        [10, 10],
        [200, 400],
        [1590, 890],
      ],
      view,
    ) as string;
    expect(d.startsWith("M 10 10 C ")).toBe(true);
    expect(typeof parsePath(d)).not.toBe("string");
    for (const n of d.match(/-?\d+(\.\d+)?/g) ?? []) {
      expect(Number(n)).toBeGreaterThanOrEqual(0);
      expect(Number(n)).toBeLessThanOrEqual(1600);
    }
  });

  it("draws nothing for a click", () => {
    expect(penPath([[5, 5]], view)).toBeUndefined();
    expect(
      penPath(
        [
          [5, 5],
          [5, 5],
        ],
        view,
      ),
    ).toBeUndefined();
  });

  it("is made to fit when it is long", () => {
    const wiggle: Point[] = Array.from({ length: 5000 }, (_, i) => [
      (i * 0.3) % 1600,
      450 + 300 * Math.sin(i / 3),
    ]);
    const d = penPath(wiggle, view) as string;
    expect(d).toBeDefined();
    expect(d.length).toBeLessThanOrEqual(24000);
  });
});

describe("copies, groups, locks and order", () => {
  it("pastes copies with new ids, joining a connector to the copies of its ends", () => {
    const d = drawingWith(box("a", 0, 0, { group: "g" }), box("b", 300, 0, { group: "g", locked: true }), {
      id: "c",
      kind: "connector",
      from: { id: "a" },
      to: { id: "b" },
    } as DrawingElement);
    const scene = sceneWith(d);
    const copy = copyOps(scene, d, d.elements, 20);
    expect(copy.ids).toEqual(["a-copy", "b-copy", "c-copy"]);
    const added = copy.ops.map((op) => (op as Extract<Op, { op: "element.add" }>).element);
    expect(added[0]).toMatchObject({ x: 20, y: 20, group: "g-copy" });
    expect(added[1]?.locked).toBeUndefined();
    expect(added[2]).toMatchObject({ from: { id: "a-copy" }, to: { id: "b-copy" } });
  });

  it("leaves out a connector whose end is not copied", () => {
    const d = drawingWith(box("a", 0, 0), box("b", 300, 0), {
      id: "c",
      kind: "connector",
      from: { id: "a" },
      to: { id: "b" },
    } as DrawingElement);
    const copy = copyOps(
      sceneWith(d),
      d,
      [d.elements[0] as DrawingElement, d.elements[2] as DrawingElement],
      20,
    );
    expect(copy.ids).toEqual(["a-copy"]);
  });

  it("groups two or more under a new name, and takes them out again", () => {
    const d = drawingWith(box("a", 0, 0), box("b", 300, 0));
    expect(groupOps(sceneWith(d), d, ["a"])).toEqual([]);
    const ops = groupOps(sceneWith(d), d, ["a", "b"]);
    expect(ops.map((op) => (op as Extract<Op, { op: "element.set" }>).set)).toEqual([
      { group: "d-group" },
      { group: "d-group" },
    ]);
    const grouped = drawingWith(box("a", 0, 0, { group: "x" }), box("b", 300, 0));
    expect(ungroupOps("s", grouped, ["a", "b"])).toHaveLength(1);
  });

  it("locks and unlocks only what needs it", () => {
    const d = drawingWith(box("a", 0, 0, { locked: true }), box("b", 300, 0));
    expect(lockOps("s", d, ["a", "b"], true)).toHaveLength(1);
    expect(lockOps("s", d, ["a", "b"], false)).toEqual([
      { op: "element.set", scene: "s", block: "d", id: "a", set: { locked: null } },
    ]);
  });

  it("brings forward, sends back, and to the front or the back", () => {
    const order = ["a", "b", "c", "d"];
    expect(ordered(order, ["a"], "forward")).toEqual(["b", "a", "c", "d"]);
    expect(ordered(order, ["a", "b"], "forward")).toEqual(["c", "a", "b", "d"]);
    expect(ordered(order, ["d"], "backward")).toEqual(["a", "b", "d", "c"]);
    expect(ordered(order, ["b"], "front")).toEqual(["a", "c", "d", "b"]);
    expect(ordered(order, ["c"], "back")).toEqual(["c", "a", "b", "d"]);
  });

  it("writes an order as moves the core applies to the same result", () => {
    const d = drawingWith(box("a", 0, 0), box("b", 0, 0), box("c", 0, 0), box("e", 0, 0));
    for (const how of ["front", "forward", "backward", "back"] as const) {
      for (const ids of [["a"], ["b", "c"], ["e"], ["a", "e"]]) {
        const ops = orderOps("s", d, ids, how);
        const expected = ordered(
          d.elements.map((element) => element.id),
          ids,
          how,
        );
        let elements = d.elements.map((element) => element.id);
        for (const op of ops as Array<Extract<Op, { op: "element.move" }>>) {
          elements = elements.filter((id) => id !== op.id);
          elements.splice(op.after === null ? 0 : elements.indexOf(op.after) + 1, 0, op.id);
        }
        expect(elements, `${how} ${ids}`).toEqual(expected);
      }
    }
    expect(orderOps("s", d, ["e"], "front")).toEqual([]);
  });
});

describe("what a creation tool draws", () => {
  it("makes a shape from a drag, or one of a set size from a click", () => {
    expect(newElement("rect", "n", [100, 100], [300, 200], view)).toMatchObject({
      kind: "shape",
      shape: "round",
      x: 100,
      y: 100,
      w: 200,
      h: 100,
    });
    expect(newElement("ellipse", "n", [100, 100], [102, 101], view)).toMatchObject({
      w: 240,
      h: 140,
      x: 0,
      y: 30,
    });
  });

  it("keeps what it makes inside the view", () => {
    const made = newElement("text", "n", [1590, 890], [1590, 890], view) as Extract<
      DrawingElement,
      { kind: "text" }
    >;
    expect(made.x + made.w).toBeLessThanOrEqual(1600);
    expect(made.y + made.h).toBeLessThanOrEqual(900);
  });

  it("makes a line or an arrow between the ends of a drag", () => {
    expect(newElement("arrow", "n", [10, 10], [400, 300], view)).toMatchObject({
      kind: "line",
      points: [
        [10, 10],
        [400, 300],
      ],
      end: "arrow",
    });
    expect(newElement("line", "n", [1590, 10], [1590, 10], view)).toMatchObject({
      points: [
        [1590, 10],
        [1390, 10],
      ],
    });
  });

  it("makes elements the core accepts", () => {
    const d = { ...drawingWith(box("first-box", 0, 0)), id: "the-drawing" };
    for (const tool of ["rect", "ellipse", "diamond", "text", "line", "arrow"] as const) {
      const element = newElement(tool, `new-${tool}`, [500, 500], [700, 650], view) as DrawingElement;
      const scene = { ...sceneWith({ ...d, elements: [...d.elements, element] }), id: "the-scene" };
      const problems = checkScene(scene, "scene.json").filter((problem) => problem.severity === "error");
      expect(problems, tool).toEqual([]);
    }
  });

  it("finds the topmost shape under a point, turned with it", () => {
    const d = drawingWith(
      box("a", 0, 0, { w: 200, h: 200 }),
      box("b", 100, 100),
      box("t", 500, 500, { rotate: 90 }),
    );
    expect(boxedAt(d, [120, 120])).toBe("b");
    expect(boxedAt(d, [120, 120], "b")).toBe("a");
    expect(boxedAt(d, [10, 190])).toBe("a");
    // t is 100 wide and 50 tall about 550, 525; turned a quarter, it reaches 50 up and down from its middle.
    expect(boxedAt(d, [550, 570])).toBe("t");
    expect(boxedAt(d, [595, 525])).toBeUndefined();
  });
});
