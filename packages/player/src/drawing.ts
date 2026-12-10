import {
  type DrawingBlock,
  type DrawingElement,
  labelPointOf,
  parsePath,
  parseText,
  pathDataOf,
  viewOf,
} from "@depthcue/core";
import { h } from "./dom.ts";
import { renderFlow } from "./text.ts";

const SVG = "http://www.w3.org/2000/svg";
type SvgAttributes = Record<string, string | number | undefined>;

/** An SVG element, made without parsing markup, as `h` makes HTML ones. */
function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: SvgAttributes = {},
  ...children: (Node | null | undefined | false)[]
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes))
    if (value !== undefined) element.setAttribute(name, String(value));
  for (const child of children) if (child) element.append(child);
  return element;
}

/** Text sizes in the drawing's own units: a drawing's words scale with it, as a picture's would. */
export const DRAWING_TEXT = { s: 22, m: 28, l: 36, xl: 48 } as const;

const paint = (color: string | undefined, fallback: string): string => {
  const role = color ?? fallback;
  return role === "none" ? "none" : `var(--dc-${role})`;
};
const DASHES = { solid: undefined, dash: "6 4", dot: "1 3" } as const;

/** The outline of a shape element as path data, in drawing units. */
export function outlineOf(shape: Extract<DrawingElement, { kind: "shape" }>): string {
  const { x, y, w, h: ht } = shape;
  const r = Math.min(w, ht);
  switch (shape.shape) {
    case "round": {
      const k = Math.min(r * 0.18, 24);
      return `M${x + k} ${y} H${x + w - k} Q${x + w} ${y} ${x + w} ${y + k} V${y + ht - k} Q${x + w} ${y + ht} ${x + w - k} ${y + ht} H${x + k} Q${x} ${y + ht} ${x} ${y + ht - k} V${y + k} Q${x} ${y} ${x + k} ${y} Z`;
    }
    case "ellipse": {
      const rx = w / 2;
      const ry = ht / 2;
      return `M${x} ${y + ry} A${rx} ${ry} 0 1 0 ${x + w} ${y + ry} A${rx} ${ry} 0 1 0 ${x} ${y + ry} Z`;
    }
    case "diamond":
      return `M${x + w / 2} ${y} L${x + w} ${y + ht / 2} L${x + w / 2} ${y + ht} L${x} ${y + ht / 2} Z`;
    case "triangle":
      return `M${x + w / 2} ${y} L${x + w} ${y + ht} L${x} ${y + ht} Z`;
    case "hexagon": {
      const k = Math.min(w / 4, ht / 2);
      return `M${x + k} ${y} H${x + w - k} L${x + w} ${y + ht / 2} L${x + w - k} ${y + ht} H${x + k} L${x} ${y + ht / 2} Z`;
    }
    case "cylinder": {
      const ry = Math.min(ht / 6, 30);
      return `M${x} ${y + ry} A${w / 2} ${ry} 0 0 1 ${x + w} ${y + ry} V${y + ht - ry} A${w / 2} ${ry} 0 0 1 ${x} ${y + ht - ry} Z M${x} ${y + ry} A${w / 2} ${ry} 0 0 0 ${x + w} ${y + ry}`;
    }
    case "note": {
      const k = Math.min(r * 0.2, 28);
      return `M${x} ${y} H${x + w - k} L${x + w} ${y + k} V${y + ht} H${x} Z M${x + w - k} ${y} V${y + k} H${x + w}`;
    }
    default:
      return `M${x} ${y} H${x + w} V${y + ht} H${x} Z`;
  }
}

type Point = readonly [number, number];

/**
 * Where a path starts and ends, and the way it points there: the tangent of its first and last segments. Lines end
 * in drawn shapes rather than SVG markers, because a marker is found by id, and the presenter's small copies of a slide
 * drop every id.
 */
function tipsOf(d: string): { start: [Point, Point]; end: [Point, Point] } | undefined {
  const segments = parsePath(d);
  if (typeof segments === "string") return undefined;
  const points = segments.flatMap((segment) => segment.points);
  const first = points[0];
  const second = points.find((p) => p[0] !== first?.[0] || p[1] !== first?.[1]);
  const last = points.at(-1);
  const before = [...points].reverse().find((p) => p[0] !== last?.[0] || p[1] !== last?.[1]);
  if (!first || !second || !last || !before) return undefined;
  return { start: [first, second], end: [last, before] };
}

/** An end of a line: an arrowhead, a dot or a bar at `tip`, turned away from `from`, sized by the line's width. */
function endShape(
  kind: "arrow" | "dot" | "bar",
  tip: Point,
  from: Point,
  width: number,
  color: string,
): SVGElement {
  const fill = paint(color, "text");
  if (kind === "dot") return s("circle", { cx: tip[0], cy: tip[1], r: 1.5 * width + 2, fill });
  const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
  const ux = (tip[0] - from[0]) / length;
  const uy = (tip[1] - from[1]) / length;
  const half = 2.5 * width + 3;
  if (kind === "bar") {
    return s("path", {
      d: `M${tip[0] - uy * half} ${tip[1] + ux * half} L${tip[0] + uy * half} ${tip[1] - ux * half}`,
      stroke: fill,
      "stroke-width": width,
      "stroke-linecap": "round",
    });
  }
  const back = 4 * width + 6;
  const bx = tip[0] - ux * back;
  const by = tip[1] - uy * back;
  return s("path", {
    d: `M${tip[0]} ${tip[1]} L${bx - uy * half} ${by + ux * half} L${bx + uy * half} ${by - ux * half} Z`,
    fill,
  });
}

/** Markup text as HTML inside the drawing, so it wraps, takes the deck's fonts and is real, selectable text. */
function textBox(
  box: { x: number; y: number; w: number; h: number },
  text: string,
  look: {
    size?: keyof typeof DRAWING_TEXT | undefined;
    tone?: string | undefined;
    align?: string | undefined;
  },
  centered: boolean,
): SVGForeignObjectElement {
  const body = h(
    "div",
    {
      class: "dc-draw-text",
      "data-tone": look.tone,
      "data-align": look.align ?? (centered ? "center" : undefined),
      "data-centered": centered ? "" : undefined,
      "--fs": DRAWING_TEXT[look.size ?? "m"],
    },
    ...renderFlow(parseText(text, { lists: !centered })),
  );
  return s("foreignObject", { x: box.x, y: box.y, width: box.w, height: box.h }, body);
}

type Line = Extract<DrawingElement, { kind: "line" | "connector" }>;

/** One element as an SVG group carrying its id, so a reveal step and the editor find it as they find a block. */
function renderElement(drawing: DrawingBlock, element: DrawingElement): SVGGElement {
  const look: SvgAttributes = {
    stroke: paint(element.stroke, element.kind === "text" ? "none" : "text"),
    "stroke-width": element.width ?? 2,
    "stroke-dasharray": DASHES[element.dash ?? "solid"],
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
    "vector-effect": "non-scaling-stroke",
  };
  const parts: (Node | null)[] = [];
  switch (element.kind) {
    case "shape":
      parts.push(s("path", { d: outlineOf(element), fill: paint(element.fill, "surface"), ...look }));
      if (element.label)
        parts.push(textBox(element, element.label, { size: element.size, tone: element.tone }, true));
      break;
    case "text":
      if (element.fill && element.fill !== "none")
        parts.push(
          s("rect", {
            x: element.x,
            y: element.y,
            width: element.w,
            height: element.h,
            fill: paint(element.fill, "none"),
            ...look,
          }),
        );
      parts.push(textBox(element, element.text, element, false));
      break;
    case "path":
      parts.push(s("path", { d: element.d, fill: paint(element.fill, "none"), ...look }));
      break;
    default: {
      const d = pathDataOf(drawing, element);
      if (!d) break;
      const color = element.stroke && element.stroke !== "none" ? element.stroke : "text";
      parts.push(s("path", { d, fill: "none", ...look }));
      const tips = tipsOf(d);
      for (const at of ["start", "end"] as const) {
        const kind = element[at];
        if (!kind || kind === "none" || !tips) continue;
        const [tip, from] = tips[at];
        parts.push(endShape(kind, tip, from, element.width ?? 2, color));
      }
      parts.push(labelOf(drawing, element));
    }
  }
  const box = element.kind === "shape" || element.kind === "text" ? element : undefined;
  // The turn goes on an inner group, so the outer one is free for the stylesheet to fade in when a step reveals it.
  const turn =
    element.rotate && box ? `rotate(${element.rotate} ${box.x + box.w / 2} ${box.y + box.h / 2})` : undefined;
  return s(
    "g",
    { class: "dc-el", "data-el": element.id, "data-kind": element.kind, opacity: element.opacity },
    turn ? s("g", { transform: turn }, ...parts) : null,
    ...(turn ? [] : parts),
  );
}

/** A line's label, on a card of the slide's color at the middle of its route. */
function labelOf(drawing: DrawingBlock, element: Line): Node | null {
  if (!element.label) return null;
  const at = labelPointOf(drawing, element);
  if (!at) return null;
  const w = Math.min(320, element.label.length * 14 + 32);
  const ht = 44;
  const box = { x: at[0] - w / 2, y: at[1] - ht / 2, w, h: ht };
  const fo = textBox(box, element.label, { size: "s" }, true);
  fo.firstElementChild?.classList.add("dc-draw-label");
  return fo;
}

/**
 * A drawing block's picture: an SVG in the drawing's own units, scaled into the block's box without stretching. It is
 * built from the block's data with the DOM, never from markup, so nothing in a deck can run or load. Colors are the
 * deck's palette by name, so a new palette or brand recolors it. Each element is a group with `data-id`, gated like a
 * block when a reveal step names it.
 */
export function renderDrawing(block: DrawingBlock, gated: ReadonlySet<string>): HTMLElement {
  const view = viewOf(block);
  const groups = block.elements.map((element) => {
    const g = renderElement(block, element);
    if (gated.has(element.id)) {
      g.dataset.gated = "";
      g.dataset.revealed = "false";
    }
    return g;
  });
  const svg = s(
    "svg",
    {
      class: "dc-draw",
      viewBox: `0 0 ${view.w} ${view.h}`,
      preserveAspectRatio: "xMidYMid meet",
      "aria-hidden": "true",
      focusable: "false",
    },
    ...groups,
  );
  return h(
    "figure",
    {
      class: "dc-figure dc-drawing",
      role: block.decorative ? undefined : "img",
      "aria-label": block.decorative ? undefined : block.alt,
      "--vw": view.w,
      "--vh": view.h,
    },
    svg,
  );
}
