/**
 * A drawing block as PowerPoint shapes: each element becomes a shape of its own that a person can select, move and
 * restyle in PowerPoint. Shapes take PowerPoint's preset outlines, lines and paths take a custom outline, and words sit
 * in the shape that holds them. Everything here is pure: it takes the block and what the page measured, and gives the
 * shapes to write, with what could not be kept.
 */
import {
  DRAWING_TEXT,
  type DrawingBlock,
  type DrawingElement,
  type Flow,
  labelPointOf,
  type Point,
  parsePath,
  parseText,
  pathDataOf,
  viewOf,
} from "@depthcue/core";
import type { Ink, Item } from "./measure.ts";
import { inch, pt } from "./text.ts";

type Measured = Extract<Item, { kind: "drawing" }>;
type ShapeElement = Extract<DrawingElement, { kind: "shape" }>;
type Line = Extract<DrawingElement, { kind: "line" | "connector" }>;

/** PowerPoint's preset outline for each shape a drawing has. */
export const PRESETS = {
  rect: "rect",
  round: "roundRect",
  ellipse: "ellipse",
  diamond: "diamond",
  triangle: "triangle",
  hexagon: "hexagon",
  cylinder: "can",
  // OOXML's name; the writer's own constant for it, "folderCorner", is not one PowerPoint knows.
  note: "foldedCorner",
} as const satisfies Record<ShapeElement["shape"], string>;

/** A point of a custom outline, in inches from the shape's corner, as the writer takes it. */
export type OutlinePoint =
  | { x: number; y: number; moveTo?: boolean }
  | { x: number; y: number; curve: { type: "cubic"; x1: number; y1: number; x2: number; y2: number } }
  | { x: number; y: number; curve: { type: "quadratic"; x1: number; y1: number } }
  | { close: true };

export interface Paint {
  color: string;
  /** Percent, as the writer takes it. */
  transparency?: number;
}

export interface Stroke extends Paint {
  /** Points. */
  width: number;
  dashType?: "dash" | "sysDot";
  beginArrowType?: "triangle" | "oval";
  endArrowType?: "triangle" | "oval";
}

/** Words in a shape: their paragraphs, how they are set, and where they sit in it. */
export interface PartText {
  flow: Flow[];
  ink: Ink;
  valign: "top" | "middle";
  /** Points, as the writer takes a text box's margin: left, right, bottom, top. */
  margin: [number, number, number, number];
}

/** One shape to write, in inches on the slide. */
export interface DrawingPart {
  name: string;
  shape: (typeof PRESETS)[keyof typeof PRESETS] | "custGeom";
  x: number;
  y: number;
  w: number;
  h: number;
  rotate?: number;
  fill: Paint | null;
  line: Stroke | null;
  /** The radius of a rounded rectangle's corners, in inches. */
  rectRadius?: number;
  points?: OutlinePoint[];
  text?: PartText;
}

export interface DrawingShapes {
  /** The drawing's own box on the slide, in inches: where its alt text goes. */
  frame: { x: number; y: number; w: number; h: number };
  parts: DrawingPart[];
  left: string[];
}

const DASH = { solid: undefined, dash: "dash", dot: "sysDot" } as const;
const ENDS = { none: undefined, arrow: "triangle", dot: "oval", bar: undefined } as const;
const ALIGN = { start: "left", center: "center", end: "right" } as const;
/** The smallest side a shape gets, in inches, so a straight line still has an outline PowerPoint can scale. */
const THIN = 0.01;

/** Turns a drawing into the shapes PowerPoint draws it with, as the page measured it on this slide. */
export function drawingShapes(block: DrawingBlock, measured: Measured): DrawingShapes {
  const { origin, scale, colors } = measured;
  const view = viewOf(block);
  const held = new Set(measured.hidden ?? []);
  const left: string[] = [];
  const parts: DrawingPart[] = [];
  const sx = (x: number) => inch(origin.x + x * scale);
  const sy = (y: number) => inch(origin.y + y * scale);
  const color = (role: string | undefined, fallback: string): string | null => {
    const name = role ?? fallback;
    return name === "none" ? null : (colors[name] ?? null);
  };
  const seeThrough = (element: DrawingElement) =>
    element.opacity === undefined || element.opacity >= 1
      ? {}
      : { transparency: Math.round((1 - element.opacity) * 100) };
  const paint = (element: DrawingElement, role: string | undefined, fallback: string): Paint | null => {
    const found = color(role, fallback);
    return found ? { color: found, ...seeThrough(element) } : null;
  };
  const stroke = (element: DrawingElement, fallback: string, ends?: Line): Stroke | null => {
    const found = color(element.stroke, fallback);
    if (!found) return null;
    const dash = DASH[element.dash ?? "solid"];
    const begin = ends ? ENDS[ends.start ?? "none"] : undefined;
    const end = ends ? ENDS[ends.end ?? "none"] : undefined;
    return {
      color: found,
      // The page draws a line the same width whatever the drawing's scale.
      width: pt(element.width ?? 2),
      ...seeThrough(element),
      ...(dash ? { dashType: dash } : {}),
      ...(begin ? { beginArrowType: begin } : {}),
      ...(end ? { endArrowType: end } : {}),
    };
  };
  /** How words of a size and tone are set here, from the page's middle size at a scale of one. */
  const inkOf = (size: keyof typeof DRAWING_TEXT, tone: string | undefined, align?: Ink["align"]): Ink => {
    const ratio = (DRAWING_TEXT[size] / DRAWING_TEXT.m) * scale;
    const base = measured.ink;
    return {
      ...base,
      px: round(base.px * ratio),
      lineHeight: round(base.lineHeight * ratio),
      natural: round(base.natural * ratio),
      spacing: round(base.spacing * ratio),
      color: colors[tone ?? "text"] ?? base.color,
      align: align ?? base.align,
    };
  };
  /** A text box's margin, from the page's padding of 0.3em above and below and 0.5em at the sides. */
  const marginOf = (ink: Ink): PartText["margin"] => {
    const side = round(pt(ink.px * 0.5));
    const top = round(pt(ink.px * 0.3));
    return [side, side, top, top];
  };
  const textOf = (text: string, ink: Ink, centered: boolean): PartText => ({
    flow: parseText(text, { lists: !centered }),
    ink,
    valign: centered ? "middle" : "top",
    margin: marginOf(ink),
  });
  const boxed = (x: number, y: number, w: number, h: number) => ({
    x: sx(x),
    y: sy(y),
    w: Math.max(THIN, inch(w * scale)),
    h: Math.max(THIN, inch(h * scale)),
  });

  let barEnds = false;
  for (const element of block.elements) {
    if (held.has(element.id)) continue;
    const name = `${block.id} ${element.id}`;
    // PowerPoint takes a turn from 0 to 360 degrees.
    const turn = element.rotate ? { rotate: ((element.rotate % 360) + 360) % 360 } : {};
    switch (element.kind) {
      case "shape": {
        const part: DrawingPart = {
          name,
          shape: PRESETS[element.shape],
          ...boxed(element.x, element.y, element.w, element.h),
          ...turn,
          fill: paint(element, element.fill, "surface"),
          line: stroke(element, "text"),
        };
        if (element.shape === "round") {
          part.rectRadius = inch(Math.min(Math.min(element.w, element.h) * 0.18, 24) * scale);
        }
        if (element.label) {
          part.text = textOf(element.label, inkOf(element.size ?? "m", element.tone, "center"), true);
        }
        parts.push(part);
        break;
      }
      case "text": {
        const ink = inkOf(element.size ?? "m", element.tone, ALIGN[element.align ?? "start"]);
        parts.push({
          name,
          shape: "rect",
          ...boxed(element.x, element.y, element.w, element.h),
          ...turn,
          fill: paint(element, element.fill, "none"),
          line: stroke(element, "none"),
          text: textOf(element.text, ink, false),
        });
        break;
      }
      case "path":
      case "line":
      case "connector": {
        const d = pathDataOf(block, element);
        const outline = d
          ? outlineOf(d, element.kind === "path" ? (element.fill ?? "none") !== "none" : false)
          : null;
        if (!outline) break;
        const ends = element.kind === "path" ? undefined : element;
        if (ends && (ends.start === "bar" || ends.end === "bar")) barEnds = true;
        const frame = boxed(outline.box.x, outline.box.y, outline.box.w, outline.box.h);
        parts.push({
          name,
          shape: "custGeom",
          ...frame,
          fill: element.kind === "path" ? paint(element, element.fill, "none") : null,
          line: stroke(element, "text", ends),
          points: outline.points.map((point) => placed(point, outline.box, scale)),
        });
        if (element.kind !== "path" && element.label) {
          // The label, on a card of the slide's color at the middle of the route, as the page draws it.
          const at = labelPointOf(block, element);
          if (at) {
            const w = Math.min(320, element.label.length * 14 + 32);
            const h = 44;
            parts.push({
              name: `${name} label`,
              shape: "roundRect",
              ...boxed(at[0] - w / 2, at[1] - h / 2, w, h),
              fill: paint(element, "bg", "bg"),
              line: null,
              text: textOf(element.label, inkOf("s", undefined, "center"), true),
            });
          }
        }
        break;
      }
    }
  }
  if (barEnds)
    left.push(`"${block.id}": a line's bar end has no PowerPoint form, so that end is drawn plain.`);
  if (block.elements.some((element) => element.kind === "connector" && !held.has(element.id))) {
    left.push(`"${block.id}": its connectors are lines here, and do not follow their shapes when they move.`);
  }
  if (block.elements.some((element) => element.group !== undefined && !held.has(element.id))) {
    left.push(`"${block.id}": its groups are not kept, so each element moves on its own.`);
  }
  return {
    frame: {
      x: sx(0),
      y: sy(0),
      w: inch(view.w * scale),
      h: inch(view.h * scale),
    },
    parts,
    left,
  };
}

const round = (value: number) => Math.round(value * 100) / 100;

/** A point of the outline, from drawing units to inches from the outline's corner. */
function placed(point: RawPoint, box: { x: number; y: number }, scale: number): OutlinePoint {
  const ix = (x: number) => inch((x - box.x) * scale);
  const iy = (y: number) => inch((y - box.y) * scale);
  if ("close" in point) return { close: true };
  if (point.cubic) {
    const [[x1, y1], [x2, y2]] = point.cubic;
    return {
      x: ix(point.x),
      y: iy(point.y),
      curve: { type: "cubic", x1: ix(x1), y1: iy(y1), x2: ix(x2), y2: iy(y2) },
    };
  }
  if (point.quadratic) {
    const [x1, y1] = point.quadratic;
    return { x: ix(point.x), y: iy(point.y), curve: { type: "quadratic", x1: ix(x1), y1: iy(y1) } };
  }
  return point.moveTo ? { x: ix(point.x), y: iy(point.y), moveTo: true } : { x: ix(point.x), y: iy(point.y) };
}

type RawPoint =
  | { x: number; y: number; moveTo?: boolean; cubic?: [Point, Point]; quadratic?: Point }
  | { close: true };

/**
 * Path data as the points of a custom outline, in drawing units, and the box they lie in. An open path is closed only
 * when it is filled, as SVG fills it.
 */
export function outlineOf(
  d: string,
  filled: boolean,
): { points: RawPoint[]; box: { x: number; y: number; w: number; h: number } } | null {
  const segments = parsePath(d);
  if (typeof segments === "string" || segments.length === 0) return null;
  const points: RawPoint[] = [];
  const all: Point[] = [];
  let open = false;
  for (const segment of segments) {
    all.push(...segment.points);
    switch (segment.cmd) {
      case "M":
        segment.points.forEach((p, i) => {
          points.push(i === 0 ? { x: p[0], y: p[1], moveTo: true } : { x: p[0], y: p[1] });
        });
        open = true;
        break;
      case "L":
        for (const p of segment.points) points.push({ x: p[0], y: p[1] });
        break;
      case "Q":
        for (let i = 0; i + 1 < segment.points.length; i += 2) {
          const c = segment.points[i] as Point;
          const p = segment.points[i + 1] as Point;
          points.push({ x: p[0], y: p[1], quadratic: c });
        }
        break;
      case "C":
        for (let i = 0; i + 2 < segment.points.length; i += 3) {
          const c1 = segment.points[i] as Point;
          const c2 = segment.points[i + 1] as Point;
          const p = segment.points[i + 2] as Point;
          points.push({ x: p[0], y: p[1], cubic: [c1, c2] });
        }
        break;
      case "Z":
        points.push({ close: true });
        open = false;
        break;
    }
  }
  if (filled && open) points.push({ close: true });
  if (all.length === 0) return null;
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { points, box: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y } };
}
