// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Block, FONT_PAIRS, memoryDraftStore, PALETTE_COLORS } from "@depthcue/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Editor, mountEditor } from "../src/app.ts";
import { PARTS } from "../src/lazy.ts";
import { type EditorStore, openStore } from "../src/store.ts";
import { newBlock } from "../src/templates.ts";
import { FakeServer } from "./helpers.ts";

/**
 * Every property the format lets a deck have must be editable somewhere in the editor, or be listed here as
 * something a person never edits. The editor used to show all of them in one panel, so a new property could not be
 * forgotten. With the controls spread over the slide, the toolbar and the popovers, this test does that job: it walks
 * the schema, and it fails naming the property that has nowhere to be edited.
 */

const schemaDir = resolve(import.meta.dirname, "../../core/schema");
const readSchema = (name: string): Schema =>
  JSON.parse(readFileSync(join(schemaDir, `${name}.schema.json`), "utf8"));

interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  oneOf?: Schema[];
  const?: string;
}

/**
 * The paths of everything that can be set. An object or a list of objects is a path of its own, for adding and
 * removing it, and ordering the list, and each of its fields follows. A block is one of several kinds, written
 * `scene.blocks<kind>`.
 */
function walk(node: Schema, path: string, into: string[], root = false) {
  if (node.oneOf) {
    // A block is told apart by its type, an operation by its op, and an element of a drawing by its kind.
    for (const branch of node.oneOf) {
      const kind =
        branch.properties?.type?.const ?? branch.properties?.op?.const ?? branch.properties?.kind?.const;
      walk(branch, `${path}<${kind}>`, into, true);
    }
    return;
  }
  if (node.properties) {
    if (!root) into.push(path);
    for (const [name, child] of Object.entries(node.properties)) walk(child, `${path}.${name}`, into);
    return;
  }
  into.push(path);
  const item = node.items;
  if (node.type !== "array" || !item) return;
  if (item.oneOf) walk(item, path, into);
  else if (item.properties) walk(item, `${path}[]`, into, true);
}

const shipped = () => {
  const paths: string[] = [];
  walk(readSchema("deck"), "deck", paths, true);
  walk(readSchema("scene"), "scene", paths, true);
  // The comments file and the operations that change it are part of the format too, though they sit beside the deck.
  walk(readSchema("comments"), "comments", paths, true);
  walk(readSchema("comment-ops"), "commentOps", paths, true);
  return paths;
};

let host: HTMLElement;
let server: FakeServer;
let store: EditorStore;
let editor: Editor;
// A scene with a claim, steps, sources, a chart and one block of each other kind, so every control has something to edit.
const SCENE = "demand";
const blocks = { text: "", image: "", clip: "", table: "", chart: "", contents: "", drawing: "" };
// A table with a column of words and a column of numbers with a unit, so each kind of column has its controls.
// A drawing with one element of each kind, joined by a connector, so each kind has its controls.
const DRAWING: Block = {
  id: "drawing-demand",
  type: "drawing",
  alt: "How demand moves",
  frame: { x: 10, y: 20, w: 80, h: 70 },
  elements: [
    { id: "el-shape", kind: "shape", shape: "round", x: 100, y: 100, w: 300, h: 160, label: "Demand" },
    { id: "el-text", kind: "text", x: 600, y: 100, w: 300, h: 100, text: "Supply" },
    {
      id: "el-line",
      kind: "line",
      points: [
        [100, 500],
        [500, 500],
      ],
    },
    { id: "el-link", kind: "connector", from: { id: "el-shape" }, to: { id: "el-text" } },
    { id: "el-path", kind: "path", d: "M 100 700 C 200 650 300 750 400 700" },
  ],
} as Block;
const TABLE: Block = {
  id: "table-demand",
  type: "table",
  title: "Demand by region",
  columns: [{ label: "Region" }, { label: "Share", kind: "number", unit: "%" }],
  rows: [
    ["North", 42],
    ["South", 58],
  ],
};

beforeEach(async () => {
  server = new FakeServer();
  server.assets.push("assets/walk.mp4");
  // One comment to open, so the controls of a thread have something to act on.
  server.externalComment([
    {
      op: "comment.add",
      scene: SCENE,
      block: "chart-demand",
      anchor: { x: 0.5, y: 0.5 },
      author: "you",
      text: "Is this the right quarter?",
    },
  ]);
  store = await openStore(server, () => memoryDraftStore());
  const scene = store.session.doc.scenes[SCENE];
  const image = [...store.session.doc.assets].sort().find((path) => /\.(png|jpe?g|webp|svg)$/.test(path));
  if (!scene || !image) throw new Error("the demo deck should have a demand scene and an image");
  const added = [
    newBlock(scene, "text"),
    newBlock(scene, "image", image),
    newBlock(scene, "clip", "assets/walk.mp4"),
    TABLE,
    newBlock(scene, "chart"),
    newBlock(scene, "contents"),
    DRAWING,
  ];
  const result = store.session.apply([
    { op: "link.add" as const, link: { id: "docs", title: "The docs", target: "https://example.com" } },
    ...added.map((block) => ({ op: "block.add" as const, scene: SCENE, block })),
  ]);
  if (!result.ok) throw new Error("the extra blocks should be accepted");
  [blocks.text, blocks.image, blocks.clip, blocks.table, blocks.chart, blocks.contents, blocks.drawing] =
    added.map((block) => block.id) as [string, string, string, string, string, string, string];
  host = document.createElement("div");
  document.body.replaceChildren(host);
  // The picture tools are a part of their own, which a session that used them has fetched.
  await PARTS.picture.load();
  await PARTS.drawing.load();
  editor = mountEditor(host, store);
  editor.select(SCENE);
  await vi.waitFor(() => expect(store.comments.state.ready).toBe(true));
});
afterEach(() => editor.destroy());

const find = (root: ParentNode, selector: string) => root.querySelector(selector);
const field = (root: ParentNode, key: string) => find(root, `[data-field="${key}"]`);
const textBox = (id: string) =>
  find(host, `[data-id='${id}'] [data-edit], [data-id='${id}'][data-edit]`) as HTMLElement;
/** Chooses a block the way a person does: a text by putting the cursor in it, anything else by clicking it. */
const choose = (id: string, kind: "text" | "other") => {
  if (kind === "text") textBox(id).focus();
  else (find(host, `.ed-frame [data-id='${id}']`) as HTMLElement).click();
};
const popOf = (chip: Element) => chip.closest(".ed-tb-chip-wrap")?.querySelector(".ed-tb-pop") as HTMLElement;
/** Opens one of the chosen block's chips, as a click would, and answers with the popover it opens. */
const openChip = (name: string) => {
  const chip = find(host, `.ed-toolbar [data-tb='${name}']`) as HTMLElement | null;
  if (!chip) return undefined;
  chip.click();
  return popOf(chip);
};
const openTop = (selector: string) => {
  const chip = find(host, selector) as HTMLElement | null;
  if (!chip) return undefined;
  chip.click();
  return popOf(chip);
};
const scenePop = () => openTop(".ed-scene-tools [data-tb='scene']");
const notesPop = () => {
  const button = find(host, ".ed-quick [data-tb='notes']") as HTMLElement | null;
  if (button && button.getAttribute("aria-expanded") !== "true") button.click();
  return find(host, ".ed-script") as HTMLElement | undefined;
};
const voicePop = notesPop;
const deckPop = () => openTop(".ed-bar-deck [data-tb='deck']");
const source = () => store.session.doc.scenes[SCENE]?.sources?.[0]?.id as string;
const linked = (kind: "text" | "other", id: string) => {
  choose(id, kind);
  return openChip("link")?.querySelector("select[data-field='link:block']");
};
const cited = (kind: "text" | "other", id: string) => {
  choose(id, kind);
  return openChip("cite")?.querySelector("input[data-tb='source']");
};

/** Where a property is edited, and how to find that control in the editor as it is mounted. */
interface Way {
  where: string;
  reach(): Element | null | undefined;
}
type Entry = Way | { never: string };

const NEVER_FORMAT = "A format marker the editor writes back as it found it.";
const NEVER_ID = "Chosen when the thing is created, and other things point at it, so it does not change.";
const NEVER_KIND = "The kind of a block is fixed when it is added.";
const NEVER_VOICE_BUILT =
  "Written by `depthcue voice build`, which the Voice panel runs; it names the recording and says what it was made from.";

/** A pinned block, as a stored deck has it, chosen and with its Pinned chip open. There is no layout here to measure. */
const pinnedPop = (id: string) => {
  const result = store.session.apply([
    { op: "block.frame", scene: SCENE, id, frame: { x: 10, y: 10, w: 30, h: 20 } },
  ]);
  if (!result.ok) throw new Error("the frame should be accepted");
  choose(id, "other");
  return openChip("frame") as HTMLElement;
};

/** Every kind of block can be pinned, and each has the same two controls. */
const FRAMED: Record<string, { id: () => string; kind: "text" | "other" }> = {
  text: { id: () => blocks.text, kind: "text" },
  image: { id: () => blocks.image, kind: "other" },
  "bar-chart": { id: () => "chart-demand", kind: "other" },
  chart: { id: () => blocks.chart, kind: "other" },
  clip: { id: () => blocks.clip, kind: "other" },
  table: { id: () => blocks.table, kind: "other" },
  contents: { id: () => blocks.contents, kind: "other" },
  drawing: { id: () => blocks.drawing, kind: "other" },
};
const FRAMES = Object.fromEntries(
  Object.entries(FRAMED).flatMap(([type, { id, kind }]): [string, Entry][] => [
    [
      `scene.blocks<${type}>.frame`,
      {
        where: "Block toolbar, the Free button (or P on the chosen block)",
        reach: () => {
          choose(id(), kind);
          return find(host, ".ed-toolbar [data-tb='free']");
        },
      },
    ],
    ...(["x", "y", "w", "h"] as const).map((name): [string, Entry] => [
      `scene.blocks<${type}>.frame.${name}`,
      {
        where: "Block toolbar, Pinned chip (shown while the block is pinned)",
        reach: () => field(pinnedPop(id()), `frame:${name}`),
      },
    ]),
    [
      `scene.blocks<${type}>.frame.z`,
      {
        where: "Pinned chip, Bring forward and Send backward (or Ctrl+] and Ctrl+[)",
        reach: () => find(pinnedPop(id()), "[data-tb='layer-forward']"),
      },
    ],
  ]),
);

/** Opens the drawing on the slide, chooses one of its elements, and finds a control of the drawing bar. */
const inDrawing = (element: string | undefined, selector: string) => {
  const figure = find(host, `.ed-frame .dc-drawing[data-id='${blocks.drawing}']`) as HTMLElement;
  figure.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
  if (element !== undefined) {
    const node = find(figure, `[data-el='${element}']`) as Element;
    node.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  }
  return find(host, `.ed-draw-bar ${selector}`);
};
const ELEMENT_OF = {
  shape: "el-shape",
  text: "el-text",
  line: "el-line",
  connector: "el-link",
  path: "el-path",
};
type ElementKind = keyof typeof ELEMENT_OF;
const NEVER_ELEMENT_KIND =
  "The kind of an element is fixed when it is drawn; a new element of another kind replaces it.";
const NEVER_ELEMENT_FILL =
  "A line has no inside to fill; the field is kept for drawings an agent or an import wrote.";
const NEVER_CONNECTOR_TURN =
  "A connector runs between its ends, so it is never turned; turning or moving its ends moves it.";
/** The controls every element has, by kind, and those of each kind of its own. */
const ELEMENT_WAYS: Record<string, Entry> = Object.fromEntries(
  (Object.keys(ELEMENT_OF) as ElementKind[]).flatMap((kind): Array<[string, Entry]> => {
    const path = (name: string) => `scene.blocks<drawing>.elements<${kind}>.${name}`;
    const control = (where: string, selector: string): Entry => ({
      where: `Open the drawing (double-click it), choose the ${kind}: ${where}`,
      reach: () => inDrawing(ELEMENT_OF[kind], selector),
    });
    const lined = kind === "line" || kind === "connector";
    return [
      [path("id"), { never: NEVER_ID }],
      [path("kind"), { never: NEVER_ELEMENT_KIND }],
      [
        path("rotate"),
        kind === "connector"
          ? { never: NEVER_CONNECTOR_TURN }
          : control("Turn, or the knob above a box", "[data-field='el:rotate']"),
      ],
      [path("opacity"), control("Opacity", "[data-field='el:opacity']")],
      [path("group"), control("Group (Ctrl+G) with another chosen", "[data-draw-cmd='group']")],
      [path("locked"), control("Lock (Ctrl+Shift+L)", "[data-draw-cmd='lock']")],
      [
        path("fill"),
        lined ? { never: NEVER_ELEMENT_FILL } : control("Fill swatches", "[data-field='el:fill']"),
      ],
      [path("stroke"), control("Line color swatches", "[data-field='el:stroke']")],
      [path("width"), control("Line width", "[data-field='el:width']")],
      [path("dash"), control("Dash", "[data-field='el:dash']")],
    ];
  }),
);
const elementWay = (kind: ElementKind, where: string, selector: string): Entry => ({
  where: `Open the drawing, choose the ${kind}: ${where}`,
  reach: () => inDrawing(ELEMENT_OF[kind], selector),
});
const toolWay = (where: string, tool: string): Entry => ({
  where: `Open the drawing: ${where}`,
  reach: () => inDrawing(undefined, `[data-draw-tool='${tool}']`),
});
const DRAWING_WAYS: Record<string, Entry> = {
  ...ELEMENT_WAYS,
  "scene.blocks<drawing>.id": { never: NEVER_ID },
  "scene.blocks<drawing>.type": { never: NEVER_KIND },
  "scene.blocks<drawing>.elements": toolWay(
    "the tools of the drawing bar add elements; Delete, Cut, Paste and the order commands remove and order them",
    "rect",
  ),
  "scene.blocks<drawing>.view": {
    never:
      "The drawing's own units, set when it is made or imported. Every element is placed in them, so changing them would move them all; resizing the block scales the drawing instead.",
  },
  "scene.blocks<drawing>.view.w": { never: "Part of the drawing's units; see view." },
  "scene.blocks<drawing>.view.h": { never: "Part of the drawing's units; see view." },
  "scene.blocks<drawing>.alt": {
    where: "Drawing toolbar, Edit chip, Alt text",
    reach: () => {
      choose(blocks.drawing, "other");
      return field(openChip("edit") as HTMLElement, "drawing:alt");
    },
  },
  "scene.blocks<drawing>.decorative": {
    where: "Drawing toolbar, Edit chip, Decorative",
    reach: () => {
      choose(blocks.drawing, "other");
      return field(openChip("edit") as HTMLElement, "drawing:decorative");
    },
  },
  "scene.blocks<drawing>.sourceIds": {
    where: "Drawing toolbar, Cite chip",
    reach: () => cited("other", blocks.drawing),
  },
  "scene.blocks<drawing>.link": {
    where: "Drawing toolbar, Link chip",
    reach: () => linked("other", blocks.drawing),
  },
  "scene.blocks<drawing>.elements<shape>.shape": elementWay("shape", "Shape", "[data-field='el:shape']"),
  "scene.blocks<drawing>.elements<shape>.label": elementWay(
    "shape",
    "Label, or a double-click on it to type in place",
    "[data-field='el:label']",
  ),
  "scene.blocks<drawing>.elements<shape>.tone": elementWay("shape", "Text color", "[data-field='el:tone']"),
  "scene.blocks<drawing>.elements<shape>.size": elementWay("shape", "Text size", "[data-field='el:size']"),
  "scene.blocks<drawing>.elements<text>.text": elementWay(
    "text",
    "Text, or a double-click on it to type in place",
    "[data-field='el:text']",
  ),
  "scene.blocks<drawing>.elements<text>.tone": elementWay("text", "Text color", "[data-field='el:tone']"),
  "scene.blocks<drawing>.elements<text>.size": elementWay("text", "Text size", "[data-field='el:size']"),
  "scene.blocks<drawing>.elements<text>.align": elementWay("text", "Align", "[data-field='el:align']"),
  ...Object.fromEntries(
    (["shape", "text"] as const).flatMap((kind) =>
      (["x", "y", "w", "h"] as const).map((name): [string, Entry] => [
        `scene.blocks<drawing>.elements<${kind}>.${name}`,
        elementWay(
          kind,
          "Left, Top, Width and Height; a drag, the corner handles and the arrow keys",
          `[data-field='el:${name}']`,
        ),
      ]),
    ),
  ),
  "scene.blocks<drawing>.elements<line>.points": toolWay(
    "the Line and Arrow tools draw one; the handle on each point of a chosen line moves it",
    "line",
  ),
  "scene.blocks<drawing>.elements<path>.d": toolWay("the Pen tool draws a stroke", "pen"),
  ...Object.fromEntries(
    (["line", "connector"] as const).flatMap((kind) =>
      [
        ["route", "Route"],
        ["start", "Start"],
        ["end", "End"],
        ["label", "Label, or a double-click on it to type in place"],
      ].map(([name, where]): [string, Entry] => [
        `scene.blocks<drawing>.elements<${kind}>.${name}`,
        elementWay(kind, where as string, `[data-field='el:${name}']`),
      ]),
    ),
  ),
  "scene.blocks<drawing>.elements<connector>.from": toolWay(
    "the Connector tool draws one from a shape to another",
    "connector",
  ),
  "scene.blocks<drawing>.elements<connector>.to": toolWay(
    "the Connector tool draws one from a shape to another",
    "connector",
  ),
  "scene.blocks<drawing>.elements<connector>.from.id": elementWay(
    "connector",
    "From",
    "[data-field='el:from']",
  ),
  "scene.blocks<drawing>.elements<connector>.to.id": elementWay("connector", "To", "[data-field='el:to']"),
  "scene.blocks<drawing>.elements<connector>.from.side": elementWay(
    "connector",
    "Leaves from",
    "[data-field='el:from-side']",
  ),
  "scene.blocks<drawing>.elements<connector>.to.side": elementWay(
    "connector",
    "Meets at",
    "[data-field='el:to-side']",
  ),
};

const NEVER_AUTHOR =
  "The editor always writes as you, and the agent writes under its own name through deck_comment.";
const NEVER_STAMP = "Written by the server when a message is sent, so a person cannot set it.";
const NEVER_COMMENT_ID =
  "Given by the file when a comment is added, and the open thread supplies it afterwards.";

const within = (root: Element | null, selector: string) => (root ? find(root, selector) : null);
/** Right-clicks a cell of the table, as a person does, and answers with the menu that opens. */
const cellMenu = (selector: string) => {
  const cell = find(host, `.ed-frame [data-id='${blocks.table}'] ${selector}`);
  cell?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }),
  );
  return find(host, ".ed-menu[data-target='cell']:not([hidden])");
};
/** Right-clicks the chart, as a person does, and answers with the menu that opens. */
const chartMenu = () => {
  const node = find(host, `.ed-frame [data-id='${blocks.chart}']`);
  node?.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }),
  );
  return find(host, ".ed-menu[data-target='block']:not([hidden])");
};
/** The popover of the chart's Data chip, with the chart chosen. */
const dataPop = () => {
  choose(blocks.chart, "other");
  return openChip("data") as HTMLElement;
};
/** Starts a comment on the chosen picture from the palette, as a person without a pointer does, and answers with its box. */
const composing = () => {
  choose(blocks.image, "other");
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
  );
  (find(host, ".ed-palette [data-command='comment']") as HTMLElement | null)?.click();
  return find(host, ".ed-thread");
};
/** Opens the thread of the comment the deck starts with, from its pin. */
const threading = () => {
  (find(host, ".ed-pin") as HTMLElement | null)?.click();
  return find(host, ".ed-thread");
};
/** The tool that starts a comment by pressing a block, which is where the scene, the block and the point come from. */
const pressing = () => find(host, "[data-quick='comment']") && find(host, ".ed-comment-catch");

/** Opens the Background section of the Scene popover on a scene that has a background, and finds a field of it. */
const backgroundField = (name: string) => {
  const image = [...store.session.doc.assets]
    .sort()
    .find((path) => /\.(png|jpe?g|webp|svg)$/.test(path)) as string;
  const background =
    name === "alt"
      ? { asset: image, scrim: 40, alt: "A picture" }
      : { asset: image, scrim: 40, decorative: true };
  const result = store.session.apply([{ op: "scene.set", id: SCENE, set: { background } }]);
  if (!result.ok) throw new Error("the background should be accepted");
  const pop = scenePop() as HTMLElement;
  const section = find(pop, "details[data-section='background']") as HTMLDetailsElement;
  section.open = true;
  section.dispatchEvent(new Event("toggle"));
  return field(section, `bg:${name}`);
};

/** What a comment is made of, and how each part is reached. The operations below are the same controls. */
const COMMENT_WAYS: Record<string, Entry> = {
  "comments.$schema": { never: NEVER_FORMAT },
  "comments.format": { never: NEVER_FORMAT },
  "comments.comments": {
    where: "Quick bar, Comment (or M) to add; the open thread's Delete to remove",
    reach: () => find(host, "[data-quick='comment']") && within(threading(), "[data-comment='delete']"),
  },
  "comments.comments[].id": { never: NEVER_COMMENT_ID },
  "comments.comments[].scene": {
    where: "Comment tool: a comment is made on the scene that is on show",
    reach: pressing,
  },
  "comments.comments[].block": {
    where: "Comment tool: the block that is pressed, or the chosen block from the palette",
    reach: pressing,
  },
  "comments.comments[].anchor": {
    where: "Comment tool: the point of the block that is pressed",
    reach: pressing,
  },
  "comments.comments[].anchor.x": {
    where: "Comment tool: the point of the block that is pressed",
    reach: pressing,
  },
  "comments.comments[].anchor.y": {
    where: "Comment tool: the point of the block that is pressed",
    reach: pressing,
  },
  "comments.comments[].anchor.w": {
    where: "Comment tool: the width of the area dragged over a block",
    reach: pressing,
  },
  "comments.comments[].anchor.h": {
    where: "Comment tool: the height of the area dragged over a block",
    reach: pressing,
  },
  "comments.comments[].thread": {
    where: "A pin opens its thread, and Reply adds to it",
    reach: () => within(threading(), "[data-comment='reply']"),
  },
  "comments.comments[].thread[].author": { never: NEVER_AUTHOR },
  "comments.comments[].thread[].text": {
    where: "Comment box and Reply box, the text area",
    reach: () => within(composing(), "[data-comment='field']"),
  },
  "comments.comments[].thread[].at": { never: NEVER_STAMP },
  "comments.comments[].resolved": {
    where: "Open thread, Resolve and Reopen",
    reach: () => within(threading(), "[data-comment='resolve']"),
  },
  "comments.comments[].ask": {
    where: "Comment box, Ask the agent (only when the comment is made)",
    reach: () => within(composing(), "[data-comment='ask']"),
  },

  commentOps: {
    where: "The buttons of the comment box and the open thread send them",
    reach: () => within(composing(), "[data-comment='add']"),
  },
  "commentOps<comment.add>.op": {
    where: "Comment box, Comment",
    reach: () => within(composing(), "[data-comment='add']"),
  },
  "commentOps<comment.add>.id": { never: NEVER_COMMENT_ID },
  "commentOps<comment.add>.scene": { where: "Comment tool: the scene on show", reach: pressing },
  "commentOps<comment.add>.block": { where: "Comment tool: the block pressed", reach: pressing },
  "commentOps<comment.add>.anchor": { where: "Comment tool: the point pressed", reach: pressing },
  "commentOps<comment.add>.anchor.x": { where: "Comment tool: the point pressed", reach: pressing },
  "commentOps<comment.add>.anchor.y": { where: "Comment tool: the point pressed", reach: pressing },
  "commentOps<comment.add>.anchor.w": { where: "Comment tool: the area dragged, its width", reach: pressing },
  "commentOps<comment.add>.anchor.h": {
    where: "Comment tool: the area dragged, its height",
    reach: pressing,
  },
  "commentOps<comment.add>.author": { never: NEVER_AUTHOR },
  "commentOps<comment.add>.text": {
    where: "Comment box, the text area",
    reach: () => within(composing(), "[data-comment='field']"),
  },
  "commentOps<comment.add>.ask": {
    where: "Comment box, Ask the agent",
    reach: () => within(composing(), "[data-comment='ask']"),
  },
  "commentOps<comment.reply>.op": {
    where: "Open thread, Reply",
    reach: () => within(threading(), "[data-comment='reply']"),
  },
  "commentOps<comment.reply>.id": { never: NEVER_COMMENT_ID },
  "commentOps<comment.reply>.author": { never: NEVER_AUTHOR },
  "commentOps<comment.reply>.text": {
    where: "Open thread, the reply text area",
    reach: () => within(threading(), "[data-comment='field']"),
  },
  "commentOps<comment.resolve>.op": {
    where: "Open thread, Resolve",
    reach: () => within(threading(), "[data-comment='resolve']"),
  },
  "commentOps<comment.resolve>.id": { never: NEVER_COMMENT_ID },
  "commentOps<comment.reopen>.op": {
    where: "Open thread of a resolved comment, Reopen (the same button as Resolve)",
    reach: () => within(threading(), "[data-comment='resolve']"),
  },
  "commentOps<comment.reopen>.id": { never: NEVER_COMMENT_ID },
  "commentOps<comment.delete>.op": {
    where: "Open thread, Delete, pressed twice",
    reach: () => within(threading(), "[data-comment='delete']"),
  },
  "commentOps<comment.delete>.id": { never: NEVER_COMMENT_ID },
};

const WAYS: Record<string, Entry> = {
  ...FRAMES,
  ...DRAWING_WAYS,
  ...COMMENT_WAYS,
  "deck.$schema": { never: NEVER_FORMAT },
  "deck.schemaVersion": { never: NEVER_FORMAT },
  "deck.id": { never: NEVER_ID },
  "deck.title": {
    where: "Deck popover, Title",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:title"),
  },
  "deck.language": {
    where: "Deck popover, Language",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:language"),
  },
  "deck.theme": {
    where: "Deck popover, Style section, Preset",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:theme"),
  },
  "deck.palette": {
    where: "Deck popover, Style section, one color swatch for each palette color and Reset all colors",
    reach: () =>
      field(deckPop() as HTMLElement, "panel:deck:palette:reset") &&
      find(deckPop() as HTMLElement, "input[type='color'][data-field^='panel:deck:palette:']"),
  },
  ...Object.fromEntries(
    PALETTE_COLORS.map((color): [string, Entry] => [
      `deck.palette.${color}`,
      {
        where: `Deck popover, Style section, the ${color} swatch and its Reset`,
        reach: () =>
          field(deckPop() as HTMLElement, `panel:deck:palette:${color}`) &&
          field(deckPop() as HTMLElement, `panel:deck:palette:${color}:reset`),
      },
    ]),
  ),
  "deck.fonts": {
    where: "Deck popover, Style section, Fonts: one choice for each font pair",
    reach: () =>
      FONT_PAIRS.every((pair) => field(deckPop() as HTMLElement, `panel:deck:fonts:${pair}`))
        ? find(deckPop() as HTMLElement, "[data-fonts]")
        : null,
  },
  "deck.scenes": {
    where: "Scene strip: the Add slide tile, drag, and each scene's More menu (move, duplicate, delete)",
    reach: () => find(host, "[data-action='add-scene']") && find(host, "[data-action='scene-menu']"),
  },
  "deck.date": {
    where: "Deck popover, Date and numbers section, Date",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:date"),
  },
  "deck.numbering": {
    where: "Deck popover, Date and numbers section, First slide is number and No number on",
    reach: () =>
      field(deckPop() as HTMLElement, "panel:deck:numbering-start") &&
      field(deckPop() as HTMLElement, "panel:deck:numbering-skip"),
  },
  "deck.numbering.start": {
    where: "Deck popover, Date and numbers section, First slide is number",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:numbering-start"),
  },
  "deck.numbering.skip": {
    where: "Deck popover, Date and numbers section, No number on",
    reach: () => field(deckPop() as HTMLElement, "panel:deck:numbering-skip"),
  },
  "deck.modules": {
    where: "Deck popover, one choice per module",
    reach: () => find(deckPop() as HTMLElement, "select[data-field^='panel:deck:module:']"),
  },
  "deck.links": {
    where: "Deck popover, Links section, Add a link",
    reach: () => field(deckPop() as HTMLElement, "panel:link:add"),
  },
  "deck.links[].id": { never: NEVER_ID },
  "deck.links[].title": {
    where: "Deck popover, Links section, Link title",
    reach: () => field(deckPop() as HTMLElement, "panel:link:docs:title"),
  },
  "deck.links[].target": {
    where: "Deck popover, Links section, Goes to, or Or a file in the deck",
    reach: () =>
      field(deckPop() as HTMLElement, "panel:link:docs:target") &&
      field(deckPop() as HTMLElement, "panel:link:docs:file"),
  },
  "deck.links[].note": {
    where: "Deck popover, Links section, Note",
    reach: () => field(deckPop() as HTMLElement, "panel:link:docs:note"),
  },
  "deck.brand": {
    where: "Deck popover, Brand…: on a deck with no brand, the Brand panel's Start a brand writes its id",
    reach: () => find(deckPop() as HTMLElement, "[data-action='brand']"),
  },

  "scene.$schema": { never: NEVER_FORMAT },
  "scene.schemaVersion": { never: NEVER_FORMAT },
  "scene.id": { never: NEVER_ID },
  "scene.title": {
    where: "Scene popover, Title",
    reach: () => field(scenePop() as HTMLElement, "panel:title"),
  },
  "scene.layout": { where: "Layout buttons in the top bar", reach: () => find(host, "[data-layout]") },
  "scene.chrome": {
    where: "Scene popover, Header and footer",
    reach: () => field(scenePop() as HTMLElement, "panel:chrome"),
  },
  "scene.lead": { where: "Who leads buttons in the top bar", reach: () => find(host, "[data-lead]") },
  "scene.summary": {
    where: "Quick bar, Claim; the claim's toolbar removes it",
    reach: () => {
      choose("claim-shift", "text");
      return find(host, "[data-quick='claim']") && find(host, ".ed-toolbar [data-tb='remove']");
    },
  },
  "scene.summary.id": { never: NEVER_ID },
  "scene.summary.text": {
    where: "Typed in place on the slide",
    reach: () => textBox("claim-shift"),
  },
  "scene.summary.evidenceIds": {
    where: "Claim toolbar, Evidence chip",
    reach: () => {
      choose("claim-shift", "text");
      return find(openChip("evidence") as HTMLElement, "input[type='checkbox']");
    },
  },
  "scene.blocks": {
    where: "Quick bar to add; block toolbar to move and remove",
    reach: () => {
      choose(blocks.text, "text");
      return (
        find(host, "[data-quick='text']") &&
        find(host, ".ed-toolbar [data-tb='move-earlier']") &&
        find(host, ".ed-toolbar [data-tb='remove']")
      );
    },
  },
  "scene.sources": {
    where: "Scene popover, Sources, Add",
    reach: () => field(scenePop() as HTMLElement, "panel:source:add"),
  },
  "scene.sources[].id": { never: NEVER_ID },
  "scene.sources[].title": {
    where: "Scene popover, Sources, Title",
    reach: () => field(scenePop() as HTMLElement, `panel:source:${source()}:title`),
  },
  "scene.sources[].asset": {
    where: "Scene popover, Sources, File",
    reach: () => field(scenePop() as HTMLElement, `panel:source:${source()}:asset`),
  },
  "scene.sources[].link": {
    where: "Scene popover, Sources, Saved link",
    reach: () => field(scenePop() as HTMLElement, `panel:source:${source()}:link`),
  },
  "scene.sources[].url": {
    where: "Scene popover, Sources, Link",
    reach: () => field(scenePop() as HTMLElement, `panel:source:${source()}:url`),
  },
  "scene.reading": {
    where: "Script drawer, Reading version",
    reach: () => field(notesPop() as HTMLElement, "panel:reading"),
  },
  "scene.reading.text": {
    where: "Script drawer, Reading version",
    reach: () => field(notesPop() as HTMLElement, "panel:reading"),
  },
  "scene.steps": {
    where: "Scene popover, Steps, Add a step",
    reach: () => field(scenePop() as HTMLElement, "panel:step:add"),
  },
  "scene.steps[].id": { never: NEVER_ID },
  "scene.steps[].reveal": {
    where: "Scene popover, Steps, what each step reveals",
    reach: () =>
      find(
        scenePop() as HTMLElement,
        "[data-field^='panel:step:']:not([data-field='panel:step:add']), input[data-field^='panel:step:']",
      ),
  },
  "scene.notes": {
    where: "Script drawer, Speaker notes",
    reach: () => field(notesPop() as HTMLElement, "panel:notes"),
  },
  "scene.voiceover": {
    where: "Script drawer, Voice-over",
    reach: () => field(voicePop() as HTMLElement, "panel:voice-text"),
  },
  "scene.voiceover.text": {
    where: "Script drawer, Voice-over",
    reach: () => field(voicePop() as HTMLElement, "panel:voice-text"),
  },
  "scene.voiceover.voice": {
    where: "Script drawer, Voice",
    reach: () => field(voicePop() as HTMLElement, "panel:voice-name"),
  },
  "scene.voiceover.audio": { never: NEVER_VOICE_BUILT },
  "scene.voiceover.words": { never: NEVER_VOICE_BUILT },
  "scene.voiceover.key": { never: NEVER_VOICE_BUILT },

  "scene.blocks<text>.id": { never: NEVER_ID },
  "scene.blocks<text>.type": { never: NEVER_KIND },
  "scene.blocks<text>.role": {
    where: "Text toolbar, role",
    reach: () => {
      choose(blocks.text, "text");
      return find(host, ".ed-toolbar [data-tb='role']");
    },
  },
  "scene.blocks<text>.text": { where: "Typed in place on the slide", reach: () => textBox(blocks.text) },
  "scene.blocks<text>.tone": {
    where: "Text toolbar, Style chip, Color; the format bar for the selected words",
    reach: () => {
      choose(blocks.text, "text");
      return field(openChip("style") as HTMLElement, "style:tone");
    },
  },
  "scene.blocks<text>.size": {
    where: "Text toolbar, Style chip, Size; Size in the block's right-click menu",
    reach: () => {
      choose(blocks.text, "text");
      return field(openChip("style") as HTMLElement, "style:size");
    },
  },
  "scene.blocks<text>.align": {
    where: "Text toolbar, Style chip, Align; Align in the block's right-click menu",
    reach: () => {
      choose(blocks.text, "text");
      return field(openChip("style") as HTMLElement, "style:align");
    },
  },
  "scene.blocks<text>.sourceIds": {
    where: "Text toolbar, Cite chip",
    reach: () => cited("text", blocks.text),
  },

  "scene.blocks<image>.id": { never: NEVER_ID },
  "scene.blocks<image>.type": { never: NEVER_KIND },
  "scene.blocks<image>.asset": {
    where: "Picture dropped or pasted on the image; Edit chip, Image file and upload",
    reach: () => {
      choose(blocks.image, "other");
      return field(openChip("edit") as HTMLElement, "image:asset");
    },
  },
  "scene.blocks<image>.alt": {
    where: "Image toolbar, Edit chip, Alt text",
    reach: () => {
      choose(blocks.image, "other");
      return field(openChip("edit") as HTMLElement, "image:alt");
    },
  },
  "scene.blocks<image>.caption": {
    where: "Image toolbar, Edit chip, Caption",
    reach: () => {
      choose(blocks.image, "other");
      return field(openChip("edit") as HTMLElement, "image:caption");
    },
  },
  "scene.blocks<image>.sourceIds": {
    where: "Image toolbar, Cite chip",
    reach: () => cited("other", blocks.image),
  },
  "scene.blocks<image>.decorative": {
    where: "Image toolbar, Edit chip, Decorative",
    reach: () => {
      choose(blocks.image, "other");
      return field(openChip("edit") as HTMLElement, "image:decorative");
    },
  },
  "scene.blocks<image>.fit": {
    where:
      "Image toolbar, Fill (pressed while the picture fills its box); Fit and Fill in the menu and palette",
    reach: () => {
      choose(blocks.image, "other");
      return find(host, ".ed-toolbar [data-tb='fill'][aria-pressed]");
    },
  },
  ...Object.fromEntries(
    ["", ".x", ".y", ".w", ".h"].map((part): [string, Entry] => [
      `scene.blocks<image>.crop${part}`,
      {
        where:
          "Image toolbar, Crop (or a double click on the picture): crop mode, with a handle on each edge and corner",
        reach: () => {
          choose(blocks.image, "other");
          return find(host, ".ed-toolbar [data-tb='crop']");
        },
      },
    ]),
  ),
  ...Object.fromEntries(
    ["", ".x", ".y"].map((part): [string, Entry] => [
      `scene.blocks<image>.focus${part}`,
      {
        where:
          "Crop mode on a picture that fills its box: the Focus point, dragged or moved with the arrow keys",
        reach: () => {
          choose(blocks.image, "other");
          return find(host, ".ed-toolbar [data-tb='crop']");
        },
      },
    ]),
  ),
  ...Object.fromEntries(
    [
      ["", "asset"],
      [".asset", "asset"],
      [".scrim", "scrim"],
      [".color", "color"],
      [".focus", "focus-x"],
      [".focus.x", "focus-x"],
      [".focus.y", "focus-y"],
      [".decorative", "decorative"],
      [".alt", "alt"],
    ].map(([part, name]): [string, Entry] => [
      `scene.background${part}`,
      {
        where: "Scene popover, Background section: file, scrim, color, focus, decorative and alt text",
        reach: () => backgroundField(name as string),
      },
    ]),
  ),

  "scene.blocks<bar-chart>.id": { never: NEVER_ID },
  "scene.blocks<bar-chart>.type": { never: NEVER_KIND },
  "scene.blocks<bar-chart>.title": {
    where: "Chart toolbar, Data chip, Title",
    reach: () => {
      choose("chart-demand", "other");
      return field(openChip("data") as HTMLElement, "chart:title");
    },
  },
  "scene.blocks<bar-chart>.unit": {
    where: "Chart toolbar, Data chip, Unit",
    reach: () => {
      choose("chart-demand", "other");
      return field(openChip("data") as HTMLElement, "chart:unit");
    },
  },
  "scene.blocks<bar-chart>.data": {
    where: "Chart toolbar, Add bar and Sort; Data chip, remove and move rows",
    reach: () => {
      choose("chart-demand", "other");
      return find(host, ".ed-toolbar [data-tb='add-bar']");
    },
  },
  "scene.blocks<bar-chart>.data[].label": {
    where: "The slide, a bar's label typed in place; Data chip, row labels",
    reach: () => find(host, ".ed-frame [data-id='chart-demand'] th[scope='row'][data-edit]"),
  },
  "scene.blocks<bar-chart>.data[].value": {
    where: "The slide, a bar dragged or moved with the arrow keys; Data chip, row values",
    reach: () => find(host, ".ed-frame [data-id='chart-demand'] .dc-bar[role='slider']"),
  },
  "scene.blocks<bar-chart>.sourceIds": {
    where: "Chart toolbar, Cite chip",
    reach: () => cited("other", "chart-demand"),
  },

  "scene.blocks<chart>.id": { never: NEVER_ID },
  "scene.blocks<chart>.type": { never: NEVER_KIND },
  "scene.blocks<chart>.kind": {
    where: "Right-click the chart: Chart type (or Ctrl K, Chart type)",
    reach: () => within(chartMenu(), "[data-command='chart-line']"),
  },
  "scene.blocks<chart>.title": {
    where: "Chart toolbar, Data chip, Title",
    reach: () => field(dataPop(), "data:title"),
  },
  "scene.blocks<chart>.unit": {
    where: "Chart toolbar, Data chip, Unit",
    reach: () => field(dataPop(), "data:unit"),
  },
  "scene.blocks<chart>.columns": {
    where: "Chart toolbar, Data chip: Add series and Delete series, or a paste over the grid",
    reach: () => within(dataPop(), "[data-chart='series']"),
  },
  "scene.blocks<chart>.columns[].label": {
    where: "Chart toolbar, Data chip, a header cell of the grid typed in place",
    reach: () => within(dataPop(), "th[data-cell]"),
  },
  "scene.blocks<chart>.columns[].unit": {
    never:
      "A person writes the unit once, in the chart's Unit, or into a column's label, such as Price (USD). A column's own unit is for an agent, and the grid keeps it when it edits.",
  },
  "scene.blocks<chart>.rows": {
    where: "Chart toolbar, Data chip: the grid typed in place or pasted over; Add row and Delete row",
    reach: () => within(dataPop(), "td[data-cell]"),
  },
  "scene.blocks<chart>.sourceIds": {
    where: "Chart toolbar, Cite chip",
    reach: () => cited("other", blocks.chart),
  },

  "scene.blocks<clip>.id": { never: NEVER_ID },
  "scene.blocks<clip>.type": { never: NEVER_KIND },
  "scene.blocks<clip>.source": {
    where: "Clip toolbar, Edit chip, Video file",
    reach: () => {
      choose(blocks.clip, "other");
      return field(openChip("edit") as HTMLElement, "clip:source");
    },
  },
  "scene.blocks<clip>.poster": {
    where: "Clip toolbar, Edit chip, Poster image",
    reach: () => {
      choose(blocks.clip, "other");
      return field(openChip("edit") as HTMLElement, "clip:poster");
    },
  },
  "scene.blocks<clip>.alt": {
    where: "Clip toolbar, Edit chip, Alt text",
    reach: () => {
      choose(blocks.clip, "other");
      return field(openChip("edit") as HTMLElement, "clip:alt");
    },
  },
  "scene.blocks<clip>.sourceIds": {
    where: "Clip toolbar, Cite chip",
    reach: () => cited("other", blocks.clip),
  },

  "scene.blocks<contents>.id": { never: NEVER_ID },
  "scene.blocks<contents>.type": { never: NEVER_KIND },
  "scene.blocks<contents>.of": {
    where: "Contents toolbar, Contents chip, Lists",
    reach: () => {
      choose(blocks.contents, "other");
      return field(openChip("contents") as HTMLElement, "contents:of");
    },
  },

  "scene.blocks<table>.id": { never: NEVER_ID },
  "scene.blocks<table>.type": { never: NEVER_KIND },
  "scene.blocks<table>.title": {
    where: "Table toolbar, Table chip, Title",
    reach: () => {
      choose(blocks.table, "other");
      return field(openChip("table") as HTMLElement, "table:title");
    },
  },
  "scene.blocks<table>.columns": {
    where: "Right-click a cell: Insert column left and right, Delete column",
    reach: () => within(cellMenu("td[data-cell]"), "[data-command='cell-column-right']"),
  },
  "scene.blocks<table>.columns[].label": {
    where: "The slide, a header cell typed in place",
    reach: () => find(host, `.ed-frame [data-id='${blocks.table}'] th[data-cell]`),
  },
  "scene.blocks<table>.columns[].kind": {
    where:
      "Table toolbar, Table chip, what each column holds; right-click a cell: Make column numbers or text",
    reach: () => {
      choose(blocks.table, "other");
      return field(openChip("table") as HTMLElement, "table:col0:kind");
    },
  },
  "scene.blocks<table>.columns[].unit": {
    where: "Table toolbar, Table chip, the unit of a column that holds numbers",
    reach: () => {
      choose(blocks.table, "other");
      return field(openChip("table") as HTMLElement, "table:col1:unit");
    },
  },
  "scene.blocks<table>.rows": {
    where:
      "The slide, cells typed in place or pasted over; right-click a cell: Insert row above and below, Delete row",
    reach: () => within(cellMenu("td[data-cell]"), "[data-command='cell-row-below']"),
  },
  "scene.blocks<table>.header": {
    where: "Table toolbar, Table chip, Header row; right-click a cell: Show or Hide header row",
    reach: () => {
      choose(blocks.table, "other");
      return field(openChip("table") as HTMLElement, "table:header:header");
    },
  },
  "scene.blocks<table>.sourceIds": {
    where: "Table toolbar, Cite chip",
    reach: () => cited("other", blocks.table),
  },
  "scene.blocks<text>.link": {
    where: "Text toolbar, Link chip",
    reach: () => linked("text", blocks.text),
  },
  "scene.blocks<image>.link": {
    where: "Image toolbar, Link chip",
    reach: () => linked("other", blocks.image),
  },
  "scene.blocks<bar-chart>.link": {
    where: "Bar chart toolbar, Link chip",
    reach: () => linked("other", "chart-demand"),
  },
  "scene.blocks<clip>.link": {
    where: "Clip toolbar, Link chip",
    reach: () => linked("other", blocks.clip),
  },
  "scene.blocks<table>.link": {
    where: "Table toolbar, Link chip",
    reach: () => linked("other", blocks.table),
  },
  "scene.blocks<chart>.link": {
    where: "Chart toolbar, Link chip",
    reach: () => linked("other", blocks.chart),
  },
};

/**
 * Properties a schema added that the editor cannot edit yet, by the step that adds their controls: for schema 0.4, the
 * steps of docs/BRANDS_AND_PPTX.md, and for 0.6, those of docs/IMAGES.md. The step that adds a control takes its prefix out of this list and gives each
 * property a way in WAYS. A block type added later fails "has a way" above until it is listed here or given a way.
 */
const PENDING: ReadonlyArray<[prefix: string, step: string]> = [
  ["scene.template", "BRANDS_AND_PPTX step 7, the template picker and Change template"],
  ...["text", "image", "bar-chart", "clip", "table", "chart", "contents", "drawing"].flatMap(
    (type): Array<[string, string]> => [
      [`scene.blocks<${type}>.slot`, "BRANDS_AND_PPTX step 7, Change template"],
      [`scene.blocks<${type}>.style`, "BRANDS_AND_PPTX step 7, the Style menu"],
    ],
  ),
];
const pending = (path: string) =>
  PENDING.some(
    ([prefix]) => path === prefix || path.startsWith(`${prefix}.`) || path.startsWith(`${prefix}[`),
  );

describe("every property of a deck can be edited", () => {
  it("leaves a property pending only while it has no way to be edited", () => {
    const both = Object.keys(WAYS).filter(pending);
    expect(both, `Take these out of PENDING in test/coverage.test.ts: ${both.join(", ")}.`).toEqual([]);
    for (const [prefix] of PENDING) {
      expect(
        shipped().some((path) => pending(path) && path.startsWith(prefix)),
        prefix,
      ).toBe(true);
    }
  });

  it("has a way, or a reason it has none, for each property in the schema", () => {
    const known = new Set([...Object.keys(WAYS), ...shipped().filter(pending)]);
    const missing = shipped().filter((path) => !known.has(path));
    expect(
      missing,
      `The schema has properties that WAYS in test/coverage.test.ts does not mention: ${missing.join(", ")}. ` +
        "Add each with where it is edited, or with why a person never edits it.",
    ).toEqual([]);
    const now = new Set(shipped());
    const stale = [...known].filter((path) => !now.has(path));
    expect(
      stale,
      `WAYS in test/coverage.test.ts names properties the schema no longer has: ${stale.join(", ")}.`,
    ).toEqual([]);
  });

  it("walks the schema far enough to see a block's own fields and a chart's rows", () => {
    expect(shipped()).toEqual(
      expect.arrayContaining([
        "deck.theme",
        "scene.summary.evidenceIds",
        "scene.blocks<clip>.poster",
        "scene.blocks<bar-chart>.data[].value",
        "scene.blocks<clip>.frame.w",
        "scene.steps[].reveal",
        "comments.comments[].anchor.x",
        "comments.comments[].thread[].text",
        "commentOps<comment.reply>.text",
        "commentOps<comment.delete>.id",
      ]),
    );
  });

  it("gives a reason for each property that is never edited", () => {
    for (const [path, entry] of Object.entries(WAYS)) {
      if ("never" in entry) expect(entry.never.length, path).toBeGreaterThan(10);
    }
  });

  it("names the controls of a block's frame for every kind of block", () => {
    const framed = Object.keys(WAYS).filter((path) =>
      /^scene\.blocks<[a-z-]+>\.frame(\.[xywh])?$/.test(path),
    );
    expect(framed).toHaveLength(Object.keys(FRAMED).length * 5);
  });

  const edited = Object.entries(WAYS).filter((pair): pair is [string, Way] => "where" in pair[1]);
  it.each(edited)("%s: the control is in the editor", (path, way) => {
    const control = way.reach();
    expect(
      control,
      `${path} should be editable at: ${way.where}. No such control was found in the editor.`,
    ).toBeTruthy();
  });
});
