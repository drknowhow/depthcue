import {
  type Box,
  boxOf,
  boxOfAll,
  DRAWING_LIMITS,
  type DrawingBlock,
  type DrawingElement,
  isBoxed,
  moveChanges,
  type Op,
  type Scene,
  viewOf,
} from "@depthcue/core";
import { idsInScene, uniqueId } from "./templates.ts";

/**
 * What the drawing tools decide, as plain functions of a drawing: where a move snaps, the path a pen stroke leaves,
 * the copies a paste makes, the order a layer command gives, and the element a creation tool draws. The gestures in
 * drawedit.ts turn the pointer into calls to these, so each can be checked without a page.
 */

export type Point = [number, number];

/** A move that ends nowhere near another element lands on this grid, in the drawing's units. */
export const SNAP_GRID = 10;
/** The size a shape or a text takes when a creation tool clicks instead of dragging. */
export const DEFAULT_SHAPE = { w: 240, h: 140 } as const;
export const DEFAULT_TEXT = { w: 400, h: 80 } as const;
/** The length of a line a click draws. */
export const DEFAULT_LINE = 200;
/** A drag shorter than this, in the drawing's units, is taken for a click. */
const CLICK_SIZE = 10;

const round = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** Where a move snapped to: the move itself, and the lines in the drawing it lined up with, to be shown as guides. */
export interface Snap {
  dx: number;
  dy: number;
  guides: { x: number[]; y: number[] };
}

/** The edges and the middle of a box, along one axis. */
const marks = (box: Box, axis: "x" | "y") =>
  axis === "x" ? [box.x, box.x + box.w / 2, box.x + box.w] : [box.y, box.y + box.h / 2, box.y + box.h];

/**
 * A move of the elements `ids` by `dx`, `dy`, snapped: an edge or the middle of what moves lines up with an edge or the
 * middle of another element, or of the view, when it comes within `tolerance`; otherwise the moved box's corner lands
 * on the grid. Locked elements and connectors do not move, as in moveOps, so they are not what snaps.
 */
export function snapMove(
  drawing: Pick<DrawingBlock, "elements" | "view">,
  ids: readonly string[],
  dx: number,
  dy: number,
  tolerance: number,
): Snap {
  const moving = drawing.elements.filter(
    (element) => ids.includes(element.id) && !element.locked && element.kind !== "connector",
  );
  if (moving.length === 0) return { dx, dy, guides: { x: [], y: [] } };
  const view = viewOf(drawing);
  const box = boxOfAll(drawing, moving);
  const others = drawing.elements
    .filter((element) => !ids.includes(element.id))
    .map((element) => boxOf(drawing, element));
  const whole: Box = { x: 0, y: 0, w: view.w, h: view.h };
  const axis = (name: "x" | "y", d: number): [number, number[]] => {
    const own = marks(box, name).map((mark) => mark + d);
    let best: { shift: number; at: number } | undefined;
    for (const other of [...others, whole]) {
      for (const at of marks(other, name)) {
        for (const mark of own) {
          const shift = at - mark;
          if (Math.abs(shift) <= tolerance && (!best || Math.abs(shift) < Math.abs(best.shift)))
            best = { shift, at };
        }
      }
    }
    if (best) {
      const shift = best.shift;
      const lines = new Set<number>();
      // Every line the snapped box now meets, not only the one that won.
      for (const other of [...others, whole])
        for (const at of marks(other, name))
          if (own.some((mark) => Math.abs(mark + shift - at) < 0.01)) lines.add(round(at));
      return [round(d + shift), [...lines]];
    }
    const start = (name === "x" ? box.x : box.y) + d;
    return [round(d + Math.round(start / SNAP_GRID) * SNAP_GRID - start), []];
  };
  const [sx, gx] = axis("x", dx);
  const [sy, gy] = axis("y", dy);
  return { dx: sx, dy: sy, guides: { x: gx, y: gy } };
}

/** The squared distance from `p` to the segment from `a` to `b`. */
function segmentDistance(p: Point, a: Point, b: Point): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const length = vx * vx + vy * vy;
  const t = length === 0 ? 0 : clamp(((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / length, 0, 1);
  const x = a[0] + t * vx - p[0];
  const y = a[1] + t * vy - p[1];
  return x * x + y * y;
}

/** The points of a stroke that matter: those further than `epsilon` from the line the others make (Ramer-Douglas-Peucker). */
export function simplify(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]] as Point);
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  const limit = epsilon * epsilon;
  while (stack.length > 0) {
    const [first, last] = stack.pop() as [number, number];
    let far = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = segmentDistance(points[i] as Point, points[first] as Point, points[last] as Point);
      if (d > far) {
        far = d;
        index = i;
      }
    }
    if (index >= 0 && far > limit) {
      keep[index] = true;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => [p[0], p[1]] as Point);
}

/**
 * Path data for a stroke through `points`: a smooth curve (Catmull-Rom, written as cubics) kept inside the view, with
 * absolute M and C commands only, as the format allows. Answers undefined for a stroke too short to draw.
 */
export function smoothPath(points: readonly Point[], view: { w: number; h: number }): string | undefined {
  const inside = points.map(([x, y]): Point => [round(clamp(x, 0, view.w)), round(clamp(y, 0, view.h))]);
  const distinct = inside.filter(
    (p, i) => i === 0 || p[0] !== inside[i - 1]?.[0] || p[1] !== inside[i - 1]?.[1],
  );
  if (distinct.length < 2) return undefined;
  const at = (i: number) => distinct[clamp(i, 0, distinct.length - 1)] as Point;
  const pair = (p: Point) => `${round(clamp(p[0], 0, view.w))} ${round(clamp(p[1], 0, view.h))}`;
  const parts = [`M ${pair(at(0))}`];
  for (let i = 0; i < distinct.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    parts.push(`C ${pair(c1)} ${pair(c2)} ${pair(p2)}`);
  }
  return parts.join(" ");
}

/**
 * The path a pen stroke leaves: simplified until it fits what the format keeps, then smoothed. Undefined when the
 * stroke is a click, or cannot be made to fit.
 */
export function penPath(points: readonly Point[], view: { w: number; h: number }): string | undefined {
  for (let epsilon = 1.5; epsilon <= 64; epsilon *= 2) {
    const kept = simplify(points, epsilon);
    const d = smoothPath(kept, view);
    if (d === undefined) return undefined;
    // Each curve has three points.
    if (kept.length * 3 <= DRAWING_LIMITS.pathPoints && d.length <= DRAWING_LIMITS.path) return d;
  }
  return undefined;
}

/**
 * The ops that copy `source` into `drawing`, moved by `offset` (kept inside the view), after its last element. A
 * connector comes along only when both its ends do, and joins the copies; a group is copied as a new group; a copy is
 * never locked. Answers the ops and the ids of the copies.
 */
export function copyOps(
  scene: Scene,
  drawing: DrawingBlock,
  source: readonly DrawingElement[],
  offset: number,
): { ops: Op[]; ids: string[] } {
  const ids = new Set(source.map((element) => element.id));
  const copying = source.filter(
    (element) => element.kind !== "connector" || (ids.has(element.from.id) && ids.has(element.to.id)),
  );
  if (copying.length === 0) return { ops: [], ids: [] };
  const taken = idsInScene(scene);
  for (const element of drawing.elements) if (element.group !== undefined) taken.add(element.group);
  const renamed = new Map<string, string>();
  for (const element of copying) {
    const id = uniqueId(`${element.id}-copy`, taken);
    taken.add(id);
    renamed.set(element.id, id);
  }
  const groups = new Map<string, string>();
  const groupOf = (group: string) => {
    let next = groups.get(group);
    if (next === undefined) {
      next = uniqueId(`${group}-copy`, taken);
      taken.add(next);
      groups.set(group, next);
    }
    return next;
  };
  // The copies are measured among themselves, as their connectors' ends may not be in this drawing.
  const own = { elements: copying, view: drawing.view };
  const view = viewOf(drawing);
  const box = boxOfAll(own, copying);
  const dx = Math.min(view.w - box.x - box.w, Math.max(-box.x, offset));
  const dy = Math.min(view.h - box.y - box.h, Math.max(-box.y, offset));
  let after = drawing.elements[drawing.elements.length - 1]?.id ?? null;
  const ops: Op[] = [];
  for (const element of copying) {
    const id = renamed.get(element.id) as string;
    const moved = (moveChanges(element, dx, dy) ?? {}) as Partial<DrawingElement>;
    const copy = { ...structuredClone(element), ...moved, id } as DrawingElement;
    if (copy.group !== undefined) copy.group = groupOf(copy.group);
    if (copy.kind === "connector") {
      copy.from = { ...copy.from, id: renamed.get(copy.from.id) ?? copy.from.id };
      copy.to = { ...copy.to, id: renamed.get(copy.to.id) ?? copy.to.id };
    }
    delete copy.locked;
    ops.push({ op: "element.add", scene: scene.id, block: drawing.id, element: copy, after } as Op);
    after = id;
  }
  return { ops, ids: [...renamed.values()] };
}

const set = (scene: string, block: string, id: string, changes: Record<string, unknown>): Op =>
  ({ op: "element.set", scene, block, id, set: changes }) as Op;

/** The ops that make the chosen elements one group, under a new name. Answers nothing for fewer than two. */
export function groupOps(scene: Scene, drawing: DrawingBlock, ids: readonly string[]): Op[] {
  const members = drawing.elements.filter((element) => ids.includes(element.id));
  if (members.length < 2) return [];
  const taken = idsInScene(scene);
  for (const element of drawing.elements) if (element.group !== undefined) taken.add(element.group);
  const group = uniqueId(`${drawing.id}-group`, taken);
  return members.map((element) => set(scene.id, drawing.id, element.id, { group }));
}

/** The ops that take the chosen elements out of their groups. */
export function ungroupOps(scene: string, drawing: DrawingBlock, ids: readonly string[]): Op[] {
  return drawing.elements
    .filter((element) => ids.includes(element.id) && element.group !== undefined)
    .map((element) => set(scene, drawing.id, element.id, { group: null }));
}

/** The ops that lock the chosen elements, or unlock them. */
export function lockOps(scene: string, drawing: DrawingBlock, ids: readonly string[], lock: boolean): Op[] {
  return drawing.elements
    .filter((element) => ids.includes(element.id) && Boolean(element.locked) !== lock)
    .map((element) => set(scene, drawing.id, element.id, { locked: lock ? true : null }));
}

export type Order = "front" | "forward" | "backward" | "back";

/** The paint order after the chosen elements go to the front or the back, or one place up or down. */
export function ordered(order: readonly string[], ids: readonly string[], how: Order): string[] {
  const chosen = (id: string | undefined) => id !== undefined && ids.includes(id);
  const next = [...order];
  if (how === "front") return [...next.filter((id) => !chosen(id)), ...next.filter(chosen)];
  if (how === "back") return [...next.filter(chosen), ...next.filter((id) => !chosen(id))];
  if (how === "forward") {
    for (let i = next.length - 2; i >= 0; i--)
      if (chosen(next[i]) && !chosen(next[i + 1]))
        [next[i], next[i + 1]] = [next[i + 1] as string, next[i] as string];
  } else {
    for (let i = 1; i < next.length; i++)
      if (chosen(next[i]) && !chosen(next[i - 1]))
        [next[i], next[i - 1]] = [next[i - 1] as string, next[i] as string];
  }
  return next;
}

/** The element.move ops that give the chosen elements the order `how` asks for, or none when it changes nothing. */
export function orderOps(scene: string, drawing: DrawingBlock, ids: readonly string[], how: Order): Op[] {
  const order = drawing.elements.map((element) => element.id);
  const next = ordered(order, ids, how);
  if (next.every((id, i) => id === order[i])) return [];
  return next.flatMap((id, i): Op[] =>
    ids.includes(id)
      ? [{ op: "element.move", scene, block: drawing.id, id, after: next[i - 1] ?? null }]
      : [],
  );
}

/** The tools of the drawing bar: choosing, and the kinds of element each of the others draws. */
export const TOOLS = [
  "select",
  "rect",
  "ellipse",
  "diamond",
  "text",
  "line",
  "arrow",
  "connector",
  "pen",
] as const;
export type Tool = (typeof TOOLS)[number];

/** The box a drag from `a` to `b` makes, or one of `size` about `a` when the drag was a click; kept in the view. */
function dragged(a: Point, b: Point, size: { w: number; h: number }, view: { w: number; h: number }): Box {
  const w = Math.abs(b[0] - a[0]);
  const hgt = Math.abs(b[1] - a[1]);
  const box =
    w < CLICK_SIZE && hgt < CLICK_SIZE
      ? { x: a[0] - size.w / 2, y: a[1] - size.h / 2, w: size.w, h: size.h }
      : {
          x: Math.min(a[0], b[0]),
          y: Math.min(a[1], b[1]),
          w: Math.max(w, CLICK_SIZE),
          h: Math.max(hgt, CLICK_SIZE),
        };
  const bw = Math.min(box.w, view.w);
  const bh = Math.min(box.h, view.h);
  return {
    x: round(clamp(box.x, 0, view.w - bw)),
    y: round(clamp(box.y, 0, view.h - bh)),
    w: round(bw),
    h: round(bh),
  };
}

/**
 * The element a creation tool draws for a drag from `a` to `b`, with the id `id`. Shapes and text take the box the
 * drag makes, lines run from one end to the other; a click makes one of a size of its own. The pen and the connector
 * draw what follows the whole stroke, so they have no element here.
 */
export function newElement(
  tool: Tool,
  id: string,
  a: Point,
  b: Point,
  view: { w: number; h: number },
): DrawingElement | undefined {
  switch (tool) {
    case "rect":
    case "ellipse":
    case "diamond":
      return {
        id,
        kind: "shape",
        shape: tool === "rect" ? "round" : tool,
        ...dragged(a, b, DEFAULT_SHAPE, view),
        fill: "surface",
        stroke: "line",
        width: 2,
      } as DrawingElement;
    case "text":
      return {
        id,
        kind: "text",
        ...dragged(a, b, DEFAULT_TEXT, view),
        text: "Text",
        size: "m",
      } as DrawingElement;
    case "line":
    case "arrow": {
      const click = Math.hypot(b[0] - a[0], b[1] - a[1]) < CLICK_SIZE;
      const start: Point = [round(clamp(a[0], 0, view.w)), round(clamp(a[1], 0, view.h))];
      // A click draws to the right, or to the left where the view ends too soon.
      const across = start[0] + DEFAULT_LINE <= view.w ? DEFAULT_LINE : -DEFAULT_LINE;
      const end: Point = click
        ? [round(clamp(start[0] + across, 0, view.w)), start[1]]
        : [round(clamp(b[0], 0, view.w)), round(clamp(b[1], 0, view.h))];
      return {
        id,
        kind: "line",
        points: [start, end],
        stroke: "text",
        width: 3,
        ...(tool === "arrow" ? { end: "arrow" } : {}),
      } as DrawingElement;
    }
    default:
      return undefined;
  }
}

/** A connector from one element to another, with an arrow at its end. */
export const newConnector = (id: string, from: string, to: string): DrawingElement =>
  ({
    id,
    kind: "connector",
    from: { id: from },
    to: { id: to },
    end: "arrow",
    stroke: "text",
    width: 2,
  }) as DrawingElement;

/** A pen stroke, drawn in the text color and not filled. */
export const newPath = (id: string, d: string): DrawingElement =>
  ({ id, kind: "path", d, fill: "none", stroke: "text", width: 3 }) as DrawingElement;

/** The topmost shape or text under a point of the view, turned with its element, other than `except`. */
export function boxedAt(
  drawing: Pick<DrawingBlock, "elements">,
  [x, y]: Point,
  except?: string,
): string | undefined {
  for (let i = drawing.elements.length - 1; i >= 0; i--) {
    const element = drawing.elements[i] as DrawingElement;
    if (!isBoxed(element) || element.id === except) continue;
    const cx = element.x + element.w / 2;
    const cy = element.y + element.h / 2;
    const a = (-(element.rotate ?? 0) * Math.PI) / 180;
    const lx = (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a);
    const ly = (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a);
    if (Math.abs(lx) <= element.w / 2 && Math.abs(ly) <= element.h / 2) return element.id;
  }
  return undefined;
}

/** A fresh id for an element of a scene, from a word for its kind. */
export function elementId(scene: Scene, drawing: DrawingBlock, word: string): string {
  const taken = idsInScene(scene);
  for (const element of drawing.elements) if (element.group !== undefined) taken.add(element.group);
  return uniqueId(`${drawing.id}-${word}`, taken);
}
