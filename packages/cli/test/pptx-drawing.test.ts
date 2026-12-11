import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DrawingBlock, styleOf } from "@depthcue/core";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDeck } from "../src/deck-api.ts";
import { buildPresentation } from "../src/pptx/build.ts";
import { drawingShapes, outlineOf } from "../src/pptx/drawing.ts";
import { describeShape } from "../src/pptx/master.ts";
import type { Ink, Item, SlideMeasure } from "../src/pptx/measure.ts";
import { finishPackage } from "../src/pptx/package.ts";

/**
 * A drawing in a PowerPoint file: each element a native shape a person can keep editing, placed where the page drew it.
 * The measurements are made up, so each thing can be checked without a browser.
 */

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "depthcue-pptx-drawing-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const INK: Ink = {
  family: "Inter",
  px: 28,
  weight: 400,
  italic: false,
  color: "222222",
  align: "left",
  lineHeight: 35,
  natural: 34,
  spacing: 0,
  caps: false,
};

const COLORS = {
  bg: "FFFFFF",
  surface: "F2F2EE",
  line: "D0D0C8",
  text: "222222",
  muted: "6B6B6B",
  action: "1F4FD1",
  evidence: "C2410C",
};

/** A drawing whose 1600 by 900 view lands at (100, 50) on the slide, at half size: 800 by 450 pixels. */
const measured = (
  over: Partial<Extract<Item, { kind: "drawing" }>> = {},
): Extract<Item, { kind: "drawing" }> => ({
  kind: "drawing",
  id: "the-drawing",
  origin: { x: 100, y: 50 },
  scale: 0.5,
  colors: COLORS,
  ink: INK,
  ...over,
});

const DRAWING: DrawingBlock = {
  id: "the-drawing",
  type: "drawing",
  alt: "Plan flows into build, which flows into ship.",
  elements: [
    {
      id: "plan-box",
      kind: "shape",
      shape: "round",
      x: 100,
      y: 100,
      w: 400,
      h: 200,
      label: "Plan",
      fill: "action",
      stroke: "line",
      width: 4,
      group: "steps-group",
    },
    {
      id: "build-box",
      kind: "shape",
      shape: "ellipse",
      x: 1000,
      y: 100,
      w: 400,
      h: 200,
      label: "Build",
      rotate: 30,
    },
    {
      id: "plan-to-build",
      kind: "connector",
      from: { id: "plan-box" },
      to: { id: "build-box" },
      end: "arrow",
      label: "then",
    },
    {
      id: "ship-line",
      kind: "line",
      points: [
        [100, 600],
        [700, 600],
      ],
      start: "dot",
      end: "bar",
      dash: "dash",
      opacity: 0.5,
    },
    {
      id: "ship-note",
      kind: "text",
      x: 800,
      y: 500,
      w: 600,
      h: 200,
      text: "Ship *on Friday*",
      align: "end",
      tone: "muted",
      size: "l",
    },
    { id: "scribble", kind: "path", d: "M100 800 C200 700 300 900 400 800", stroke: "evidence" },
    { id: "tank", kind: "shape", shape: "cylinder", x: 1400, y: 600, w: 150, h: 250, group: "steps-group" },
  ],
};

describe("drawingShapes", () => {
  it("gives each element a shape of its own, in inches on the slide, from the drawing's units", () => {
    const { parts, frame } = drawingShapes(DRAWING, measured());
    // The view is 800 by 450 pixels at (100, 50): 96 pixels to the inch.
    expect(frame).toEqual({ x: 100 / 96, y: 50 / 96, w: 800 / 96, h: 450 / 96 });
    const plan = parts.find((part) => part.name === "the-drawing plan-box");
    expect(plan).toMatchObject({ shape: "roundRect", x: 150 / 96, y: 100 / 96, w: 200 / 96, h: 100 / 96 });
    expect(plan?.fill).toEqual({ color: COLORS.action });
    // A line is as wide on the slide as on the page, whatever the drawing's scale: 4 pixels are 3 points.
    expect(plan?.line).toEqual({ color: COLORS.line, width: 3 });
    expect(plan?.rectRadius).toBeCloseTo((24 * 0.5) / 96);
    expect(plan?.text).toMatchObject({ valign: "middle" });
    // Words scale with the drawing: the middle size, 28 units, is 14 pixels here.
    expect(plan?.text?.ink).toMatchObject({ px: 14, color: COLORS.text, align: "center" });
  });

  it("keeps a turn, a dash, ends and a see-through look", () => {
    const { parts } = drawingShapes(DRAWING, measured());
    expect(parts.find((part) => part.name === "the-drawing build-box")).toMatchObject({
      shape: "ellipse",
      rotate: 30,
    });
    const ship = parts.find((part) => part.name === "the-drawing ship-line");
    expect(ship?.shape).toBe("custGeom");
    expect(ship?.line).toEqual({
      color: COLORS.text,
      width: 1.5,
      transparency: 50,
      dashType: "dash",
      beginArrowType: "oval",
    });
    expect(parts.find((part) => part.name === "the-drawing tank")?.shape).toBe("can");
    // A note is OOXML's folded corner, which the writer misspells as "folderCorner".
    const folded: DrawingBlock = {
      ...DRAWING,
      elements: [{ id: "folded-note", kind: "shape", shape: "note", x: 0, y: 0, w: 100, h: 100 }],
    };
    expect(drawingShapes(folded, measured()).parts[0]?.shape).toBe("foldedCorner");
  });

  it("turns the other way as PowerPoint counts a turn, from 0 to 360 degrees", () => {
    const turned: DrawingBlock = {
      ...DRAWING,
      elements: [{ id: "tilted-box", kind: "shape", shape: "rect", x: 0, y: 0, w: 100, h: 100, rotate: -30 }],
    };
    expect(drawingShapes(turned, measured()).parts[0]?.rotate).toBe(330);
  });

  it("sets a text element's words in its size, tone and alignment, at the top of its box", () => {
    const { parts } = drawingShapes(DRAWING, measured());
    const note = parts.find((part) => part.name === "the-drawing ship-note");
    expect(note).toMatchObject({ shape: "rect", fill: null, line: null });
    expect(note?.text).toMatchObject({ valign: "top", ink: { px: 18, color: COLORS.muted, align: "right" } });
  });

  it("draws a connector from side to side, with its label on a card of the slide's color", () => {
    const { parts, left } = drawingShapes(DRAWING, measured());
    const link = parts.find((part) => part.name === "the-drawing plan-to-build");
    expect(link?.shape).toBe("custGeom");
    expect(link?.line?.endArrowType).toBe("triangle");
    // From the right side of the plan box (500, 200) to the left side of the build box (1000, 200).
    expect(link).toMatchObject({ x: (100 + 250) / 96, y: (50 + 100) / 96, w: 250 / 96 });
    const label = parts.find((part) => part.name === "the-drawing plan-to-build label");
    expect(label).toMatchObject({ shape: "roundRect", fill: { color: COLORS.bg }, line: null });
    expect(left).toEqual([
      `"the-drawing": a line's bar end has no PowerPoint form, so that end is drawn plain.`,
      `"the-drawing": its connectors are lines here, and do not follow their shapes when they move.`,
      `"the-drawing": its groups are not kept, so each element moves on its own.`,
    ]);
  });

  it("turns path data into a custom outline, closing a filled one", () => {
    const outline = outlineOf("M0 0 L100 0 Q150 50 100 100 C50 150 0 100 0 50", true);
    expect(outline?.box).toEqual({ x: 0, y: 0, w: 150, h: 150 });
    expect(outline?.points).toEqual([
      { x: 0, y: 0, moveTo: true },
      { x: 100, y: 0 },
      { x: 100, y: 100, quadratic: [150, 50] },
      {
        x: 0,
        y: 50,
        cubic: [
          [50, 150],
          [0, 100],
        ],
      },
      { close: true },
    ]);
    expect(outlineOf("M0 0 L10 10", false)?.points.at(-1)).toEqual({ x: 10, y: 10 });
  });

  it("leaves out what a build step holds back", () => {
    const { parts, left } = drawingShapes(DRAWING, measured({ hidden: ["plan-to-build", "ship-line"] }));
    expect(parts.map((part) => part.name)).not.toContain("the-drawing plan-to-build");
    expect(parts.map((part) => part.name)).not.toContain("the-drawing ship-line");
    expect(left.join(" ")).not.toContain("connectors");
    expect(left.join(" ")).not.toContain("bar end");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The whole file.
// ---------------------------------------------------------------------------------------------------------------------

const SCENE = {
  schemaVersion: "0.8",
  id: "diagram-scene",
  title: "How it ships",
  layout: "title",
  blocks: [{ ...DRAWING, frame: { x: 5, y: 5, w: 60, h: 60 } }],
};

async function exported(scene: object, measure: SlideMeasure) {
  const deck = join(root, "deck");
  mkdirSync(join(deck, "scenes"), { recursive: true });
  writeFileSync(
    join(deck, "deck.json"),
    JSON.stringify({
      schemaVersion: "0.8",
      id: "drawings",
      title: "Drawings",
      language: "en",
      theme: "paper",
      scenes: ["diagram-scene"],
    }),
  );
  writeFileSync(join(deck, "scenes", "diagram-scene.json"), JSON.stringify(scene));
  const opened = openDeck(deck);
  if (!opened.ok) throw new Error(`the deck is not valid: ${JSON.stringify(opened.diagnostics)}`);
  const { doc } = opened;
  const built = await buildPresentation({
    deck: doc.deck,
    style: styleOf(doc.deck),
    scenes: doc.deck.scenes.map((id) => doc.scenes[id]).filter((s) => s !== undefined),
    measures: [measure],
    folder: deck,
    out: join(root, "out.pptx"),
    notes: false,
    numberText: (value) => String(value),
  });
  const bytes = await finishPackage(built.raw, { headers: built.headers });
  const zip = await JSZip.loadAsync(bytes);
  let slide = (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
  for (const [shape, text] of Object.entries(built.alts[0] ?? {})) slide = describeShape(slide, shape, text);
  return { built, slide };
}

const measureOf = (items: Item[]): SlideMeasure => ({
  slide: { w: 1280, h: 720 },
  beyond: { right: 0, bottom: 0 },
  fonts: { display: "Inter", body: "Inter", mono: "IBM Plex Mono" },
  tones: { text: COLORS.text, muted: COLORS.muted, action: COLORS.action, evidence: COLORS.evidence },
  link: COLORS.action,
  items,
});

/** Each shape on the slide by its name: its XML from `<p:sp>` to `</p:sp>`. */
const shapesOf = (slide: string): Map<string, string> =>
  new Map(
    [...slide.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/g)].map((match) => [
      /name="([^"]*)"/.exec(match[0])?.[1] ?? "",
      match[0],
    ]),
  );

describe("a drawing in the PowerPoint file", () => {
  it("is native shapes with their words, not a picture, and its alt text is kept", async () => {
    const { slide, built } = await exported(SCENE, measureOf([measured()]));
    expect(slide).not.toContain("<p:pic>");
    const shapes = shapesOf(slide);
    expect(shapes.get("the-drawing")).toContain('descr="Plan flows into build, which flows into ship."');
    expect(shapes.get("the-drawing plan-box")).toContain('prst="roundRect"');
    expect(shapes.get("the-drawing plan-box")).toContain("<a:t>Plan</a:t>");
    expect(shapes.get("the-drawing plan-box")).toContain(`<a:srgbClr val="${COLORS.action}"`);
    expect(shapes.get("the-drawing build-box")).toContain('prst="ellipse"');
    expect(shapes.get("the-drawing build-box")).toMatch(/<a:xfrm rot="1800000"/);
    expect(shapes.get("the-drawing plan-to-build")).toContain("<a:custGeom>");
    expect(shapes.get("the-drawing plan-to-build")).toContain('<a:tailEnd type="triangle"/>');
    expect(shapes.get("the-drawing plan-to-build label")).toContain("<a:t>then</a:t>");
    expect(shapes.get("the-drawing scribble")).toContain("<a:cubicBezTo>");
    expect(shapes.get("the-drawing ship-line")).toContain('<a:prstDash val="dash"/>');
    expect(shapes.get("the-drawing ship-note")).toContain("<a:t>on Friday</a:t>");
    expect(shapes.get("the-drawing ship-note")).toContain('algn="r"');
    expect(shapes.get("the-drawing tank")).toContain('prst="can"');
    // Paint order is the drawing's: the first element lies under the last.
    const order = [...shapes.keys()];
    expect(order.indexOf("the-drawing plan-box")).toBeLessThan(order.indexOf("the-drawing tank"));
    expect(order.indexOf("the-drawing")).toBe(0);
    const report = built.slides[0]?.left ?? [];
    expect(report).not.toContain(`"the-drawing" is not on the slide: the player did not draw it.`);
    expect(report).toContain(`"the-drawing": its groups are not kept, so each element moves on its own.`);
  });

  it("has no alt text shape when it is decorative", async () => {
    const { alt: _alt, ...rest } = DRAWING;
    const scene = { ...SCENE, blocks: [{ ...rest, decorative: true, frame: { x: 5, y: 5, w: 60, h: 60 } }] };
    const { slide } = await exported(scene, measureOf([measured()]));
    expect(shapesOf(slide).has("the-drawing")).toBe(false);
    expect(shapesOf(slide).has("the-drawing plan-box")).toBe(true);
  });
});
