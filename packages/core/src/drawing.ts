/**
 * Drawings: the geometry the player draws, the export writes and the checks read, in one place so the three agree.
 * Everything here is pure: it takes a drawing block and gives numbers, path data or diagnostics.
 */
import { DRAWING_LIMITS, DRAWING_VIEW, ID_PATTERN } from "./schema.ts";
import type { Block, Diagnostic, DrawingBlock, DrawingElement, Scene } from "./types.ts";

export type Point = readonly [number, number];
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Side = "top" | "right" | "bottom" | "left";
type Shape = Extract<DrawingElement, { kind: "shape" }>;
type TextElement = Extract<DrawingElement, { kind: "text" }>;
type Line = Extract<DrawingElement, { kind: "line" }>;
type Connector = Extract<DrawingElement, { kind: "connector" }>;
type Boxed = Shape | TextElement;

/** Text sizes in a drawing's own units: a drawing's words scale with it, as a picture's would. */
export const DRAWING_TEXT = { s: 22, m: 28, l: 36, xl: 48 } as const;

export const isDrawing = (block: Block): block is DrawingBlock => block.type === "drawing";
export const viewOf = (drawing: Pick<DrawingBlock, "view">): { w: number; h: number } =>
  drawing.view ?? DRAWING_VIEW;
export const isBoxed = (element: DrawingElement): element is Boxed =>
  element.kind === "shape" || element.kind === "text";

/** Every element id in the scene's drawings, with where each is, so ids can be claimed and revealed like blocks. */
export function elementIdsOf(scene: Pick<Scene, "blocks">): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  scene.blocks.forEach((block, i) => {
    if (!isDrawing(block)) return;
    block.elements.forEach((element, j) => {
      out.push({ id: element.id, path: `/blocks/${i}/elements/${j}/id` });
    });
  });
  return out;
}

/** The drawing in the scene that holds the element `id`, with the element. */
export function findElement(
  scene: Pick<Scene, "blocks">,
  id: string,
): { drawing: DrawingBlock; element: DrawingElement } | undefined {
  for (const block of scene.blocks) {
    if (!isDrawing(block)) continue;
    const element = block.elements.find((candidate) => candidate.id === id);
    if (element) return { drawing: block, element };
  }
  return undefined;
}

// ---- Path data -------------------------------------------------------------------------------------------------

const ARITY: Readonly<Record<string, number>> = { M: 1, L: 1, Q: 2, C: 3, Z: 0 };
export interface PathSegment {
  cmd: "M" | "L" | "Q" | "C" | "Z";
  points: Point[];
}

/**
 * Reads path data written with absolute M, L, Q, C and Z, as a drawing stores it. A command's numbers may repeat, as
 * SVG allows: more pairs after M are lines. Gives the segments, or what is wrong.
 */
export function parsePath(d: string): PathSegment[] | string {
  const tokens = d.match(/[MLQCZ]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  if (tokens.join("").length !== d.replace(/[\s,]+/g, "").length)
    return "has characters that are not path data";
  const out: PathSegment[] = [];
  let i = 0;
  let cmd = "";
  while (i < tokens.length) {
    const token = tokens[i] as string;
    if (/^[MLQCZ]$/.test(token)) {
      cmd = token;
      i++;
      if (cmd === "Z") {
        out.push({ cmd: "Z", points: [] });
        continue;
      }
    } else if (cmd === "" || cmd === "Z") {
      return "starts a number without a command";
    }
    const arity = ARITY[cmd] as number;
    const numbers = tokens.slice(i, i + arity * 2).map(Number);
    if (numbers.length < arity * 2 || numbers.some((n) => !Number.isFinite(n)))
      return `has a ${cmd} without its ${arity * 2} numbers`;
    const points: Point[] = [];
    for (let k = 0; k < numbers.length; k += 2) points.push([numbers[k] as number, numbers[k + 1] as number]);
    out.push({ cmd: cmd as PathSegment["cmd"], points });
    i += arity * 2;
    if (cmd === "M") cmd = "L";
  }
  if (out[0]?.cmd !== "M") return "does not start with M";
  return out;
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100);
const pair = (p: Point): string => `${fmt(p[0])} ${fmt(p[1])}`;

// ---- Boxes and anchors -----------------------------------------------------------------------------------------

function boundsOf(points: readonly Point[]): Box {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const centerOf = (box: Box): Point => [box.x + box.w / 2, box.y + box.h / 2];

/** The middle of a box's side. */
export function anchorOf(box: Box, side: Side): Point {
  switch (side) {
    case "top":
      return [box.x + box.w / 2, box.y];
    case "bottom":
      return [box.x + box.w / 2, box.y + box.h];
    case "left":
      return [box.x, box.y + box.h / 2];
    case "right":
      return [box.x + box.w, box.y + box.h / 2];
  }
}

/** The side of `from` that faces `to`: across when they are further apart across than down, else down. */
export function facingSide(from: Box, to: Box): Side {
  const [fx, fy] = centerOf(from);
  const [tx, ty] = centerOf(to);
  const dx = tx - fx;
  const dy = ty - fy;
  if (Math.abs(dx) * (from.h + to.h) >= Math.abs(dy) * (from.w + to.w)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

const horizontal = (side: Side): boolean => side === "left" || side === "right";
const OUTWARD: Readonly<Record<Side, Point>> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

/** The two ends of a connector and the sides they leave from, or undefined when an end names no boxed element. */
export function connectorEnds(
  drawing: Pick<DrawingBlock, "elements">,
  connector: Connector,
): { from: Point; to: Point; fromSide: Side; toSide: Side } | undefined {
  const a = drawing.elements.find((element) => element.id === connector.from.id);
  const b = drawing.elements.find((element) => element.id === connector.to.id);
  if (!a || !b || !isBoxed(a) || !isBoxed(b) || a === b) return undefined;
  const fromSide =
    !connector.from.side || connector.from.side === "auto" ? facingSide(a, b) : connector.from.side;
  const toSide = !connector.to.side || connector.to.side === "auto" ? facingSide(b, a) : connector.to.side;
  return { from: anchorOf(a, fromSide), to: anchorOf(b, toSide), fromSide, toSide };
}

/**
 * The corners an elbow takes from `from`, leaving along `fromSide`, to `to`, arriving along `toSide`: through the
 * middle when both sides run the same way, else through the one corner where the two directions meet.
 */
function elbow(from: Point, fromSide: Side, to: Point, toSide: Side): Point[] {
  if (horizontal(fromSide) && horizontal(toSide)) {
    const mid = (from[0] + to[0]) / 2;
    return [from, [mid, from[1]], [mid, to[1]], to];
  }
  if (!horizontal(fromSide) && !horizontal(toSide)) {
    const mid = (from[1] + to[1]) / 2;
    return [from, [from[0], mid], [to[0], mid], to];
  }
  return horizontal(fromSide) ? [from, [to[0], from[1]], to] : [from, [from[0], to[1]], to];
}

/** The points a line or connector is drawn through, before any curve: the line's own, or the connector's route. */
export function routeOf(drawing: Pick<DrawingBlock, "elements">, element: Line | Connector): Point[] {
  if (element.kind === "line") {
    const points = element.points.map((p) => [p[0], p[1]] as Point);
    if (element.route !== "elbow") return points;
    const out: Point[] = [points[0] as Point];
    for (let i = 1; i < points.length; i++) {
      const a = out[out.length - 1] as Point;
      const b = points[i] as Point;
      if (a[0] !== b[0] && a[1] !== b[1]) out.push([b[0], a[1]]);
      out.push(b);
    }
    return out;
  }
  const ends = connectorEnds(drawing, element);
  if (!ends) return [];
  if (element.route === "elbow") return elbow(ends.from, ends.fromSide, ends.to, ends.toSide);
  return [ends.from, ends.to];
}

/**
 * SVG path data for a line, a connector or a path element. A curved line bends smoothly through its points; a curved
 * connector leaves and arrives square to its sides. Empty for a connector whose ends are gone.
 */
export function pathDataOf(drawing: Pick<DrawingBlock, "elements">, element: DrawingElement): string {
  if (element.kind === "path") return element.d;
  if (element.kind !== "line" && element.kind !== "connector") return "";
  const points = routeOf(drawing, element);
  if (points.length < 2) return "";
  if (element.route === "curved" && element.kind === "connector") {
    const ends = connectorEnds(drawing, element);
    if (ends) {
      const reach = Math.max(40, Math.hypot(ends.to[0] - ends.from[0], ends.to[1] - ends.from[1]) / 3);
      const [ax, ay] = OUTWARD[ends.fromSide];
      const [bx, by] = OUTWARD[ends.toSide];
      const c1: Point = [ends.from[0] + ax * reach, ends.from[1] + ay * reach];
      const c2: Point = [ends.to[0] + bx * reach, ends.to[1] + by * reach];
      return `M${pair(ends.from)} C${pair(c1)} ${pair(c2)} ${pair(ends.to)}`;
    }
  }
  if (element.route === "curved" && points.length > 2) {
    // Catmull-Rom through every point, as cubic segments.
    let d = `M${pair(points[0] as Point)}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[Math.max(0, i - 1)] as Point;
      const p1 = points[i] as Point;
      const p2 = points[i + 1] as Point;
      const p3 = points[Math.min(points.length - 1, i + 2)] as Point;
      const c1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${pair(c1)} ${pair(c2)} ${pair(p2)}`;
    }
    return d;
  }
  return `M${points.map(pair).join(" L")}`;
}

/** Where a line's or connector's label sits: the middle of its route, by length. */
export function labelPointOf(
  drawing: Pick<DrawingBlock, "elements">,
  element: Line | Connector,
): Point | undefined {
  const points = routeOf(drawing, element);
  if (points.length < 2) return undefined;
  const lengths = points
    .slice(1)
    .map((p, i) => Math.hypot(p[0] - (points[i] as Point)[0], p[1] - (points[i] as Point)[1]));
  let half = lengths.reduce((sum, n) => sum + n, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] as number;
    if (half <= length && length > 0) {
      const a = points[i] as Point;
      const b = points[i + 1] as Point;
      const t = half / length;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    half -= length;
  }
  return points[points.length - 1];
}

/** The box an element covers, before its rotation. */
export function boxOf(drawing: Pick<DrawingBlock, "elements">, element: DrawingElement): Box {
  if (isBoxed(element)) return { x: element.x, y: element.y, w: element.w, h: element.h };
  if (element.kind === "path") {
    const segments = parsePath(element.d);
    return typeof segments === "string"
      ? { x: 0, y: 0, w: 0, h: 0 }
      : boundsOf(segments.flatMap((s) => s.points));
  }
  return boundsOf(routeOf(drawing, element));
}

/** The box around a set of elements. */
export function boxOfAll(drawing: Pick<DrawingBlock, "elements">, elements: readonly DrawingElement[]): Box {
  return boundsOf(
    elements.flatMap((element) => {
      const box = boxOf(drawing, element);
      return [
        [box.x, box.y],
        [box.x + box.w, box.y + box.h],
      ] as Point[];
    }),
  );
}

/** The text of a drawing in element order, labels included, for a reading view or a screen reader. */
export function drawingTexts(drawing: Pick<DrawingBlock, "elements">): string[] {
  return drawing.elements.flatMap((element) => {
    if (element.kind === "text") return [element.text];
    if ("label" in element && element.label !== undefined) return [element.label];
    return [];
  });
}

// ---- Moving elements -------------------------------------------------------------------------------------------

/** The changes that move an element by `dx`, `dy`; a connector moves with its ends and needs none. */
export function moveChanges(
  element: DrawingElement,
  dx: number,
  dy: number,
): Record<string, unknown> | undefined {
  if (isBoxed(element)) return { x: round(element.x + dx), y: round(element.y + dy) };
  if (element.kind === "line")
    return { points: element.points.map((p) => [round(p[0] + dx), round(p[1] + dy)]) };
  if (element.kind === "path") {
    const segments = parsePath(element.d);
    if (typeof segments === "string") return undefined;
    return {
      d: writePath(segments.map((s) => ({ ...s, points: s.points.map((p) => [p[0] + dx, p[1] + dy]) }))),
    };
  }
  return undefined;
}

/** Path data from segments, as `parsePath` reads it. */
export function writePath(segments: readonly PathSegment[]): string {
  return segments.map((s) => (s.cmd === "Z" ? "Z" : `${s.cmd}${s.points.map(pair).join(" ")}`)).join(" ");
}

const round = (n: number): number => Math.round(n * 100) / 100;

// ---- Checks ----------------------------------------------------------------------------------------------------

const SLACK = 0.5;

/**
 * Facts about drawings the schema cannot state: each element lies inside the drawing's view, each connector runs
 * between two other boxed elements of the same drawing, and path data reads. Ids are checked with the scene's others,
 * in references.ts. Expects a scene that passed the structure check.
 */
export function checkDrawings(scene: Scene, file: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const error = (path: string, code: string, message: string, fix: string) =>
    out.push({ severity: "error", code, file, path, message, fix });
  scene.blocks.forEach((block, i) => {
    if (!isDrawing(block)) return;
    const view = viewOf(block);
    const boxed = block.elements.filter(isBoxed).map((element) => element.id);
    block.elements.forEach((element, j) => {
      const at = `/blocks/${i}/elements/${j}`;
      if (element.kind === "path") {
        const segments = parsePath(element.d);
        if (typeof segments === "string") {
          error(
            `${at}/d`,
            "bad-path",
            `The path data ${segments}.`,
            "Write absolute M, L, Q, C and Z commands, each followed by its numbers.",
          );
          return;
        }
        const count = segments.reduce((sum, s) => sum + s.points.length, 0);
        if (count > DRAWING_LIMITS.pathPoints)
          error(
            `${at}/d`,
            "path-too-long",
            `The path has ${count} points; a path may have ${DRAWING_LIMITS.pathPoints}.`,
            "Simplify it, or split it into several paths.",
          );
      }
      if (element.kind === "connector") {
        for (const end of ["from", "to"] as const) {
          const target = element[end].id;
          if (target === element.id || !boxed.includes(target)) {
            const choices = boxed.length
              ? `Use one of: ${boxed.join(", ")}.`
              : "This drawing has no shapes or texts yet.";
            error(
              `${at}/${end}/id`,
              "bad-connector-end",
              `"${target}" is not a shape or a text in this drawing.`,
              `A connector joins two shapes or texts of its own drawing. ${choices}`,
            );
          }
        }
        if (element.from.id === element.to.id)
          error(
            `${at}/to/id`,
            "bad-connector-end",
            "A connector cannot join an element to itself.",
            "Point its ends at two different elements.",
          );
        return;
      }
      const box = boxOf(block, element);
      if (box.x + box.w > view.w + SLACK || box.y + box.h > view.h + SLACK) {
        error(
          at,
          "element-off-view",
          `The ${element.kind} runs to ${round(box.x + box.w)} across and ${round(box.y + box.h)} down; the drawing is ${view.w} by ${view.h}.`,
          `Keep x + w within ${view.w} and y + h within ${view.h}, or make the drawing's view larger.`,
        );
      }
    });
  });
  return out;
}

// ---- Laying out a graph ----------------------------------------------------------------------------------------

export const GRAPH_KINDS = ["flow", "tree", "cycle", "timeline"] as const;
export interface GraphNode {
  id: string;
  label: string;
  shape?: Shape["shape"];
  fill?: Shape["fill"];
  tone?: Shape["tone"];
}
export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
}
export interface GraphSpec {
  kind: (typeof GRAPH_KINDS)[number];
  /** Which way a flow or a tree runs. Left out, `right` for a flow and a timeline, `down` for a tree. */
  direction?: "right" | "down";
  nodes: GraphNode[];
  edges?: GraphEdge[];
  /** Put before each connector's id, so two diagrams in one scene do not take the same ids. Left out, the first node's. */
  prefix?: string;
}

const MARGIN = 60;
const NODE_H = 96;
const LINE_H = 34;
/** An estimate of a label's width at the drawing's body size; the render measures the real one. */
const charWidth = 15;

function nodeSize(label: string): { w: number; h: number } {
  const longest = Math.min(label.length, 22);
  const w = Math.max(180, Math.min(340, longest * charWidth + 56));
  const lines = Math.ceil((label.length * charWidth) / (w - 40));
  return { w, h: Math.max(NODE_H, lines * LINE_H + 40) };
}

/** Each node's rank: the longest path to it from a node nothing points at, with edges that close a loop left out. */
function ranks(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Map<string, number> {
  const out = new Map<string, number>();
  const next = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const edge of edges) next.get(edge.from)?.push(edge.to);
  const state = new Map<string, 1 | 2>();
  const forward: GraphEdge[] = [];
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of next.get(id) ?? []) {
      if (state.get(to) === 1) continue; // a back edge: it closes a loop
      forward.push({ from: id, to });
      if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  for (const node of nodes) if (!state.has(node.id)) visit(node.id);
  for (const node of nodes) out.set(node.id, 0);
  for (let pass = 0; pass < nodes.length; pass++) {
    let moved = false;
    for (const edge of forward) {
      const want = (out.get(edge.from) ?? 0) + 1;
      if (want > (out.get(edge.to) ?? 0)) {
        out.set(edge.to, want);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

/**
 * Shapes and connectors for a graph, laid out in a view that holds them: a flow or a tree in ranks, each node after
 * everything that points at it, a cycle round an ellipse, a timeline in one row. Node ids become element ids. The
 * result has no overlaps; label widths are estimates, and `deck_render` reports a label that does not fit.
 */
export function layoutGraph(spec: GraphSpec): { view: { w: number; h: number }; elements: DrawingElement[] } {
  const nodes = spec.nodes;
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (spec.edges ?? []).filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const sizes = new Map(nodes.map((n) => [n.id, nodeSize(n.label)]));
  const place = new Map<string, Point>();
  const down = spec.direction === "down" || (spec.direction === undefined && spec.kind === "tree");

  if (spec.kind === "cycle") {
    const count = nodes.length;
    const widest = Math.max(...nodes.map((n) => (sizes.get(n.id) as { w: number }).w));
    const tallest = Math.max(...nodes.map((n) => (sizes.get(n.id) as { h: number }).h));
    // Wide enough that neighbours at the top clear each other across, and tall enough that those at the sides clear
    // each other down; the steepest step between neighbours is near the sides, so both get the whole step.
    const step = (2 * Math.PI) / count;
    const rx = Math.max(
      260,
      (widest + 60) / step,
      (widest + 60) / (2 * Math.sin(Math.min(step, Math.PI / 2) / 2)),
    );
    const ry = Math.max(
      rx * 0.55,
      (tallest + 40) / step,
      (tallest + 40) / (2 * Math.sin(Math.min(step, Math.PI / 2) / 2)),
    );
    nodes.forEach((n, i) => {
      const angle = -Math.PI / 2 + step * i;
      const size = sizes.get(n.id) as { w: number; h: number };
      place.set(n.id, [rx * Math.cos(angle) - size.w / 2, ry * Math.sin(angle) - size.h / 2]);
    });
  } else if (spec.kind === "timeline") {
    let at = 0;
    for (const n of nodes) {
      const size = sizes.get(n.id) as { w: number; h: number };
      place.set(n.id, down ? [0, at] : [at, 0]);
      at += (down ? size.h : size.w) + 70;
    }
  } else {
    const rank = ranks(nodes, edges);
    const layers: GraphNode[][] = [];
    for (const n of nodes) {
      const r = rank.get(n.id) ?? 0;
      const layer = layers[r] ?? [];
      layer.push(n);
      layers[r] = layer;
    }
    // Order each layer by the mean position of the nodes that point at it, twice, to cut crossings.
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let r = 1; r < layers.length; r++) {
        const prev = new Map((layers[r - 1] ?? []).map((n, i) => [n.id, i]));
        const weight = (n: GraphNode) => {
          const from = edges
            .filter((e) => e.to === n.id && prev.has(e.from))
            .map((e) => prev.get(e.from) as number);
          return from.length ? from.reduce((a, b) => a + b, 0) / from.length : Number.POSITIVE_INFINITY;
        };
        layers[r] = [...(layers[r] ?? [])].sort((a, b) => weight(a) - weight(b));
      }
    }
    const gapAcross = 60;
    const gapAlong = down ? 90 : 120;
    const extent = (n: GraphNode) => (sizes.get(n.id) as { w: number; h: number })[down ? "w" : "h"];
    const depth = (layer: GraphNode[]) =>
      Math.max(...layer.map((n) => (sizes.get(n.id) as { w: number; h: number })[down ? "h" : "w"]));
    const spans = layers.map(
      (layer) => layer.reduce((sum, n) => sum + extent(n), 0) + gapAcross * (layer.length - 1),
    );
    const widest = Math.max(...spans);
    let along = 0;
    layers.forEach((layer, r) => {
      let across = (widest - (spans[r] as number)) / 2;
      const size = depth(layer);
      for (const n of layer) {
        const own = sizes.get(n.id) as { w: number; h: number };
        const offset = (size - (down ? own.h : own.w)) / 2;
        place.set(n.id, down ? [across, along + offset] : [along + offset, across]);
        across += extent(n) + gapAcross;
      }
      along += size + gapAlong;
    });
  }

  let boxes = nodes.map((n) => {
    const [x, y] = place.get(n.id) as Point;
    const size = sizes.get(n.id) as { w: number; h: number };
    return { node: n, x, y, ...size };
  });
  let content = boundsOf(
    boxes.flatMap(
      (b) =>
        [
          [b.x, b.y],
          [b.x + b.w, b.y + b.h],
        ] as Point[],
    ),
  );
  // A 16 by 9 view that holds the content with a margin, never smaller than the default one. Content too big for the
  // largest view is scaled down to fit it, boxes and gaps together, so nothing comes to overlap.
  const need = Math.max(DRAWING_VIEW.w, content.w + 2 * MARGIN, ((content.h + 2 * MARGIN) * 16) / 9);
  const w = Math.min(need, DRAWING_LIMITS.view);
  const h = (w * 9) / 16;
  if (need > w) {
    const k = Math.min((w - 2 * MARGIN) / content.w, (h - 2 * MARGIN) / content.h);
    boxes = boxes.map((b) => ({ ...b, x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k }));
    content = boundsOf(
      boxes.flatMap(
        (b) =>
          [
            [b.x, b.y],
            [b.x + b.w, b.y + b.h],
          ] as Point[],
      ),
    );
  }
  const dx = (w - content.w) / 2 - content.x;
  const dy = (h - content.h) / 2 - content.y;

  const elements: DrawingElement[] = boxes.map(({ node, x, y, w: bw, h: bh }) => ({
    id: node.id,
    kind: "shape",
    shape: node.shape ?? (spec.kind === "cycle" ? "ellipse" : "round"),
    x: round(x + dx),
    y: round(y + dy),
    w: round(bw),
    h: round(bh),
    label: node.label,
    ...(node.fill === undefined ? {} : { fill: node.fill }),
    ...(node.tone === undefined ? {} : { tone: node.tone }),
  }));
  const prefix = connectorPrefix(spec);
  const links: GraphEdge[] =
    spec.kind === "cycle"
      ? edges.length
        ? edges
        : nodes.map((n, i) => ({ from: n.id, to: (nodes[(i + 1) % nodes.length] as GraphNode).id }))
      : spec.kind === "timeline" && edges.length === 0
        ? nodes.slice(1).map((n, i) => ({ from: (nodes[i] as GraphNode).id, to: n.id }))
        : edges;
  links.forEach((edge, i) => {
    elements.push({
      id: `${prefix}${i + 1}`,
      kind: "connector",
      from: { id: edge.from, side: "auto" },
      to: { id: edge.to, side: "auto" },
      route: spec.kind === "cycle" ? "curved" : spec.kind === "timeline" ? "straight" : "elbow",
      end: "arrow",
      ...(edge.label === undefined ? {} : { label: edge.label }),
    });
  });
  return { view: { w: round(w), h: round(h) }, elements };
}

const ID_RE = new RegExp(ID_PATTERN);
function connectorPrefix(spec: GraphSpec): string {
  const base = spec.prefix ?? `${spec.nodes[0]?.id ?? "link"}-link-`;
  const trimmed = base.slice(0, 58);
  return ID_RE.test(`${trimmed}1`) ? trimmed : "link-";
}
