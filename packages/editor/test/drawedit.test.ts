// @vitest-environment happy-dom
import { type DrawingBlock, type DrawingElement, memoryDraftStore, type Scene } from "@depthcue/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Editor, mountEditor } from "../src/app.ts";
import {
  duplicateOps,
  ELEMENT_NUDGE,
  keptIn,
  moveOps,
  removeOps,
  resizedElement,
  withGroup,
} from "../src/drawedit.ts";
import { layered } from "../src/pin.ts";
import { type EditorStore, openStore } from "../src/store.ts";
import { FakeServer } from "./helpers.ts";

const box = (id: string, x: number, y: number, extra: Partial<DrawingElement> = {}): DrawingElement =>
  ({ id, kind: "shape", shape: "rect", x, y, w: 100, h: 50, ...extra }) as DrawingElement;
const drawingWith = (...elements: DrawingElement[]): DrawingBlock => ({
  id: "d",
  type: "drawing",
  alt: "A drawing",
  elements,
});

describe("the layer of a pinned block", () => {
  const scene = (z: Record<string, number | undefined>) => ({
    blocks: Object.entries(z).map(([id, layer]) => ({
      id,
      type: "text" as const,
      role: "body" as const,
      text: id,
      frame: { x: 0, y: 0, w: 10, h: 10, ...(layer === undefined ? {} : { z: layer }) },
    })),
  });

  it("goes one up or down, and 0 is left out of the frame", () => {
    expect(layered(scene({ a: undefined }), "a", "forward")?.z).toBe(1);
    expect(layered(scene({ a: 1 }), "a", "backward")).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });

  it("goes over or under every other pinned block", () => {
    expect(layered(scene({ a: 0, b: 3, c: -2 }), "a", "front")?.z).toBe(4);
    expect(layered(scene({ a: 0, b: 3, c: -2 }), "a", "back")?.z).toBe(-3);
    // Already on top: nothing to do.
    expect(layered(scene({ a: 5, b: 3 }), "a", "front")).toBeUndefined();
  });

  it("stops at the limit the format allows, and answers nothing for a block in its area", () => {
    expect(layered(scene({ a: 10 }), "a", "forward")).toBeUndefined();
    expect(layered(scene({ a: -10 }), "a", "back")).toBeUndefined();
    expect(
      layered({ blocks: [{ id: "a", type: "text", role: "body", text: "a" }] }, "a", "forward"),
    ).toBeUndefined();
  });
});

describe("the changes a gesture makes to a drawing", () => {
  it("resizes a box from a corner, with the opposite corner left where it was", () => {
    expect(resizedElement({ x: 100, y: 100, w: 200, h: 100 }, 0, "se", [50, 20])).toEqual({
      x: 100,
      y: 100,
      w: 250,
      h: 120,
    });
    expect(resizedElement({ x: 100, y: 100, w: 200, h: 100 }, 0, "nw", [50, 20])).toEqual({
      x: 150,
      y: 120,
      w: 150,
      h: 80,
    });
  });

  it("resizes a turned box along its own sides", () => {
    // Turned a quarter, the box's own right is the page's down: pulling the corner down widens it.
    const next = resizedElement({ x: 100, y: 100, w: 200, h: 100 }, 90, "se", [0, 40]);
    expect(next.w).toBe(240);
    expect(next.h).toBe(100);
  });

  it("never makes a box smaller than the smallest, however far the corner crosses", () => {
    const next = resizedElement({ x: 100, y: 100, w: 200, h: 100 }, 0, "se", [-500, -500]);
    expect(next).toEqual({ x: 100, y: 100, w: 10, h: 10 });
  });

  it("keeps a box inside the view", () => {
    expect(keptIn({ x: -20, y: 880, w: 100, h: 50 }, { w: 1600, h: 900 })).toEqual({
      x: 0,
      y: 850,
      w: 100,
      h: 50,
    });
  });

  it("moves what is chosen but not what is locked, and only as far as the view goes", () => {
    const drawing = drawingWith(box("a", 10, 10), box("b", 200, 10, { locked: true }));
    const ops = moveOps("s", drawing, ["a", "b"], -50, 30);
    expect(ops).toEqual([{ op: "element.set", scene: "s", block: "d", id: "a", set: { x: 0, y: 40 } }]);
  });

  it("does not name a connector whose end is going too, which the end's removal takes with it", () => {
    const link = { id: "l", kind: "connector", from: { id: "a" }, to: { id: "b" } } as DrawingElement;
    const drawing = drawingWith(box("a", 10, 10), box("b", 300, 10), link);
    expect(removeOps("s", drawing, ["a", "l"]).map((op) => (op as { id: string }).id)).toEqual(["a"]);
    expect(removeOps("s", drawing, ["l"]).map((op) => (op as { id: string }).id)).toEqual(["l"]);
  });

  it("copies a connector with its ends and joins it to the copies; a group becomes a new group", () => {
    const link = { id: "l", kind: "connector", from: { id: "a" }, to: { id: "b" } } as DrawingElement;
    const drawing = drawingWith(box("a", 10, 10, { group: "g" }), box("b", 300, 10, { group: "g" }), link);
    const scene = { id: "s", title: "S", layout: "single", blocks: [drawing] } as unknown as Scene;
    const copy = duplicateOps(scene, drawing, ["a", "b", "l"]);
    expect(copy.ids).toEqual(["a-copy", "b-copy", "l-copy"]);
    const added = copy.ops.map((op) => (op as { element: DrawingElement }).element);
    expect(added[0]).toMatchObject({ id: "a-copy", x: 30, y: 30, group: "g-copy" });
    expect(added[2]).toMatchObject({ from: { id: "a-copy" }, to: { id: "b-copy" } });
    // A connector whose ends stay behind is not copied.
    expect(duplicateOps(scene, drawing, ["a", "l"]).ids).toEqual(["a-copy"]);
  });

  it("chooses a whole group by one of its members", () => {
    const drawing = drawingWith(
      box("a", 0, 0, { group: "g" }),
      box("b", 0, 0),
      box("c", 0, 0, { group: "g" }),
    );
    expect(withGroup(drawing, "a")).toEqual(["a", "c"]);
    expect(withGroup(drawing, "b")).toEqual(["b"]);
  });
});

// ---- On the slide ------------------------------------------------------------------------------------------------

let host: HTMLElement;
let store: EditorStore;
let editor: Editor;
const SCENE = "method";

beforeEach(async () => {
  store = await openStore(new FakeServer(), () => memoryDraftStore());
  host = document.createElement("div");
  document.body.replaceChildren(host);
  editor = mountEditor(host, store);
  editor.select(SCENE);
});
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 2));
  editor.destroy();
  vi.restoreAllMocks();
});

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {},
  }) as DOMRect;

/**
 * There is no layout here. The slide is 1600 by 900 and the drawing's picture fills its frame, 10, 20, 80 by 70
 * percent: 1280 by 630 pixels at 160, 180. Its 1600 by 900 view is scaled by 0.7 to fit, so the view starts at 240,
 * 180, and a point of the view is at 240 + 0.7 x, 180 + 0.7 y.
 */
const laidOut = () =>
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("dc-draw")) return rect(160, 180, 1280, 630);
    if (this.classList.contains("dc-view") || this.classList.contains("dc-pins"))
      return rect(0, 0, 1600, 900);
    if (this.classList.contains("ed-canvas-host")) return rect(0, 0, 1600, 900);
    return rect(0, 0, 0, 0);
  });
const at = (x: number, y: number): [number, number] => [240 + 0.7 * x, 180 + 0.7 * y];

const pointer = (type: string, [x, y]: [number, number], init: MouseEventInit = {}) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, ...init });
const down = (node: Element, point: [number, number], init: MouseEventInit = {}) =>
  node.dispatchEvent(pointer("pointerdown", point, init));
const move = (point: [number, number], init: MouseEventInit = {}) =>
  window.dispatchEvent(pointer("pointermove", point, init));
const up = (point: [number, number]) => window.dispatchEvent(pointer("pointerup", point));
const key = (name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
};

const drawing = (): DrawingBlock | undefined => {
  const block = store.session.doc.scenes[SCENE]?.blocks.find((candidate) => candidate.type === "drawing");
  return block?.type === "drawing" ? block : undefined;
};
const element = (id: string) => drawing()?.elements.find((candidate) => candidate.id === id);
const figure = () => host.querySelector<HTMLElement>(".ed-frame .dc-drawing[data-id]") as HTMLElement;
const elementNode = (id: string) => figure().querySelector(`[data-el="${id}"] *`) as Element;
const chosenBoxes = () =>
  [...host.querySelectorAll<HTMLElement>("[data-el-box]")].map((node) => node.dataset.elBox);

/** Inserts a drawing from the quick bar, which opens it, and answers with the id of its box. */
const insert = () => {
  laidOut();
  (host.querySelector("[data-quick='drawing']") as HTMLElement).click();
  const first = drawing()?.elements[0];
  if (!first) throw new Error("the drawing should have a box");
  return first.id;
};
/** Adds a second box to the drawing, at 100, 100. */
const second = () => {
  const d = drawing() as DrawingBlock;
  const result = store.session.apply([
    { op: "element.add", scene: SCENE, block: d.id, element: box("method-two", 100, 100) },
  ]);
  if (!result.ok) throw new Error("the box should be added");
  return "method-two";
};

describe("a drawing on the slide", () => {
  it("is inserted from the quick bar pinned over the slide, with a box in it, and opened", () => {
    insert();
    const d = drawing();
    expect(d?.frame).toEqual({ x: 10, y: 20, w: 80, h: 70 });
    expect(d?.alt).toBe("A drawing");
    expect(d?.elements).toHaveLength(1);
    expect(figure().hasAttribute("data-drawing-open")).toBe(true);
    expect(editor.blockId).toBe(d?.id);
  });

  it("opens on a double-click and closes on Escape", () => {
    insert();
    key("Escape");
    expect(figure().hasAttribute("data-drawing-open")).toBe(false);
    figure().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(figure().hasAttribute("data-drawing-open")).toBe(true);
  });

  it("closes on a press on the slide outside it", () => {
    insert();
    const other = host.querySelector(".ed-frame [data-id='method-body']") as HTMLElement;
    other.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    expect(figure().hasAttribute("data-drawing-open")).toBe(false);
  });

  it("chooses an element pressed on, and moves it with the pointer as one undo step", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    expect(chosenBoxes()).toEqual([id]);
    move(at(750, 420));
    // The picture follows the pointer; the deck changes when it is let go.
    expect(element(id)).toMatchObject({ x: 600, y: 330 });
    move(at(800, 450));
    up(at(800, 450));
    expect(element(id)).toMatchObject({ x: 700, y: 380 });
    store.session.undo();
    expect(element(id)).toMatchObject({ x: 600, y: 330 });
  });

  it("keeps an element inside the drawing's view", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    move(at(-2000, -2000));
    up(at(-2000, -2000));
    expect(element(id)).toMatchObject({ x: 0, y: 0 });
  });

  it("adds an element to what is chosen with Shift, and moves both together", () => {
    const id = insert();
    const two = second();
    down(elementNode(id), at(700, 400));
    up(at(700, 400));
    down(elementNode(two), at(150, 120), { shiftKey: true });
    expect(chosenBoxes()).toEqual([id, two]);
    move(at(160, 120));
    up(at(160, 120));
    expect(element(id)).toMatchObject({ x: 610, y: 330 });
    expect(element(two)).toMatchObject({ x: 110, y: 100 });
  });

  it("chooses what lies wholly inside a box drawn on nothing", () => {
    const id = insert();
    const two = second();
    down(figure().querySelector("svg") as Element, at(50, 50));
    move(at(300, 300));
    expect(chosenBoxes()).toEqual([two]);
    move(at(1100, 700));
    up(at(1100, 700));
    expect(chosenBoxes()).toEqual([id, two]);
  });

  it("nudges what is chosen with the arrows, a run of them one undo step", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    up(at(700, 400));
    const event = key("ArrowRight");
    expect(event.defaultPrevented).toBe(true);
    key("ArrowRight");
    key("ArrowDown", { shiftKey: true });
    expect(element(id)).toMatchObject({ x: 600 + 2 * ELEMENT_NUDGE, y: 355 });
    store.session.undo();
    expect(element(id)).toMatchObject({ x: 600, y: 330 });
  });

  it("removes what is chosen with Delete, and leaves the drawing", () => {
    const id = insert();
    const two = second();
    down(elementNode(two), at(150, 120));
    up(at(150, 120));
    key("Delete");
    expect(drawing()?.elements.map((e) => e.id)).toEqual([id]);
    // With nothing chosen Delete is kept from the block, which would take the whole drawing.
    key("Delete");
    expect(drawing()).toBeDefined();
  });

  it("duplicates what is chosen with Ctrl+D, and chooses the copy", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    up(at(700, 400));
    key("d", { ctrlKey: true });
    const copy = drawing()?.elements[1];
    expect(copy).toMatchObject({ x: 620, y: 350 });
    expect(chosenBoxes()).toEqual([copy?.id]);
  });

  it("chooses everything with Ctrl+A", () => {
    const id = insert();
    const two = second();
    key("a", { ctrlKey: true });
    expect(chosenBoxes()).toEqual([id, two]);
  });

  it("resizes one chosen box by a corner", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    up(at(700, 400));
    const corner = host.querySelector("[data-el-handle='se']") as HTMLElement;
    down(corner, at(1000, 570));
    move(at(1100, 600));
    up(at(1100, 600));
    expect(element(id)).toMatchObject({ x: 600, y: 330, w: 500, h: 270 });
  });

  it("turns one chosen box by its knob, in steps of 15 degrees", () => {
    const id = insert();
    down(elementNode(id), at(700, 400));
    up(at(700, 400));
    const knob = host.querySelector("[data-el-turn]") as HTMLElement;
    // The box's middle is at 800, 450; a point straight to its right is a quarter turn.
    down(knob, at(800, 300));
    move(at(1000, 460));
    up(at(1000, 460));
    expect(element(id)?.rotate).toBe(90);
  });
});

// ---- The drawing bar: tools, the inspector and the commands --------------------------------------------------

const svg = () => figure().querySelector("svg.dc-draw") as Element;
const bar = () => host.querySelector(".ed-draw-bar") as HTMLElement;
const tool = (name: string) => (bar().querySelector(`[data-draw-tool='${name}']`) as HTMLElement).click();
const command = (name: string) =>
  (bar().querySelector(`[data-draw-cmd='${name}']`) as HTMLButtonElement).click();
const drag = (node: Element, points: Array<[number, number]>, init: MouseEventInit = {}) => {
  const [first, ...rest] = points;
  down(node, at(...(first as [number, number])), init);
  for (const point of rest) move(at(...point), init);
  up(at(...(rest[rest.length - 1] ?? (first as [number, number]))));
};
const pick = (id: string) => {
  down(elementNode(id), at(...centerOf(id)));
  up(at(...centerOf(id)));
};
const centerOf = (id: string): [number, number] => {
  const e = element(id) as { x: number; y: number; w: number; h: number };
  return [e.x + e.w / 2, e.y + e.h / 2];
};
const added = (before: number) => drawing()?.elements.slice(before) ?? [];

describe("the drawing bar", () => {
  it("shows under an open drawing, and goes when it closes", () => {
    insert();
    expect(bar().hidden).toBe(false);
    expect(bar().querySelector("[data-draw-tool='select']")?.getAttribute("aria-pressed")).toBe("true");
    key("Escape");
    expect(bar().hidden).toBe(true);
  });

  it("draws a box by dragging with the Box tool, as one undo step, then goes back to Select", () => {
    insert();
    tool("rect");
    expect(figure().dataset.drawTool).toBe("rect");
    drag(svg(), [
      [100, 100],
      [200, 160],
      [300, 250],
    ]);
    const [made] = added(1);
    expect(made).toMatchObject({ kind: "shape", x: 100, y: 100, w: 200, h: 150 });
    expect(chosenBoxes()).toEqual([made?.id]);
    expect(figure().dataset.drawTool).toBe("select");
    store.session.undo();
    expect(drawing()?.elements).toHaveLength(1);
  });

  it("draws an ellipse of a set size with a click, and picks tools by their keys", () => {
    insert();
    key("o");
    down(svg(), at(300, 300));
    up(at(300, 300));
    expect(added(1)[0]).toMatchObject({ kind: "shape", shape: "ellipse", w: 240, h: 140 });
  });

  it("types the words of a new text in place", () => {
    insert();
    tool("text");
    down(svg(), at(200, 700));
    up(at(200, 700));
    const field = host.querySelector(".ed-draw-text") as HTMLTextAreaElement;
    expect(field).toBeTruthy();
    field.value = "Hello";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(added(1)[0]).toMatchObject({ kind: "text", text: "Hello" });
    expect(host.querySelector(".ed-draw-text")).toBeNull();
  });

  it("types a label in place on a double-click; Escape leaves it as it was", () => {
    const id = insert();
    elementNode(id).dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    let field = host.querySelector(".ed-draw-text") as HTMLTextAreaElement;
    field.value = "Start";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(element(id)).toMatchObject({ label: "Start" });
    elementNode(id).dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    field = host.querySelector(".ed-draw-text") as HTMLTextAreaElement;
    field.value = "Gone";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(element(id)).toMatchObject({ label: "Start" });
    // The drawing is still open.
    expect(figure().hasAttribute("data-drawing-open")).toBe(true);
  });

  it("connects two shapes with the Connector tool, and the connector follows a moved end", () => {
    const id = insert();
    const two = second();
    tool("connector");
    drag(svg(), [
      [150, 125],
      [500, 300],
      [800, 450],
    ]);
    const [link] = added(2);
    expect(link).toMatchObject({ kind: "connector", from: { id: two }, to: { id }, end: "arrow" });
    store.session.apply([
      { op: "element.set", scene: SCENE, block: drawing()?.id as string, id: two, set: { x: 200, y: 600 } },
    ]);
    expect(element(link?.id as string)).toMatchObject({ from: { id: two }, to: { id } });
  });

  it("draws no connector that ends on nothing", () => {
    insert();
    second();
    tool("connector");
    drag(svg(), [
      [150, 125],
      [1400, 800],
    ]);
    expect(drawing()?.elements).toHaveLength(2);
  });

  it("draws a pen stroke as a path", () => {
    insert();
    tool("pen");
    drag(svg(), [
      [100, 700],
      [140, 720],
      [180, 760],
      [260, 740],
      [300, 700],
    ]);
    const [stroke] = added(1);
    expect(stroke?.kind).toBe("path");
    expect((stroke as { d: string }).d).toMatch(/^M [\d.]+ [\d.]+ C /);
  });

  it("moves a line's point by its handle", () => {
    insert();
    tool("line");
    drag(svg(), [
      [100, 800],
      [500, 800],
    ]);
    const [line] = added(1);
    const handle = host.querySelector("[data-el-point='1']") as HTMLElement;
    expect(handle).toBeTruthy();
    drag(handle, [
      [500, 800],
      [600, 700],
    ]);
    expect(element(line?.id as string)).toMatchObject({
      points: [
        [100, 800],
        [600, 700],
      ],
    });
  });

  it("snaps a moved box to another's edge, with a guide while it moves", () => {
    const id = insert();
    const two = second();
    pick(two);
    // method-two's left edge, at 100, is brought to 597: three short of the box's, at 600.
    down(elementNode(two), at(150, 125));
    move(at(647, 125));
    expect(host.querySelectorAll(".ed-draw-guide[data-axis='x']").length).toBeGreaterThan(0);
    up(at(647, 125));
    expect(element(two)).toMatchObject({ x: 600 });
    expect(element(id)).toMatchObject({ x: 600 });
    expect(host.querySelectorAll(".ed-draw-guide")).toHaveLength(0);
  });

  it("colors what is chosen from the palette, and sets its line width", () => {
    const id = insert();
    pick(id);
    (bar().querySelector("[data-field='el:fill'] [data-swatch='action']") as HTMLElement).click();
    expect(element(id)?.fill).toBe("action");
    const width = bar().querySelector("[data-field='el:width']") as HTMLInputElement;
    width.focus();
    width.value = "6";
    width.dispatchEvent(new Event("input", { bubbles: true }));
    expect(element(id)?.width).toBe(6);
    // The field keeps the keyboard while the deck changes under it.
    expect(document.activeElement).toBe(width);
  });

  it("groups what is chosen, chooses the group by one member, and ungroups it", () => {
    const id = insert();
    const two = second();
    key("a", { ctrlKey: true });
    key("g", { ctrlKey: true });
    expect(element(id)?.group).toBeDefined();
    expect(element(two)?.group).toBe(element(id)?.group);
    key("Escape");
    pick(two);
    expect(chosenBoxes()).toEqual([id, two]);
    key("g", { ctrlKey: true, shiftKey: true });
    expect(element(id)?.group).toBeUndefined();
  });

  it("copies and pastes what is chosen, a little down and to the right each time", () => {
    const id = insert();
    pick(id);
    key("c", { ctrlKey: true });
    key("v", { ctrlKey: true });
    key("v", { ctrlKey: true });
    const copies = added(1);
    expect(copies.map((copy) => [(copy as { x: number }).x, (copy as { y: number }).y])).toEqual([
      [620, 350],
      [640, 370],
    ]);
    expect(chosenBoxes()).toEqual([copies[1]?.id]);
  });

  it("cuts, which takes away what is chosen until it is pasted", () => {
    const id = insert();
    pick(id);
    key("x", { ctrlKey: true });
    expect(drawing()?.elements).toHaveLength(0);
    key("v", { ctrlKey: true });
    expect(drawing()?.elements).toHaveLength(1);
  });

  it("locks an element, which a drag then leaves where it is", () => {
    const id = insert();
    pick(id);
    command("lock");
    expect(element(id)?.locked).toBe(true);
    drag(elementNode(id), [
      [700, 400],
      [800, 500],
    ]);
    expect(element(id)).toMatchObject({ x: 600, y: 330 });
    expect(bar().querySelector("[data-draw-cmd='unlock']")).toBeTruthy();
  });

  it("brings forward and sends back in the drawing, not the slide's layers", () => {
    const id = insert();
    const two = second();
    pick(id);
    key("]", { ctrlKey: true, code: "BracketRight" } as KeyboardEventInit);
    expect(drawing()?.elements.map((e) => e.id)).toEqual([two, id]);
    key("[", { ctrlKey: true, code: "BracketLeft" } as KeyboardEventInit);
    expect(drawing()?.elements.map((e) => e.id)).toEqual([id, two]);
  });

  it("shows a menu on a right-click, whose Delete removes the element", () => {
    const id = insert();
    elementNode(id).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 700, clientY: 400 }),
    );
    const menu = host.querySelector(".ed-draw-menu") as HTMLElement;
    expect(menu).toBeTruthy();
    (menu.querySelector("[data-draw-cmd='delete']") as HTMLElement).click();
    expect(drawing()?.elements).toHaveLength(0);
    expect(host.querySelector(".ed-draw-menu")).toBeNull();
  });

  it("keeps the drawing open while the bar is used", () => {
    insert();
    bar().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    expect(figure().hasAttribute("data-drawing-open")).toBe(true);
  });

  it("opens from the drawing's toolbar", () => {
    insert();
    key("Escape");
    key("Escape");
    (host.querySelector(".ed-toolbar [data-tb='draw-in']") as HTMLElement).click();
    expect(figure().hasAttribute("data-drawing-open")).toBe(true);
  });
});
