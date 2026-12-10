// An SVG turned into a drawing's elements: shapes, lines, paths and text in the deck's palette, with what could not be
// carried over named.
import { checkScene, type DrawingElement, PRESETS, parsePath } from "@depthcue/core";
import { describe, expect, it } from "vitest";
import { svgToDrawing } from "../src/svg-drawing.ts";

const colors = PRESETS.paper;
const svg = (body: string, attrs = 'viewBox="0 0 400 200"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const convert = (text: string, taken?: Set<string>) => {
  const result = svgToDrawing(text, { colors, prefix: "art", ...(taken ? { taken } : {}) });
  if (!result.ok) throw new Error(result.message);
  return result;
};
const kinds = (elements: DrawingElement[]) => elements.map((element) => element.kind);

describe("svgToDrawing", () => {
  it("turns boxes, circles, lines and paths into elements in the deck's colors", () => {
    const result = convert(
      svg(
        '<rect x="10" y="10" width="100" height="50" rx="8" fill="#FBF9F4" stroke="#14161B" stroke-width="2"/>' +
          '<circle cx="300" cy="100" r="40" fill="#C73A18"/>' +
          '<line x1="10" y1="150" x2="390" y2="150" stroke="#4B505B" stroke-dasharray="6 4"/>' +
          '<path d="M10 190 h50 v-20 q10 -10 20 0 t20 0 c5 5 10 5 15 0 s10 -5 15 0 a10 10 0 0 1 20 0 z" fill="none" stroke="#2B55E6"/>',
      ),
    );
    expect(result.view).toEqual({ w: 400, h: 200 });
    expect(kinds(result.elements)).toEqual(["shape", "shape", "line", "path"]);
    expect(result.elements[0]).toMatchObject({
      shape: "round",
      x: 10,
      y: 10,
      w: 100,
      h: 50,
      fill: "surface",
      stroke: "text",
    });
    expect(result.elements[1]).toMatchObject({
      shape: "ellipse",
      x: 260,
      y: 60,
      w: 80,
      h: 80,
      fill: "action",
    });
    expect(result.elements[2]).toMatchObject({
      points: [
        [10, 150],
        [390, 150],
      ],
      stroke: "muted",
      dash: "dash",
    });
    const path = result.elements[3] as Extract<DrawingElement, { kind: "path" }>;
    expect(path).toMatchObject({ fill: "none", stroke: "evidence" });
    expect(path.d).toMatch(/^M10 190 L60 190 L60 170 Q/);
    expect(typeof parsePath(path.d)).not.toBe("string");
    expect(result.skipped).toEqual([]);
  });

  it("applies transforms, keeping a turned box a shape and making a skewed one a path", () => {
    const result = convert(
      svg(
        '<g transform="translate(100 50)"><rect width="40" height="20" transform="rotate(30 20 10)" fill="#000"/></g>' +
          '<rect x="200" width="40" height="20" transform="skewX(20)" fill="#000"/>',
      ),
    );
    expect(result.elements[0]).toMatchObject({
      kind: "shape",
      x: 100,
      y: 50,
      w: 40,
      h: 20,
      rotate: 30,
      fill: "text",
    });
    expect(result.elements[1]?.kind).toBe("path");
  });

  it("makes text inside a box the box's label, and keeps text elsewhere as text", () => {
    const result = convert(
      svg(
        '<rect x="20" y="20" width="160" height="60" fill="none" stroke="#000"/>' +
          '<text x="100" y="58" text-anchor="middle" font-size="28">Orders</text>' +
          '<text x="20" y="160" font-size="22" fill="#4B505B">A <tspan>note</tspan></text>',
      ),
    );
    expect(kinds(result.elements)).toEqual(["shape", "text"]);
    expect(result.elements[0]).toMatchObject({ label: "Orders", size: "m" });
    expect(result.elements[1]).toMatchObject({ text: "A note", size: "s", tone: "muted" });
  });

  it("scales a large view down to what a drawing holds", () => {
    const result = convert(
      svg(
        '<rect x="0" y="0" width="8000" height="100" stroke="#000" fill="none"/>',
        'viewBox="0 0 8000 4000"',
      ),
    );
    expect(result.view).toEqual({ w: 4000, h: 2000 });
    expect(result.elements[0]).toMatchObject({ w: 4000, h: 50 });
  });

  it("names what it could not convert, and drops a background rectangle", () => {
    const result = convert(
      svg(
        '<rect width="400" height="200" fill="#F5F2EA"/>' +
          '<defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs>' +
          '<rect x="10" y="10" width="50" height="50" fill="url(#g)"/>' +
          '<image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>' +
          '<rect x="100" y="10" width="50" height="50" filter="url(#blur)" fill="#000"/>',
      ),
    );
    expect(result.elements).toHaveLength(2);
    for (const note of [/background rectangle/, /gradient/, /picture/, /filter/])
      expect(result.skipped.join("; ")).toMatch(note);
  });

  it("avoids ids the scene already uses and stops at the element limit", () => {
    const many = Array.from(
      { length: 210 },
      (_, i) => `<rect x="${i}" y="0" width="1" height="1" fill="#000"/>`,
    ).join("");
    const result = convert(svg(many), new Set(["art-1", "art-2"]));
    expect(result.elements).toHaveLength(200);
    expect(result.elements[0]?.id).toBe("art-3");
    expect(result.skipped.join()).toContain("10 more elements");
  });

  it("refuses script and markup that is not XML", () => {
    for (const bad of [
      svg('<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>'),
      svg('<rect onclick="alert(1)" width="5" height="5"/>'),
      "<svg><rect></svg>",
    ]) {
      expect(svgToDrawing(bad, { colors, prefix: "art" }).ok).toBe(false);
    }
  });

  it("gives elements a scene accepts", () => {
    const result = convert(
      svg(
        '<rect x="390" y="190" width="40" height="40" fill="#000"/>' +
          '<ellipse cx="50" cy="50" rx="30" ry="10" transform="rotate(45 50 50)" fill="#2B55E6"/>' +
          '<polygon points="10,10 60,10 35,40" fill="#C73A18"/>' +
          '<polyline points="0,0 20,20 40,0" stroke="#000" fill="none"/>' +
          '<text x="5" y="195">Edge</text>',
      ),
    );
    const scene = {
      schemaVersion: "0.8",
      id: "drawn",
      title: "Drawn",
      layout: "text-media",
      blocks: [
        {
          id: "art",
          type: "drawing",
          alt: "Shapes.",
          view: result.view,
          elements: result.elements,
          frame: { x: 5, y: 5, w: 90, h: 90 },
        },
      ],
    };
    const errors = checkScene(scene as never, "scenes/drawn.json").filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });
});
