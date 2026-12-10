/**
 * Drawing for agents: one place that turns a diagram an agent describes into the operations that put it on a slide.
 * Both `deck_draw` and `depthcue draw` call it, so the two cannot differ. A graph spec is laid out by core's
 * `layoutGraph`; an SVG is converted into native elements, and what could not be converted is said by name. Nothing
 * here writes: the caller applies the operations with the deck's revision, or hands them back for review.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ASSET_PATTERN,
  type Block,
  type Doc,
  type DrawingElement,
  elementIdsOf,
  type GraphSpec,
  layoutGraph,
  type Op,
  styleOf,
} from "@depthcue/core";
import { MAX_ASSET_BYTES } from "./images.ts";
import { svgToDrawing } from "./svg-drawing.ts";

/** Where a new drawing goes when the agent names no frame: the slide below a heading, inside the safe margin. */
export const DRAWING_FRAME = { x: 5, y: 22, w: 90, h: 72 } as const;

export interface DrawRequest {
  scene: string;
  /** The drawing's id: a new block, or a drawing already in the scene, whose elements are replaced. */
  block: string;
  graph?: GraphSpec;
  /** SVG markup to convert. */
  svg?: string;
  /** An SVG already in the deck's assets, such as assets/flow-1a2b3c4d.svg, to convert. */
  asset?: string;
  /** What the drawing shows, for a person who cannot see it. Needed for a new drawing. */
  alt?: string;
  frame?: { x: number; y: number; w: number; h: number };
  /** A new drawing goes after this block; null puts it first, and leaving it out puts it last. */
  after?: string | null;
}

export type DrawPlan =
  | { ok: true; ops: Op[]; elements: number; view: { w: number; h: number }; skipped: string[] }
  | { ok: false; message: string };

const fail = (message: string): DrawPlan => ({ ok: false, message });

/** The SVG text the request names, read from the deck's assets when it names one there. */
function svgText(folder: string, request: DrawRequest): string | { error: string } {
  if (request.svg !== undefined) return request.svg;
  const asset = request.asset ?? "";
  if (!new RegExp(ASSET_PATTERN).test(asset) || !asset.toLowerCase().endsWith(".svg")) {
    return { error: `"${asset}" is not an SVG in the deck's assets; write it as assets/<name>.svg.` };
  }
  const path = join(folder, asset);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile()) return { error: `${asset} is not a file in the deck.` };
  if (info.size > MAX_ASSET_BYTES) return { error: `${asset} is larger than the deck takes.` };
  return readFileSync(path, "utf8");
}

/**
 * The operations that draw what `request` describes: `block.add` for a new drawing, or `block.set` of its view and
 * elements for one that is there. Ids already used elsewhere in the scene are avoided for converted elements; a graph's
 * node ids are the agent's own, and the deck refuses a clash when the operations are applied.
 */
export function planDrawing(doc: Doc, folder: string, request: DrawRequest): DrawPlan {
  const given = [request.graph, request.svg, request.asset].filter((part) => part !== undefined).length;
  if (given !== 1) return fail("Give exactly one of `graph`, `svg` or `asset`.");
  const scene = doc.scenes[request.scene];
  if (!scene) return fail(`There is no scene "${request.scene}". Scenes are: ${doc.deck.scenes.join(", ")}.`);
  const existing = scene.blocks.find((block) => block.id === request.block);
  if (existing && existing.type !== "drawing") {
    return fail(`"${request.block}" is a ${existing.type} block, not a drawing. Name a new id or a drawing.`);
  }
  if (!existing && !request.alt) {
    return fail("A new drawing needs `alt`: one sentence on what it shows, for a person who cannot see it.");
  }
  // The drawing's own elements are about to be replaced, so their ids are free again.
  const own = new Set(existing?.type === "drawing" ? existing.elements.map((element) => element.id) : []);
  const taken = new Set(
    [...scene.blocks.map((block) => block.id), ...elementIdsOf(scene).map((entry) => entry.id)].filter(
      (id) => !own.has(id) && id !== request.block,
    ),
  );
  taken.add(request.block);

  let view: { w: number; h: number };
  let elements: DrawingElement[];
  let skipped: string[] = [];
  if (request.graph) {
    const laid = layoutGraph({ prefix: `${request.block}-link-`, ...request.graph });
    view = laid.view;
    elements = laid.elements;
  } else {
    const text = svgText(folder, request);
    if (typeof text !== "string") return fail(text.error);
    const converted = svgToDrawing(text, {
      colors: styleOf(doc.deck, doc.brand).colors,
      prefix: request.block,
      taken,
    });
    if (!converted.ok) return fail(converted.message);
    ({ view, elements, skipped } = converted);
    if (elements.length === 0)
      return fail(`Nothing in the SVG could be drawn: ${skipped.join("; ") || "it is empty"}.`);
  }

  const ops: Op[] = existing
    ? [{ op: "block.set", scene: request.scene, id: request.block, set: { view, elements } } as unknown as Op]
    : [
        {
          op: "block.add",
          scene: request.scene,
          block: {
            id: request.block,
            type: "drawing",
            alt: request.alt,
            view,
            elements,
            frame: request.frame ?? DRAWING_FRAME,
          } as unknown as Block,
          ...(request.after === undefined ? {} : { after: request.after }),
        },
      ];
  return { ok: true, ops, elements: elements.length, view, skipped };
}
