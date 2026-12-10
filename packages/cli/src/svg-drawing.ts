/**
 * An SVG turned into a drawing's native elements, so that a person can select, move and restyle what an agent or a
 * file brought in. Rectangles, circles and ellipses become shapes; lines and short polylines become lines; polygons and
 * paths become paths in the absolute M, L, C, Q and Z a drawing keeps (arcs as cubics, transforms applied); text
 * becomes text, or the label of the shape it sits in. Every color becomes the nearest color of the deck's palette.
 * What cannot be carried over (gradients, filters, masks, pictures, references) is named in `skipped`, never dropped
 * silently. The file is screened as a brand's SVG is before anything is read from it.
 */
import {
  DRAWING_LIMITS,
  type DrawingElement,
  ID_PATTERN,
  PALETTE_COLORS,
  type TEXT_SIZES,
} from "@depthcue/core";
import { svgProblem } from "./brand-import/svg.ts";
import { parseXml, type XmlNode } from "./brand-import/xml.ts";

export interface SvgToDrawingOptions {
  /** The deck's colors by role, as `styleOf(deck, brand).colors` gives them. */
  colors: Readonly<Record<string, string>>;
  /** Put before every element id, such as the drawing's own id. */
  prefix: string;
  /** Ids already used in the scene, which no element may take. */
  taken?: ReadonlySet<string>;
}

export type SvgToDrawing =
  | { ok: true; view: { w: number; h: number }; elements: DrawingElement[]; skipped: string[] }
  | { ok: false; message: string };

type Matrix = [number, number, number, number, number, number];
type Point = [number, number];
type Rgb = [number, number, number];
type Role = (typeof PALETTE_COLORS)[number];
type Paint = Role | "none";

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const MAX_NODES = 5000;
const FONT_SIZES: ReadonlyArray<[(typeof TEXT_SIZES)[number], number]> = [
  ["s", 22],
  ["m", 28],
  ["l", 36],
  ["xl", 48],
];
const NAMED: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  orange: "#ffa500",
  yellow: "#ffff00",
  navy: "#000080",
  teal: "#008080",
  purple: "#800080",
  maroon: "#800000",
};
/** Elements that hold definitions or words for a reader, not things to draw. */
const QUIET = new Set(["defs", "title", "desc", "metadata", "style", "symbol", "marker"]);
const DEFINITIONS = new Set(["lineargradient", "radialgradient", "pattern", "clippath", "mask", "filter"]);

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Matrix, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const numbers = (text: string): number[] =>
  (text.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? []).map(Number);

/** An SVG `transform` attribute as one matrix. Unknown parts are left out. */
function parseTransform(text: string | undefined): Matrix {
  let out = IDENTITY;
  for (const [, name = "", args = ""] of (text ?? "").matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const [p = 0, q, r] = numbers(args);
    let m: Matrix = IDENTITY;
    if (name === "matrix") {
      const all = numbers(args);
      if (all.length === 6) m = all as Matrix;
    } else if (name === "translate") m = [1, 0, 0, 1, p, q ?? 0];
    else if (name === "scale") m = [p, 0, 0, q ?? p, 0, 0];
    else if (name === "rotate") {
      const a = (p * Math.PI) / 180;
      const turn: Matrix = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
      m =
        q === undefined
          ? turn
          : multiply(multiply([1, 0, 0, 1, q, r ?? 0], turn), [1, 0, 0, 1, -q, -(r ?? 0)]);
    } else if (name === "skewX") m = [1, 0, Math.tan((p * Math.PI) / 180), 1, 0, 0];
    else if (name === "skewY") m = [1, Math.tan((p * Math.PI) / 180), 0, 1, 0, 0];
    out = multiply(out, m);
  }
  return out;
}

function parseColor(text: string): Rgb | "none" | undefined {
  const value = text.trim().toLowerCase();
  if (value === "none" || value === "transparent") return "none";
  const hex = (NAMED[value] ?? value).match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const digits = hex[1] as string;
    const full = digits.length === 3 ? [...digits].map((c) => c + c).join("") : digits;
    return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as Rgb;
  }
  const rgb = value.match(/^rgba?\(([^)]*)\)$/);
  if (rgb) {
    const parts = (rgb[1] as string).split(/[\s,/]+/).filter(Boolean);
    const channel = (part = "0") =>
      part.endsWith("%") ? (Number.parseFloat(part) * 255) / 100 : Number.parseFloat(part);
    return [channel(parts[0]), channel(parts[1]), channel(parts[2])];
  }
  return undefined;
}

/** The SVG's styling of one element: its attributes, with its `style` declarations over them. */
function ownStyle(node: XmlNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of [
    "fill",
    "stroke",
    "stroke-width",
    "stroke-dasharray",
    "opacity",
    "font-size",
    "text-anchor",
    "display",
    "visibility",
    "color",
    "filter",
    "mask",
    "clip-path",
  ]) {
    const value = node.attrs[name];
    if (value !== undefined) out[name] = value;
  }
  for (const declaration of (node.attrs.style ?? "").split(";")) {
    const at = declaration.indexOf(":");
    if (at > 0) out[declaration.slice(0, at).trim().toLowerCase()] = declaration.slice(at + 1).trim();
  }
  return out;
}

const INHERITED = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "font-size",
  "text-anchor",
  "color",
  "visibility",
];

// ---- Path data: the whole SVG grammar, written out as absolute M, L, C, Q and Z. -----------------------------------

type Segment =
  | { op: "M" | "L"; to: Point }
  | { op: "C"; c1: Point; c2: Point; to: Point }
  | { op: "Q"; c: Point; to: Point }
  | { op: "Z" };

/** Arc to cubics, after the SVG implementation notes (F.6). */
function arcToCubics(
  from: Point,
  rx: number,
  ry: number,
  angle: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): Segment[] {
  if (rx === 0 || ry === 0) return [{ op: "L", to }];
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  let rxa = Math.abs(rx);
  let rya = Math.abs(ry);
  const lambda = (x1 * x1) / (rxa * rxa) + (y1 * y1) / (rya * rya);
  if (lambda > 1) {
    rxa *= Math.sqrt(lambda);
    rya *= Math.sqrt(lambda);
  }
  const num = rxa * rxa * rya * rya - rxa * rxa * y1 * y1 - rya * rya * x1 * x1;
  const den = rxa * rxa * y1 * y1 + rya * rya * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (k * rxa * y1) / rya;
  const cy1 = (-k * rya * x1) / rxa;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const angleOf = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta = angleOf(1, 0, (x1 - cx1) / rxa, (y1 - cy1) / rya);
  let delta = angleOf((x1 - cx1) / rxa, (y1 - cy1) / rya, (-x1 - cx1) / rxa, (-y1 - cy1) / rya);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)));
  const step = delta / parts;
  const t = (4 / 3) * Math.tan(step / 4);
  const at = (a: number): Point => [
    cx + rxa * Math.cos(a) * cos - rya * Math.sin(a) * sin,
    cy + rxa * Math.cos(a) * sin + rya * Math.sin(a) * cos,
  ];
  const slope = (a: number): Point => [
    -rxa * Math.sin(a) * cos - rya * Math.cos(a) * sin,
    -rxa * Math.sin(a) * sin + rya * Math.cos(a) * cos,
  ];
  const out: Segment[] = [];
  for (let i = 0; i < parts; i++) {
    const a1 = theta + i * step;
    const a2 = a1 + step;
    const p1 = at(a1);
    const p2 = i === parts - 1 ? to : at(a2);
    const d1 = slope(a1);
    const d2 = slope(a2);
    out.push({
      op: "C",
      c1: [p1[0] + t * d1[0], p1[1] + t * d1[1]],
      c2: [p2[0] - t * d2[0], p2[1] - t * d2[1]],
      to: p2,
    });
  }
  return out;
}

/** Path data in absolute segments, or a reason it cannot be read. */
function parsePathData(d: string): Segment[] | string {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? [];
  const out: Segment[] = [];
  let at = 0;
  let command = "";
  let current: Point = [0, 0];
  let start: Point = [0, 0];
  let lastCubic: Point | undefined;
  let lastQuad: Point | undefined;
  const isCommand = (token: string | undefined) => token !== undefined && /^[a-zA-Z]$/.test(token);
  const next = (): number => {
    const token = tokens[at++];
    if (token === undefined || isCommand(token)) throw new Error("a command is missing its numbers");
    return Number(token);
  };
  // An arc's two flags may be written together with no space ("a5 5 0 01 10 10"), which the tokenizer reads as one number.
  const flag = (): boolean => {
    const token = tokens[at] ?? "";
    if (token === "0" || token === "1") {
      at++;
      return token === "1";
    }
    if (/^[01]/.test(token)) {
      tokens[at] = token.slice(1);
      return token[0] === "1";
    }
    throw new Error("an arc flag is not 0 or 1");
  };
  try {
    while (at < tokens.length) {
      if (isCommand(tokens[at])) command = tokens[at++] as string;
      else if (command === "") return "starts without a command";
      const relative = command === command.toLowerCase();
      const base: Point = relative ? current : [0, 0];
      const point = (): Point => {
        const x = next();
        return [base[0] + x, base[1] + next()];
      };
      const upper = command.toUpperCase();
      let cubic: Point | undefined;
      let quad: Point | undefined;
      if (upper === "Z") {
        out.push({ op: "Z" });
        current = start;
      } else if (upper === "M") {
        current = start = point();
        out.push({ op: "M", to: current });
        command = relative ? "l" : "L";
      } else if (upper === "L") {
        current = point();
        out.push({ op: "L", to: current });
      } else if (upper === "H") {
        current = [base[0] + next(), current[1]];
        out.push({ op: "L", to: current });
      } else if (upper === "V") {
        current = [current[0], (relative ? current[1] : 0) + next()];
        out.push({ op: "L", to: current });
      } else if (upper === "C" || upper === "S") {
        const c1: Point =
          upper === "C"
            ? point()
            : lastCubic
              ? [2 * current[0] - lastCubic[0], 2 * current[1] - lastCubic[1]]
              : current;
        const c2 = point();
        current = point();
        out.push({ op: "C", c1, c2, to: current });
        cubic = c2;
      } else if (upper === "Q" || upper === "T") {
        const c: Point =
          upper === "Q"
            ? point()
            : lastQuad
              ? [2 * current[0] - lastQuad[0], 2 * current[1] - lastQuad[1]]
              : current;
        current = point();
        out.push({ op: "Q", c, to: current });
        quad = c;
      } else if (upper === "A") {
        const rx = next();
        const ry = next();
        const angle = next();
        const large = flag();
        const sweep = flag();
        const to = point();
        out.push(...arcToCubics(current, rx, ry, angle, large, sweep, to));
        current = to;
      } else return `has the unknown command "${command}"`;
      lastCubic = cubic;
      lastQuad = quad;
      if (upper === "Z" && at < tokens.length && !isCommand(tokens[at])) return "has numbers after Z";
    }
  } catch (error) {
    return `has ${(error as Error).message}`;
  }
  return out;
}

// ---- The conversion. -------------------------------------------------------------------------------------------

interface Context {
  matrix: Matrix;
  style: Record<string, string>;
  opacity: number;
}

export function svgToDrawing(svg: string, options: SvgToDrawingOptions): SvgToDrawing {
  const problem = svgProblem(svg);
  if (problem) return { ok: false, message: `The SVG has ${problem}, so nothing was converted.` };
  let root: XmlNode;
  try {
    root = parseXml(svg, { keepAttributes: true, maxNodes: MAX_NODES });
  } catch {
    return { ok: false, message: "The SVG could not be read as XML." };
  }

  // The drawing's view: the SVG's viewBox, else its width and height, scaled into what a drawing may be.
  const box = numbers(root.attrs.viewBox ?? root.attrs.viewbox ?? "");
  const [minX, minY, width, height] =
    box.length === 4 && (box[2] as number) > 0 && (box[3] as number) > 0
      ? (box as [number, number, number, number])
      : [0, 0, numbers(root.attrs.width ?? "")[0] ?? 1600, numbers(root.attrs.height ?? "")[0] ?? 900];
  if (!(width > 0 && height > 0)) return { ok: false, message: "The SVG has no size: give it a viewBox." };
  const k = Math.min(
    DRAWING_LIMITS.view / Math.max(width, height),
    Math.max(1, 100 / Math.min(width, height)),
  );
  const view = { w: Math.round(width * k), h: Math.round(height * k) };
  const rootMatrix: Matrix = [k, 0, 0, k, -minX * k, -minY * k];

  // The palette, as colors to measure against. A palette color the converter cannot read is left out of the choice.
  const palette = PALETTE_COLORS.flatMap((role) => {
    const rgb = parseColor(options.colors[role] ?? "");
    return rgb && rgb !== "none" ? [{ role, rgb }] : [];
  });
  const nearest = (rgb: Rgb, among: readonly Role[] = PALETTE_COLORS): Role => {
    let best: Role = "text";
    let distance = Number.POSITIVE_INFINITY;
    for (const entry of palette) {
      if (!among.includes(entry.role)) continue;
      const d = entry.rgb.reduce((sum, value, i) => sum + (value - (rgb[i] as number)) ** 2, 0);
      if (d < distance) {
        distance = d;
        best = entry.role;
      }
    }
    return best;
  };

  const skipped: string[] = [];
  const skip = (what: string) => {
    if (!skipped.includes(what)) skipped.push(what);
  };
  const paint = (
    value: string | undefined,
    fallback: string,
    style: Record<string, string>,
    what: string,
  ): Paint => {
    const text = (value ?? fallback).trim();
    if (/^url\(/i.test(text)) {
      skip(`a gradient or pattern on ${what}, drawn in one flat color`);
      return "surface";
    }
    const color = parseColor(text === "currentColor" ? (style.color ?? "#000") : text);
    if (color === undefined) {
      skip(`the color "${text.slice(0, 40)}", drawn in the text color`);
      return "text";
    }
    return color === "none" ? "none" : nearest(color);
  };

  const elements: DrawingElement[] = [];
  const used = new Set(options.taken ?? []);
  const idPattern = new RegExp(ID_PATTERN);
  const stem = (
    options.prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^[^a-z]+/, "") || "el"
  ).slice(0, 48);
  let counter = 0;
  const nextId = (): string => {
    for (;;) {
      counter++;
      const id = `${stem}-${counter}`;
      if (!used.has(id) && idPattern.test(id)) {
        used.add(id);
        return id;
      }
    }
  };
  let overflow = 0;
  const add = (element: Omit<DrawingElement, "id">): void => {
    if (elements.length >= DRAWING_LIMITS.elements) {
      overflow++;
      return;
    }
    elements.push({ id: nextId(), ...element } as DrawingElement);
  };

  const round = (value: number) => Math.round(value * 10) / 10;
  const clampX = (value: number) => round(Math.min(view.w, Math.max(0, value)));
  const clampY = (value: number) => round(Math.min(view.h, Math.max(0, value)));
  const clampPoint = ([x, y]: Point): [number, number] => [clampX(x), clampY(y)];
  /** How much a matrix scales lengths, on average. */
  const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

  /** The look every element shares: its colors, stroke, dashes and opacity. */
  const look = (context: Context, what: string, filled: boolean) => {
    const { style } = context;
    const out: Record<string, unknown> = {};
    out.fill = filled ? paint(style.fill, "#000", style, what) : "none";
    out.stroke = paint(style.stroke, "none", style, what);
    if (out.stroke !== "none") {
      const w = (numbers(style["stroke-width"] ?? "1")[0] ?? 1) * scaleOf(context.matrix);
      out.width = Math.min(24, Math.max(0.5, round(w)));
      const dashes = numbers(style["stroke-dasharray"] ?? "");
      if (dashes.length > 0 && dashes.some((n) => n > 0)) {
        out.dash =
          (dashes[0] as number) * scaleOf(context.matrix) <= (out.width as number) * 1.5 ? "dot" : "dash";
      }
    }
    if (context.opacity < 0.999) out.opacity = Math.max(0.05, round(context.opacity * 100) / 100);
    for (const effect of ["filter", "mask", "clip-path"]) {
      if (style[effect] && style[effect] !== "none") skip(`a ${effect} on ${what}, left out`);
    }
    return out;
  };

  /** A box under a matrix as a shape when the matrix only moves, scales and turns it; undefined for a skew. */
  const placed = (m: Matrix, x: number, y: number, w: number, h: number) => {
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]);
    if (Math.abs(m[0] * m[2] + m[1] * m[3]) > 1e-6 * sx * sy || m[0] * m[3] - m[1] * m[2] <= 0)
      return undefined;
    const [cx, cy] = apply(m, [x + w / 2, y + h / 2]);
    const bw = Math.min(view.w, Math.max(1, w * sx));
    const bh = Math.min(view.h, Math.max(1, h * sy));
    const angle = round((Math.atan2(m[1], m[0]) * 180) / Math.PI);
    return {
      x: clampX(Math.min(view.w - bw, cx - bw / 2)),
      y: clampY(Math.min(view.h - bh, cy - bh / 2)),
      w: round(bw),
      h: round(bh),
      ...(Math.abs(angle) >= 0.1 ? { rotate: angle } : {}),
    };
  };

  /** Segments under a matrix as path data, or undefined when it is past what a drawing keeps. */
  const pathData = (segments: Segment[], m: Matrix): string | undefined => {
    const parts: string[] = [];
    let points = 0;
    const p = (point: Point) => {
      points++;
      return clampPoint(apply(m, point)).join(" ");
    };
    for (const segment of segments) {
      if (segment.op === "Z") parts.push("Z");
      else if (segment.op === "C") parts.push(`C${p(segment.c1)} ${p(segment.c2)} ${p(segment.to)}`);
      else if (segment.op === "Q") parts.push(`Q${p(segment.c)} ${p(segment.to)}`);
      else parts.push(`${segment.op}${p(segment.to)}`);
    }
    const d = parts.join(" ");
    return points <= DRAWING_LIMITS.pathPoints && d.length <= DRAWING_LIMITS.path ? d : undefined;
  };
  const addPath = (segments: Segment[], context: Context, what: string, filled: boolean) => {
    if (segments.length < 2) return;
    const d = pathData(segments, context.matrix);
    if (d === undefined) {
      skip(`${what}, which has more points than a drawing keeps`);
      return;
    }
    add({ kind: "path", d, ...look(context, what, filled) } as Omit<DrawingElement, "id">);
  };
  const ellipseSegments = (cx: number, cy: number, rx: number, ry: number): Segment[] => {
    const start: Point = [cx + rx, cy];
    return [
      { op: "M", to: start },
      ...arcToCubics(start, rx, ry, 0, false, true, [cx - rx, cy]),
      ...arcToCubics([cx - rx, cy], rx, ry, 0, false, true, start),
      { op: "Z" },
    ];
  };
  const polySegments = (points: number[], closed: boolean): Segment[] => {
    const out: Segment[] = [];
    for (let i = 0; i + 1 < points.length; i += 2) {
      out.push({ op: i === 0 ? "M" : "L", to: [points[i] as number, points[i + 1] as number] });
    }
    if (closed) out.push({ op: "Z" });
    return out;
  };
  const textOf = (node: XmlNode): string =>
    [node.text, ...node.children.map(textOf)].join(" ").replace(/\s+/g, " ").trim();

  const visit = (node: XmlNode, parent: Context): void => {
    const name = node.name.toLowerCase();
    if (QUIET.has(name)) return;
    if (DEFINITIONS.has(name)) return;
    const own = ownStyle(node);
    if (own.display === "none" || own.visibility === "hidden") return;
    const inherited = Object.fromEntries(
      Object.entries(parent.style).filter(([key]) => INHERITED.includes(key)),
    );
    const style = { ...inherited, ...own };
    const opacity = parent.opacity * Math.min(1, Math.max(0, numbers(own.opacity ?? "1")[0] ?? 1));
    const matrix = multiply(parent.matrix, parseTransform(node.attrs.transform));
    const context: Context = { matrix, style, opacity };
    const n = (attr: string, fallback = 0) => numbers(node.attrs[attr] ?? "")[0] ?? fallback;
    const what = `<${name}>`;

    if (name === "svg" || name === "g" || name === "a" || name === "switch") {
      const inner =
        name === "svg" && node !== root
          ? { ...context, matrix: multiply(matrix, [1, 0, 0, 1, n("x"), n("y")]) }
          : context;
      for (const child of node.children) visit(child, inner);
      return;
    }
    if (name === "rect" || name === "circle" || name === "ellipse") {
      const [x, y, w, h] =
        name === "rect"
          ? [n("x"), n("y"), n("width"), n("height")]
          : [
              n("cx") - (name === "circle" ? n("r") : n("rx")),
              n("cy") - (name === "circle" ? n("r") : n("ry")),
              2 * (name === "circle" ? n("r") : n("rx")),
              2 * (name === "circle" ? n("r") : n("ry")),
            ];
      if (!(w > 0 && h > 0)) return;
      const shape = name === "rect" ? (n("rx") > 0 || n("ry") > 0 ? "round" : "rect") : "ellipse";
      const at = placed(matrix, x, y, w, h);
      if (!at) {
        const segments =
          name === "rect"
            ? polySegments([x, y, x + w, y, x + w, y + h, x, y + h], true)
            : ellipseSegments(x + w / 2, y + h / 2, w / 2, h / 2);
        addPath(segments, context, what, true);
        return;
      }
      add({ kind: "shape", shape, ...at, ...look(context, what, true) } as Omit<DrawingElement, "id">);
      return;
    }
    if (name === "line" || name === "polyline") {
      const points =
        name === "line" ? [n("x1"), n("y1"), n("x2"), n("y2")] : numbers(node.attrs.points ?? "");
      if (points.length < 4) return;
      if (points.length / 2 > DRAWING_LIMITS.points) {
        addPath(polySegments(points, false), context, what, false);
        return;
      }
      const placedPoints: [number, number][] = [];
      for (let i = 0; i + 1 < points.length; i += 2) {
        placedPoints.push(clampPoint(apply(matrix, [points[i] as number, points[i + 1] as number])));
      }
      const { fill: _, ...rest } = look(context, what, false);
      add({
        kind: "line",
        points: placedPoints,
        ...rest,
        stroke: rest.stroke === "none" ? "text" : rest.stroke,
      } as Omit<DrawingElement, "id">);
      return;
    }
    if (name === "polygon") {
      addPath(polySegments(numbers(node.attrs.points ?? ""), true), context, what, true);
      return;
    }
    if (name === "path") {
      const segments = parsePathData(node.attrs.d ?? "");
      if (typeof segments === "string") {
        skip(`a <path> whose data ${segments}`);
        return;
      }
      addPath(segments, context, what, true);
      return;
    }
    if (name === "text") {
      const text = textOf(node).slice(0, DRAWING_LIMITS.text);
      if (text === "") return;
      const first = node.children.find((child) => child.name.toLowerCase() === "tspan");
      const x = node.attrs.x !== undefined ? n("x") : first ? (numbers(first.attrs.x ?? "")[0] ?? 0) : 0;
      const y = node.attrs.y !== undefined ? n("y") : first ? (numbers(first.attrs.y ?? "")[0] ?? 0) : 0;
      const fontSize = (numbers(style["font-size"] ?? "16")[0] ?? 16) * scaleOf(matrix);
      const [size] = FONT_SIZES.reduce((best, entry) =>
        Math.abs(entry[1] - fontSize) < Math.abs(best[1] - fontSize) ? entry : best,
      );
      const [px, py] = apply(matrix, [x, y]);
      const w = Math.min(view.w, Math.max(40, text.length * fontSize * 0.58 + fontSize));
      const h = Math.min(view.h, fontSize * 1.6);
      const anchor = style["text-anchor"] ?? "start";
      const left = anchor === "middle" ? px - w / 2 : anchor === "end" ? px - w : px - fontSize * 0.5;
      const fill = paint(style.fill, "#000", style, what);
      const tone = fill === "muted" || fill === "action" || fill === "evidence" ? fill : undefined;
      add({
        kind: "text",
        x: clampX(Math.min(view.w - w, left)),
        y: clampY(Math.min(view.h - h, py - fontSize * 1.15)),
        w: round(w),
        h: round(h),
        text,
        size,
        ...(anchor === "middle" ? { align: "center" } : anchor === "end" ? { align: "end" } : {}),
        ...(tone ? { tone } : {}),
        ...(opacity < 0.999 ? { opacity: Math.max(0.05, round(opacity * 100) / 100) } : {}),
      } as Omit<DrawingElement, "id">);
      return;
    }
    if (name === "image") skip("an embedded picture, left out (add it as an image block)");
    else if (name === "use") skip("a <use> reference, left out");
    else skip(`a <${name}> element, left out`);
  };

  visit(root, { matrix: rootMatrix, style: {}, opacity: 1 });

  // A rectangle over the whole drawing in the page's own color is a background; the slide shows its own instead.
  const first = elements[0];
  if (
    first?.kind === "shape" &&
    first.shape === "rect" &&
    first.w >= view.w - 1 &&
    first.h >= view.h - 1 &&
    (first.fill === "bg" || first.fill === "surface") &&
    (first.stroke ?? "none") === "none"
  ) {
    elements.shift();
    skip("the background rectangle, since the slide shows its own background");
  }

  // Text that sits inside a box with no label becomes the box's label, so the two move and restyle as one.
  const merged: DrawingElement[] = [];
  for (const element of elements) {
    if (element.kind === "text") {
      const cx = element.x + element.w / 2;
      const cy = element.y + element.h / 2;
      const host = [...merged]
        .reverse()
        .find(
          (shape): shape is Extract<DrawingElement, { kind: "shape" }> =>
            shape.kind === "shape" &&
            shape.label === undefined &&
            shape.rotate === undefined &&
            element.text.length <= DRAWING_LIMITS.label &&
            cx > shape.x &&
            cx < shape.x + shape.w &&
            cy > shape.y &&
            cy < shape.y + shape.h,
        );
      if (host) {
        host.label = element.text;
        if (element.size) host.size = element.size;
        if (element.tone) host.tone = element.tone;
        continue;
      }
    }
    merged.push(element);
  }
  if (overflow > 0) skip(`${overflow} more elements past the ${DRAWING_LIMITS.elements} a drawing holds`);
  return { ok: true, view, elements: merged, skipped };
}
