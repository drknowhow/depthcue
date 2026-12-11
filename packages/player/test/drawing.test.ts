// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { renderReading } from "../src/reading.ts";
import { renderScene } from "../src/scene.ts";
import { sceneWith } from "./helpers.ts";

const ctx = { assetBase: "." };

const drawing = {
  id: "flow",
  type: "drawing",
  alt: "Plan, then build",
  elements: [
    {
      id: "plan",
      kind: "shape",
      shape: "round",
      x: 100,
      y: 300,
      w: 300,
      h: 160,
      label: "Plan",
      fill: "surface",
    },
    {
      id: "build",
      kind: "shape",
      shape: "ellipse",
      x: 900,
      y: 300,
      w: 300,
      h: 160,
      label: "**Build**",
      rotate: 10,
    },
    { id: "go", kind: "connector", from: { id: "plan" }, to: { id: "build" }, end: "arrow", label: "then" },
    { id: "note", kind: "text", x: 100, y: 600, w: 600, h: 120, text: "Two steps", tone: "muted" },
    { id: "scrawl", kind: "path", d: "M10 10 L200 90", stroke: "action", dash: "dash" },
  ],
};

const scene = (overrides: Record<string, unknown> = {}) =>
  sceneWith({ schemaVersion: "0.8", blocks: [{ ...drawing, ...overrides }] });

const svgOf = (section: HTMLElement) => section.querySelector("svg.dc-draw") as SVGSVGElement;
const el = (section: HTMLElement, id: string) =>
  section.querySelector(`g.dc-el[data-el='${id}']`) as SVGGElement;

describe("a drawing block", () => {
  it("is an SVG in its own units, scaled without stretching, named by its alt", () => {
    const section = renderScene(scene(), ctx);
    const figure = section.querySelector<HTMLElement>("figure.dc-drawing");
    expect(figure?.getAttribute("role")).toBe("img");
    expect(figure?.getAttribute("aria-label")).toBe("Plan, then build");
    const svg = svgOf(section);
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.getAttribute("viewBox")).toBe("0 0 1600 900");
    expect(svg.getAttribute("preserveAspectRatio")).toBe("xMidYMid meet");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps no room in its region when pinned, as it lies over the slide", () => {
    const section = renderScene(scene({ frame: { x: 0, y: 0, w: 100, h: 100 } }), ctx);
    expect(section.querySelector(".dc-ghost")).toBeNull();
    expect(section.querySelectorAll("figure.dc-drawing")).toHaveLength(1);
    expect(section.querySelector(".dc-pins figure.dc-drawing")).not.toBeNull();
  });

  it("uses a view it is given", () => {
    expect(svgOf(renderScene(scene({ view: { w: 800, h: 800 } }), ctx)).getAttribute("viewBox")).toBe(
      "0 0 800 800",
    );
  });

  it("draws each element as a group carrying its id, in paint order", () => {
    const ids = [...svgOf(renderScene(scene(), ctx)).querySelectorAll("g.dc-el")].map((g) =>
      g.getAttribute("data-el"),
    );
    expect(ids).toEqual(["plan", "build", "go", "note", "scrawl"]);
  });

  it("paints with the deck's colors by name, so a new palette recolors it", () => {
    const section = renderScene(scene(), ctx);
    const outline = el(section, "plan").querySelector("path");
    expect(outline?.getAttribute("fill")).toBe("var(--dc-surface)");
    expect(outline?.getAttribute("stroke")).toBe("var(--dc-text)");
    const scrawl = el(section, "scrawl").querySelector("path");
    expect(scrawl?.getAttribute("stroke")).toBe("var(--dc-action)");
    expect(scrawl?.getAttribute("fill")).toBe("none");
    expect(scrawl?.getAttribute("stroke-dasharray")).toBe("6 4");
  });

  it("writes labels and text as real text, with markup, never as parsed HTML", () => {
    const section = renderScene(scene(), ctx);
    expect(el(section, "build").querySelector("strong")?.textContent).toBe("Build");
    expect(el(section, "note").textContent).toBe("Two steps");
    expect(el(section, "note").querySelector(".dc-draw-text")?.getAttribute("data-tone")).toBe("muted");
    const evil = renderScene(
      sceneWith({
        schemaVersion: "0.8",
        blocks: [
          { ...drawing, elements: [{ ...drawing.elements[3], text: "<img src=x onerror=alert(1)>" }] },
        ],
      }),
      ctx,
    );
    expect(evil.querySelector("img")).toBeNull();
    expect(el(evil, "note").textContent).toContain("<img");
  });

  it("routes a connector between its shapes, with an arrowhead at its end and its label at the middle", () => {
    const section = renderScene(scene(), ctx);
    const [line, head] = [...el(section, "go").querySelectorAll("path")];
    expect(line?.getAttribute("d")).toMatch(/^M400 380 /);
    expect(line?.getAttribute("fill")).toBe("none");
    // The arrowhead is a drawn shape with its point on the end, not a marker found by id.
    expect(head?.getAttribute("d")).toMatch(/^M900 380 L/);
    expect(head?.getAttribute("fill")).toBe("var(--dc-text)");
    expect(section.querySelector("marker, [id]")).toBeNull();
    expect(el(section, "go").textContent).toBe("then");
  });

  it("turns a rotated element about its centre", () => {
    const inner = el(renderScene(scene(), ctx), "build").firstElementChild;
    expect(inner?.getAttribute("transform")).toBe("rotate(10 1050 380)");
  });

  it("is presentation only when it is decorative", () => {
    const figure = renderScene(scene({ decorative: true, alt: undefined }), ctx).querySelector(
      "figure.dc-drawing",
    );
    expect(figure?.hasAttribute("role")).toBe(false);
    expect(figure?.hasAttribute("aria-label")).toBe(false);
  });
});

describe("a drawing built up step by step", () => {
  it("gates each element a step names, as it gates a block", () => {
    const section = renderScene(
      sceneWith({
        schemaVersion: "0.8",
        blocks: [drawing],
        steps: [{ id: "s1", reveal: ["build", "go"] }],
      }),
      ctx,
    );
    expect(el(section, "plan").hasAttribute("data-gated")).toBe(false);
    expect(el(section, "build").dataset.revealed).toBe("false");
    expect(el(section, "go").dataset.revealed).toBe("false");
  });

  it("names its elements apart from blocks, so a click inside a drawing still finds the drawing", () => {
    const section = renderScene(scene(), ctx);
    expect(el(section, "plan").closest("[data-id]")?.getAttribute("data-id")).toBe("flow");
  });
});

describe("pinned blocks and their order", () => {
  const box = (id: string, z?: number) => ({
    id,
    type: "text",
    role: "body",
    text: id,
    frame: { x: 10, y: 10, w: 30, h: 30, ...(z === undefined ? {} : { z }) },
  });

  it("are drawn in order of z, then as written", () => {
    const section = renderScene(
      sceneWith({ schemaVersion: "0.8", blocks: [box("aa", 2), box("bb"), box("cc", 1), box("dd")] }),
      ctx,
    );
    const ids = [...(section.querySelector(".dc-pins")?.children ?? [])].map(
      (n) => (n as HTMLElement).dataset.id,
    );
    expect(ids).toEqual(["bb", "dd", "cc", "aa"]);
  });

  it("go under the page's content when z is below 0", () => {
    const section = renderScene(sceneWith({ schemaVersion: "0.8", blocks: [box("aa", -1), box("bb")] }), ctx);
    const back = section.querySelector(".dc-pins-back");
    expect([...(back?.children ?? [])].map((n) => (n as HTMLElement).dataset.id)).toEqual(["aa"]);
    expect([...section.children].indexOf(back as Element)).toBeLessThan(
      [...section.children].indexOf(section.querySelector(".dc-pins") as Element),
    );
  });
});

describe("a drawing in the reading view", () => {
  it("gives its alt and its words in order", () => {
    const deck = { schemaVersion: "0.1", id: "d", title: "D", scenes: ["test-scene"] };
    const page = renderReading(deck as never, [scene()], ctx);
    const figure = page.querySelector("figure.dc-drawing-reading");
    expect(figure?.querySelector("figcaption")?.textContent).toBe("Plan, then build");
    expect([...(figure?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "Plan",
      "Build",
      "then",
      "Two steps",
    ]);
  });
});
