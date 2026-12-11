import {
  type ApplyOptions,
  type ApplyResult,
  applyOps,
  type Box,
  boxOf,
  boxOfAll,
  type DrawingBlock,
  type DrawingElement,
  isBoxed,
  isDrawing,
  moveChanges,
  type Op,
  revisionOf,
  type Scene,
  type Session,
  viewOf,
} from "@depthcue/core";
import { h, renderDrawing } from "@depthcue/player";
import { type Command, createDrawBar, drawMenu, TOOL_LABEL } from "./drawbar.ts";
import {
  boxedAt,
  copyOps,
  elementId,
  groupOps,
  lockOps,
  newConnector,
  newElement,
  newPath,
  orderOps,
  penPath,
  simplify,
  smoothPath,
  snapMove,
  type Tool,
  ungroupOps,
} from "./drawops.ts";
import { problemOf } from "./fields.ts";
import { CORNERS, type Corner } from "./pin.ts";
import { typesInto } from "./shortcuts.ts";
import { idsInScene, uniqueId } from "./templates.ts";

/** A press moves nothing until the pointer has gone this far, in pixels, so a click stays a click. */
const DRAG_THRESHOLD = 3;
/** The smallest box a corner can make, in the drawing's units. */
const MIN_SIZE = 10;
/** An arrow key moves the chosen elements this far in the drawing's units, and Shift the larger step. */
export const ELEMENT_NUDGE = 5;
export const ELEMENT_NUDGE_BIG = 25;
/** A turn snaps to this many degrees unless Alt is held. */
const TURN_STEP = 15;
/** How far a duplicate lands from what it copies, in the drawing's units. */
const COPY_OFFSET = 20;
/** Nudges this close together are one undo step. */
const NUDGE_RUN_MS = 800;

export interface DrawEditHooks {
  /** Applies what a gesture decided, as one undo step; `options.coalesce` joins nudges in a row. */
  act(ops: readonly Op[], options?: ApplyOptions): ApplyResult;
  /** A line about what is happening, or "" to clear it. `problem` marks a refused edit. */
  hint(text: string, problem: boolean): void;
  /** The drawing was opened or closed. */
  opened?(id: string | undefined): void;
}

export interface DrawEdit {
  /** Opens a drawing of the scene on show for drawing in: its elements can then be chosen and changed. */
  open(id: string): void;
  /** Closes the drawing that is open, if any. */
  close(): void;
  /** The drawing that is open, if any. */
  readonly current: string | undefined;
  /** The elements chosen in the open drawing, in paint order. */
  readonly chosen: readonly string[];
  /** The tool picked in the drawing bar: Select, or what a press on the drawing draws. */
  readonly tool: Tool;
  /** Chooses elements of the open drawing by id, in place of the ones chosen. */
  choose(ids: readonly string[]): void;
  /** Takes up a scene after the slide was drawn again. A drawing that is gone closes. */
  draw(scene: Scene | undefined): void;
  /** Puts the outlines and handles against the elements again, after the slide moved or changed size. */
  place(): void;
  destroy(): void;
}

type Point = [number, number];

interface Gesture {
  kind: "move" | "resize" | "turn" | "marquee" | "create" | "point";
  x: number;
  y: number;
  /** The pointer where the press began, in the drawing's units. */
  from: Point;
  live: boolean;
  corner?: Corner;
  /** The ops that the gesture would apply if it ended now. */
  ops: Op[];
  /** For the marquee: what was chosen when it began, which Shift keeps. */
  kept: string[];
  /** For a creation: the tool, the id the new element takes, and the element a connector starts on. */
  tool?: Tool;
  id?: string;
  start?: string;
  /** For the pen: the points of the stroke so far, in the drawing's units. */
  points?: Point[];
  /** For a line's point handle: which point. */
  index?: number;
  /** Where the pointer was last, in the drawing's units. */
  last?: Point;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const turnBy = ([x, y]: Point, deg: number): Point => {
  const a = rad(deg);
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};
const round = (n: number) => Math.round(n * 100) / 100;

/** The new box of a turned element whose corner was pulled by `d`, with the opposite corner left where it was. */
export function resizedElement(box: Box, rotate: number, corner: Corner, d: Point): Box {
  const [lx, ly] = turnBy(d, -rotate);
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const fixed: Point = [west ? box.w / 2 : -box.w / 2, north ? box.h / 2 : -box.h / 2];
  const moving: Point = [(west ? -box.w / 2 : box.w / 2) + lx, (north ? -box.h / 2 : box.h / 2) + ly];
  // The moving corner may not cross over, or come nearer than the smallest box.
  if (west) moving[0] = Math.min(moving[0], fixed[0] - MIN_SIZE);
  else moving[0] = Math.max(moving[0], fixed[0] + MIN_SIZE);
  if (north) moving[1] = Math.min(moving[1], fixed[1] - MIN_SIZE);
  else moving[1] = Math.max(moving[1], fixed[1] + MIN_SIZE);
  const w = Math.abs(moving[0] - fixed[0]);
  const hgt = Math.abs(moving[1] - fixed[1]);
  const [cx, cy] = turnBy([(moving[0] + fixed[0]) / 2, (moving[1] + fixed[1]) / 2], rotate);
  const centerX = box.x + box.w / 2 + cx;
  const centerY = box.y + box.h / 2 + cy;
  return { x: round(centerX - w / 2), y: round(centerY - hgt / 2), w: round(w), h: round(hgt) };
}

/** A box kept inside the view: moved back in, and made smaller only when it is larger than the view. */
export function keptIn(box: Box, view: { w: number; h: number }): Box {
  const w = Math.min(box.w, view.w);
  const hgt = Math.min(box.h, view.h);
  return {
    x: round(Math.min(view.w - w, Math.max(0, box.x))),
    y: round(Math.min(view.h - hgt, Math.max(0, box.y))),
    w: round(w),
    h: round(hgt),
  };
}

/** How far a set of elements can move by `dx`, `dy` and stay inside the view. */
export function movement(
  drawing: Pick<DrawingBlock, "elements" | "view">,
  elements: readonly DrawingElement[],
  dx: number,
  dy: number,
): Point {
  if (elements.length === 0) return [0, 0];
  const view = viewOf(drawing);
  const box = boxOfAll(drawing, elements);
  return [
    Math.min(view.w - box.x - box.w, Math.max(-box.x, dx)),
    Math.min(view.h - box.y - box.h, Math.max(-box.y, dy)),
  ];
}

/** The ops that move elements of a drawing; locked elements and connectors stay, as their ends move them. */
export function moveOps(
  scene: string,
  drawing: DrawingBlock,
  ids: readonly string[],
  dx: number,
  dy: number,
): Op[] {
  const moving = drawing.elements.filter((element) => ids.includes(element.id) && !element.locked);
  const [mx, my] = movement(drawing, moving, dx, dy);
  if (mx === 0 && my === 0) return [];
  return moving.flatMap((element) => {
    const set = moveChanges(element, mx, my);
    return set ? [{ op: "element.set", scene, block: drawing.id, id: element.id, set } as Op] : [];
  });
}

/**
 * The ops that take elements out of a drawing. A connector goes with either of its ends, so one whose end is going
 * too is not named again, which would refuse the whole change.
 */
export function removeOps(scene: string, drawing: DrawingBlock, ids: readonly string[]): Op[] {
  const going = new Set(ids);
  return drawing.elements
    .filter((element) => going.has(element.id))
    .filter(
      (element) =>
        !(element.kind === "connector" && (going.has(element.from.id) || going.has(element.to.id))),
    )
    .map((element) => ({ op: "element.remove", scene, block: drawing.id, id: element.id }) as Op);
}

/**
 * The ops that copy elements of a drawing, a little down and to the right, after the last of them. A connector is
 * copied when its ends are, and then joins the copies; a group is copied as a new group. Answers the ops and the
 * ids of the copies.
 */
export function duplicateOps(
  scene: Scene,
  drawing: DrawingBlock,
  ids: readonly string[],
): { ops: Op[]; ids: string[] } {
  const chosen = drawing.elements.filter((element) => ids.includes(element.id));
  const copying = chosen.filter(
    (element) =>
      element.kind !== "connector" || (ids.includes(element.from.id) && ids.includes(element.to.id)),
  );
  if (copying.length === 0) return { ops: [], ids: [] };
  const taken = idsInScene(scene);
  const renamed = new Map<string, string>();
  for (const element of copying) {
    const id = uniqueId(`${element.id}-copy`, taken);
    taken.add(id);
    renamed.set(element.id, id);
  }
  const groups = new Map<string, string>();
  const groupOf = (group: string) => {
    let next = groups.get(group);
    if (next === undefined) {
      next = uniqueId(`${group}-copy`, taken);
      taken.add(next);
      groups.set(group, next);
    }
    return next;
  };
  const [dx, dy] = movement(drawing, copying, COPY_OFFSET, COPY_OFFSET);
  let after = copying[copying.length - 1]?.id ?? null;
  const ops: Op[] = [];
  for (const element of copying) {
    const id = renamed.get(element.id) as string;
    const moved = (moveChanges(element, dx, dy) ?? {}) as Partial<DrawingElement>;
    const copy = { ...element, ...moved, id } as DrawingElement;
    if (copy.group !== undefined) copy.group = groupOf(copy.group);
    if (copy.kind === "connector") {
      copy.from = { ...copy.from, id: renamed.get(copy.from.id) ?? copy.from.id };
      copy.to = { ...copy.to, id: renamed.get(copy.to.id) ?? copy.to.id };
    }
    delete copy.locked;
    ops.push({ op: "element.add", scene: scene.id, block: drawing.id, element: copy, after } as Op);
    after = id;
  }
  return { ops, ids: [...renamed.values()] };
}

/** The ids chosen by choosing `id`: the element, or every member of its group. */
export function withGroup(drawing: Pick<DrawingBlock, "elements">, id: string): string[] {
  const group = drawing.elements.find((element) => element.id === id)?.group;
  if (group === undefined) return [id];
  return drawing.elements.filter((element) => element.group === group).map((element) => element.id);
}

/** What a copy or a cut keeps, to be pasted into this drawing or another; it lasts as long as the page. */
let clipboard: { from: string; elements: DrawingElement[]; pasted: number } | undefined;

/** How near, in pixels, an edge or a middle must come to another's to snap to it. */
const SNAP_PX = 6;

/** Elements whose words are typed in place: a text's own, and the label of the others that carry one. */
const WORDED = new Set<DrawingElement["kind"]>(["text", "shape", "line", "connector"]);

/**
 * Working inside a drawing on the slide. The canvas opens it on a double-click, and Escape or a press outside it closes it. While it
 * is open a press chooses an element (Shift adds or takes away), a press on nothing draws a box that chooses what lies
 * wholly inside it, and a drag moves what is chosen, snapping to the edges and middles of the others. One chosen box or
 * text gets corner handles, which resize it, and a knob above it, which turns it in steps of 15 degrees (Alt turns it
 * freely); one chosen line gets a handle on each of its points. The bar under the drawing picks a tool to draw shapes,
 * text, lines, arrows, connectors and pen strokes, and changes how the chosen elements look. A double-click types in
 * an element. Arrow keys nudge, Delete removes, Ctrl+D duplicates, Ctrl+C, X and V copy, cut and paste, Ctrl+G groups,
 * and Ctrl+A chooses everything. The picture follows the pointer by applying the gesture to a copy of the deck and
 * drawing that, so what is seen is what letting go will keep; the deck itself changes once per gesture, as one undo step.
 */
export function createDrawEdit(
  session: Session,
  host: HTMLElement,
  overlay: HTMLElement,
  nodeOf: (id: string) => HTMLElement | undefined,
  hooks: DrawEditHooks,
): DrawEdit {
  const layer = h("div", { class: "ed-draw-layer", hidden: "", "aria-hidden": "true" });
  const marquee = h("span", { class: "ed-draw-marquee", hidden: "" });
  const guides = h("div", { class: "ed-draw-guides" });
  layer.append(marquee, guides);
  let sceneId: string | undefined;
  let current: string | undefined;
  let chosen: string[] = [];
  let gesture: Gesture | undefined;
  let lastNudge = 0;
  let nudgeRun = 0;
  let tool: Tool = "select";
  let menu: HTMLElement | undefined;
  let typing: HTMLTextAreaElement | undefined;

  const bar = createDrawBar({
    tool: () => tool,
    setTool,
    act: (ops, options) => hooks.act(ops, options),
    command,
    can,
    hint: (text, problem) => hooks.hint(text, problem),
  });
  bar.element.hidden = true;

  const scene = () => (sceneId === undefined ? undefined : session.doc.scenes[sceneId]);
  const drawingOf = (doc = session.doc): DrawingBlock | undefined => {
    const block =
      sceneId === undefined
        ? undefined
        : doc.scenes[sceneId]?.blocks.find((candidate) => candidate.id === current);
    return block && isDrawing(block) ? block : undefined;
  };
  const svgOf = () =>
    current === undefined ? undefined : nodeOf(current)?.querySelector<SVGSVGElement>("svg.dc-draw");
  /** Whether a node is part of the drawing's own controls, which a press keeps the drawing open for. */
  const ours = (target: Node) =>
    layer.contains(target) ||
    bar.element.contains(target) ||
    Boolean(menu?.contains(target)) ||
    Boolean(typing?.contains(target));

  /** The drawing's units per pixel and where its view starts, as `xMidYMid meet` places it in its box. */
  function frameOfView(): { left: number; top: number; scale: number } | undefined {
    const svg = svgOf();
    const drawing = drawingOf();
    if (!svg || !drawing) return undefined;
    const box = svg.getBoundingClientRect();
    const view = viewOf(drawing);
    if (box.width <= 0 || box.height <= 0) return undefined;
    const scale = Math.min(box.width / view.w, box.height / view.h);
    return {
      left: box.left + (box.width - view.w * scale) / 2,
      top: box.top + (box.height - view.h * scale) / 2,
      scale,
    };
  }

  function toView(clientX: number, clientY: number): Point | undefined {
    const f = frameOfView();
    if (!f) return undefined;
    return [(clientX - f.left) / f.scale, (clientY - f.top) / f.scale];
  }

  /** Draws the open drawing from a deck: the session's, or a copy with the gesture applied. */
  function paint(doc = session.doc) {
    const drawing = drawingOf(doc);
    const svg = svgOf();
    if (!drawing || !svg) return;
    const next = renderDrawing(drawing, new Set()).querySelector("svg.dc-draw");
    if (next) svg.replaceWith(next);
  }

  /** The deck as it would be with `ops` applied, or undefined when they would be refused. */
  function trial(ops: readonly Op[]) {
    if (ops.length === 0) return session.doc;
    const result = applyOps(session.doc, ops, revisionOf(session.doc));
    return result.ok ? result.doc : undefined;
  }

  /** Puts the bar under the drawing, or inside its foot when the slide has no room below it. */
  function placeBar() {
    const node = current === undefined ? undefined : nodeOf(current);
    if (!node || bar.element.hidden) return;
    const r = node.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    if (r.width <= 0 || origin.width <= 0) return;
    const height = bar.element.offsetHeight;
    let top = r.bottom - origin.top + 8;
    if (top + height > origin.height) top = Math.max(0, r.bottom - origin.top - height - 8);
    const left = Math.min(
      Math.max(0, r.left - origin.left),
      Math.max(0, origin.width - bar.element.offsetWidth),
    );
    bar.element.style.left = `${left}px`;
    bar.element.style.top = `${top}px`;
  }

  function renderBar(force = false) {
    const drawing = drawingOf();
    if (!drawing || sceneId === undefined) {
      bar.element.hidden = true;
      return;
    }
    bar.element.hidden = false;
    bar.render(sceneId, drawing, chosen, force);
    placeBar();
  }

  function place(doc = session.doc) {
    const drawing = drawingOf(doc);
    const f = frameOfView();
    layer.hidden = !drawing || !f;
    for (const old of layer.querySelectorAll(".ed-draw-box, .ed-draw-point")) old.remove();
    placeBar();
    if (!drawing || !f) return;
    const origin = host.getBoundingClientRect();
    const px = (box: Box) => ({
      left: f.left - origin.left + box.x * f.scale,
      top: f.top - origin.top + box.y * f.scale,
      width: box.w * f.scale,
      height: box.h * f.scale,
    });
    const elements = drawing.elements.filter((element) => chosen.includes(element.id));
    for (const element of elements) {
      const r = px(boxOf(drawing, element));
      const one = elements.length === 1 && isBoxed(element) && !element.locked;
      const node = h(
        "div",
        {
          class: "ed-draw-box",
          "data-el-box": element.id,
          "data-locked": element.locked ? "" : undefined,
        },
        ...(one
          ? [
              ...CORNERS.map((corner) => h("span", { class: "ed-draw-handle", "data-el-handle": corner })),
              h("span", { class: "ed-draw-turn", "data-el-turn": "", title: "Drag to turn" }),
            ]
          : []),
      );
      node.style.left = `${r.left}px`;
      node.style.top = `${r.top}px`;
      node.style.width = `${Math.max(1, r.width)}px`;
      node.style.height = `${Math.max(1, r.height)}px`;
      if (isBoxed(element) && element.rotate) node.style.rotate = `${element.rotate}deg`;
      layer.append(node);
    }
    // One line, not turned, gets a handle on each of its points.
    const line = elements.length === 1 ? elements[0] : undefined;
    if (line?.kind === "line" && !line.locked && !line.rotate) {
      line.points.forEach(([x, y], index) => {
        const handle = h("span", { class: "ed-draw-point", "data-el-point": String(index) });
        handle.style.left = `${f.left - origin.left + x * f.scale}px`;
        handle.style.top = `${f.top - origin.top + y * f.scale}px`;
        layer.append(handle);
      });
    }
  }

  /** Shows the lines a move snapped to, in the drawing's units, or none. */
  function showGuides(lines: { x: number[]; y: number[] }) {
    guides.replaceChildren();
    const f = frameOfView();
    const drawing = drawingOf();
    if (!f || !drawing) return;
    const origin = host.getBoundingClientRect();
    const view = viewOf(drawing);
    for (const axis of ["x", "y"] as const) {
      for (const at of lines[axis]) {
        const guide = h("span", { class: "ed-draw-guide", "data-axis": axis });
        const left = f.left - origin.left + (axis === "x" ? at * f.scale : 0);
        const top = f.top - origin.top + (axis === "y" ? at * f.scale : 0);
        guide.style.left = `${left}px`;
        guide.style.top = `${top}px`;
        guide.style.width = axis === "x" ? "0" : `${view.w * f.scale}px`;
        guide.style.height = axis === "y" ? "0" : `${view.h * f.scale}px`;
        guides.append(guide);
      }
    }
  }

  function setChosen(ids: readonly string[]) {
    const drawing = drawingOf();
    const known = new Set(drawing?.elements.map((element) => element.id) ?? []);
    chosen = [...new Set(ids)].filter((id) => known.has(id));
    // In paint order, so a copy or a removal keeps the order the drawing has.
    if (drawing) chosen = drawing.elements.map((element) => element.id).filter((id) => chosen.includes(id));
    place();
    const node = current === undefined ? undefined : nodeOf(current);
    node?.setAttribute("data-chosen-elements", String(chosen.length));
    if (chosen.length > 0) hooks.hint(`${chosen.length} chosen in the drawing. Escape leaves it.`, false);
    renderBar();
  }

  function report(result: ApplyResult): boolean {
    if (result.ok) return true;
    hooks.hint(problemOf(result), true);
    return false;
  }

  function setTool(next: Tool) {
    tool = next;
    if (current !== undefined) nodeOf(current)?.setAttribute("data-draw-tool", next);
    renderBar(true);
    bar.element.querySelector<HTMLElement>(`[data-draw-tool="${next}"]`)?.focus({ preventScroll: true });
    if (next === "select") hooks.hint("", false);
    else if (next === "connector") hooks.hint("Connector: drag from one shape to another.", false);
    else if (next === "pen") hooks.hint("Pen: draw a stroke on the drawing.", false);
    else hooks.hint(`${TOOL_LABEL[next].label}: drag on the drawing, or click for one of a set size.`, false);
  }

  /** Whether a command of the bar or the menu has something to work on now. */
  function can(name: Command): boolean {
    const drawing = drawingOf();
    if (!drawing || sceneId === undefined) return false;
    const els = drawing.elements.filter((element) => chosen.includes(element.id));
    switch (name) {
      case "done":
        return true;
      case "paste":
        return (clipboard?.elements.length ?? 0) > 0;
      case "group":
        return els.length >= 2;
      case "ungroup":
        return els.some((element) => element.group !== undefined);
      case "lock":
        return els.some((element) => !element.locked);
      case "unlock":
        return els.some((element) => element.locked);
      case "front":
      case "forward":
      case "backward":
      case "back":
        return orderOps(sceneId, drawing, chosen, name).length > 0;
      default:
        return els.length > 0;
    }
  }

  function command(name: Command) {
    closeMenu();
    const drawing = drawingOf();
    const live = scene();
    if (!drawing || !live || sceneId === undefined) return;
    if (name === "done") {
      close();
      return;
    }
    if (!can(name)) return;
    let next: string[] | undefined;
    let ops: Op[] = [];
    switch (name) {
      case "copy":
      case "cut": {
        clipboard = {
          from: drawing.id,
          elements: structuredClone(drawing.elements.filter((element) => chosen.includes(element.id))),
          pasted: 0,
        };
        hooks.hint(`${clipboard.elements.length} copied. Ctrl+V pastes them.`, false);
        if (name === "copy") return;
        ops = removeOps(sceneId, drawing, chosen);
        next = [];
        break;
      }
      case "paste": {
        const from = clipboard as NonNullable<typeof clipboard>;
        const offset = COPY_OFFSET * (from.pasted + (from.from === drawing.id ? 1 : 0));
        const copy = copyOps(live, drawing, from.elements, offset);
        ops = copy.ops;
        next = copy.ids;
        break;
      }
      case "duplicate": {
        const copy = duplicateOps(live, drawing, chosen);
        ops = copy.ops;
        next = copy.ids;
        break;
      }
      case "delete":
        ops = removeOps(sceneId, drawing, chosen);
        next = [];
        break;
      case "group":
        ops = groupOps(live, drawing, chosen);
        break;
      case "ungroup":
        ops = ungroupOps(sceneId, drawing, chosen);
        break;
      case "lock":
      case "unlock":
        ops = lockOps(sceneId, drawing, chosen, name === "lock");
        break;
      default:
        ops = orderOps(sceneId, drawing, chosen, name);
    }
    if (ops.length === 0 || !report(hooks.act(ops))) return;
    if (name === "paste" && clipboard) clipboard.pasted++;
    if (next) setChosen(next);
    renderBar(true);
    const again = bar.element.querySelector<HTMLButtonElement>(`[data-draw-cmd="${name}"]:not([disabled])`);
    again?.focus({ preventScroll: true });
  }

  function closeMenu() {
    menu?.remove();
    menu = undefined;
  }

  function openMenu(clientX: number, clientY: number) {
    closeMenu();
    const origin = host.getBoundingClientRect();
    menu = drawMenu(can, command);
    menu.style.left = `${clientX - origin.left}px`;
    menu.style.top = `${clientY - origin.top}px`;
    menu.addEventListener("pointerdown", (event) => event.stopPropagation());
    overlay.append(menu);
    menu.querySelector<HTMLElement>("[data-draw-cmd]")?.focus({ preventScroll: true });
  }

  /** Types the words of an element in place: a text's text, or another's label. */
  function editText(id: string) {
    const drawing = drawingOf();
    const element = drawing?.elements.find((candidate) => candidate.id === id);
    if (!drawing || !element || !WORDED.has(element.kind)) return;
    endText(true);
    const isText = element.kind === "text";
    const field = h("textarea", {
      class: "ed-draw-text",
      "data-el-text": id,
      rows: isText ? 3 : 1,
      spellcheck: true,
      "aria-label": isText ? "Text" : "Label",
    });
    field.value = element.kind === "text" ? element.text : "label" in element ? (element.label ?? "") : "";
    const f = frameOfView();
    if (f) {
      const origin = host.getBoundingClientRect();
      const b = boxOf(drawing, element);
      const width = Math.max(140, b.w * f.scale);
      const height = isBoxed(element) ? Math.max(32, b.h * f.scale) : 36;
      field.style.left = `${f.left - origin.left + (b.x + b.w / 2) * f.scale - width / 2}px`;
      field.style.top = `${f.top - origin.top + (b.y + b.h / 2) * f.scale - height / 2}px`;
      field.style.width = `${width}px`;
      field.style.height = `${height}px`;
    }
    field.addEventListener("pointerdown", (event) => event.stopPropagation());
    field.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        endText(false);
      } else if (event.key === "Enter" && (!isText || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        endText(true);
      }
    });
    field.addEventListener("blur", () => endText(true));
    typing = field;
    overlay.append(field);
    field.focus({ preventScroll: true });
    field.select();
    hooks.hint(
      isText
        ? "Type the text. Ctrl+Enter keeps it, Escape leaves it as it was."
        : "Type the label. Enter keeps it.",
      false,
    );
  }

  /** Puts away the words being typed, keeping them in the deck when `keep` is true. */
  function endText(keep: boolean) {
    const field = typing;
    if (!field) return;
    typing = undefined;
    field.remove();
    const drawing = drawingOf();
    const id = field.dataset.elText;
    const element = drawing?.elements.find((candidate) => candidate.id === id);
    if (!keep || !drawing || !element || sceneId === undefined) return;
    const value = field.value;
    let set: Record<string, unknown>;
    if (element.kind === "text") {
      if (value.trim() === "" || value === element.text) {
        if (value.trim() === "") hooks.hint("A text needs some words; Delete removes it instead.", true);
        return;
      }
      set = { text: value };
    } else {
      const before = "label" in element ? (element.label ?? "") : "";
      if (value === before) return;
      set = { label: value.trim() === "" ? null : value };
    }
    report(hooks.act([{ op: "element.set", scene: sceneId, block: drawing.id, id: element.id, set } as Op]));
  }

  function open(id: string) {
    const block = scene()?.blocks.find((candidate) => candidate.id === id);
    if (!block || !isDrawing(block)) return;
    if (current !== id) close();
    current = id;
    chosen = [];
    tool = "select";
    const node = nodeOf(id);
    node?.setAttribute("data-drawing-open", "");
    node?.setAttribute("data-draw-tool", tool);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onOutside, true);
    hooks.opened?.(id);
    hooks.hint("Drawing open: click an element to choose it, drag to move it. Escape leaves.", false);
    place();
    renderBar(true);
  }

  function close() {
    if (current === undefined) return;
    finish(false);
    endText(true);
    closeMenu();
    const id = current;
    const node = nodeOf(id);
    node?.removeAttribute("data-drawing-open");
    node?.removeAttribute("data-chosen-elements");
    node?.removeAttribute("data-draw-tool");
    current = undefined;
    chosen = [];
    tool = "select";
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onOutside, true);
    layer.hidden = true;
    bar.element.hidden = true;
    hooks.opened?.(undefined);
    hooks.hint("", false);
  }

  /** A press anywhere off the open drawing and its handles closes it. */
  function onOutside(event: PointerEvent) {
    if (!(event.target instanceof Element) || current === undefined) return;
    if (menu && !menu.contains(event.target)) closeMenu();
    const node = nodeOf(current);
    if (node?.contains(event.target) || ours(event.target)) return;
    // The bars and panels beside the slide work on what is chosen, so a press there keeps the drawing open.
    if (!host.contains(event.target)) return;
    close();
  }

  function onKey(event: KeyboardEvent) {
    const drawing = drawingOf();
    if (!drawing || sceneId === undefined || typesInto(event.target)) return;
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
    const key = event.key.toLowerCase();
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Escape") {
      take();
      if (menu) closeMenu();
      else if (gesture?.live) finish(false);
      else if (tool !== "select") setTool("select");
      else if (chosen.length > 0) setChosen([]);
      else {
        const id = current as string;
        close();
        nodeOf(id)?.focus({ preventScroll: true });
      }
      return;
    }
    if (mod && key === "a") {
      take();
      setChosen(drawing.elements.map((element) => element.id));
      return;
    }
    if (mod && !event.shiftKey && (key === "c" || key === "x")) {
      if (chosen.length === 0) return;
      take();
      command(key === "c" ? "copy" : "cut");
      return;
    }
    if (mod && !event.shiftKey && key === "v") {
      if (!can("paste")) return;
      take();
      command("paste");
      return;
    }
    if (mod && key === "g") {
      take();
      command(event.shiftKey ? "ungroup" : "group");
      return;
    }
    if (mod && event.shiftKey && key === "l") {
      take();
      command(can("lock") ? "lock" : "unlock");
      return;
    }
    if (mod && (event.code === "BracketRight" || event.code === "BracketLeft")) {
      take();
      const up = event.code === "BracketRight";
      command(event.shiftKey ? (up ? "front" : "back") : up ? "forward" : "backward");
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey) {
      const picked = (Object.keys(TOOL_LABEL) as Tool[]).find(
        (name) => TOOL_LABEL[name].key.toLowerCase() === key,
      );
      if (picked) {
        take();
        setTool(picked);
        return;
      }
      if (event.key === "Enter" && chosen.length === 1) {
        take();
        editText(chosen[0] as string);
        return;
      }
    }
    const arrows: Record<string, Point> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const arrow = arrows[event.key];
    // With the drawing open these keys are about its elements, never the whole block, even with none chosen.
    if (chosen.length === 0) {
      if ((arrow && !mod) || event.key === "Delete" || event.key === "Backspace" || (mod && key === "d"))
        take();
      return;
    }
    if (arrow && !mod && !event.altKey) {
      take();
      const step = event.shiftKey ? ELEMENT_NUDGE_BIG : ELEMENT_NUDGE;
      const ops = moveOps(sceneId, drawing, chosen, arrow[0] * step, arrow[1] * step);
      if (ops.length === 0) return;
      const now = Date.now();
      if (now - lastNudge > NUDGE_RUN_MS) nudgeRun++;
      lastNudge = now;
      report(hooks.act(ops, { coalesce: `element-nudge:${sceneId}:${current}:${nudgeRun}` }));
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && !mod) {
      take();
      command("delete");
      return;
    }
    if (mod && !event.shiftKey && key === "d") {
      take();
      if (!event.repeat) command("duplicate");
    }
  }

  /** The ops a creation gesture would apply if it ended at `at`, and what to show for it while it lasts. */
  function creation(g: Gesture, drawing: DrawingBlock, at: Point): { ops: Op[]; shown: Op[] } {
    const add = (element: DrawingElement): Op =>
      ({ op: "element.add", scene: sceneId, block: drawing.id, element }) as Op;
    const view = viewOf(drawing);
    if (g.tool === "pen") {
      g.points?.push(at);
      const d = smoothPath(simplify(g.points ?? [], 1.5), view);
      return { ops: [], shown: d ? [add(newPath(g.id as string, d))] : [] };
    }
    if (g.tool === "connector") {
      const to = boxedAt(drawing, at, g.start);
      if (to !== undefined) {
        const ops = [add(newConnector(g.id as string, g.start as string, to))];
        return { ops, shown: ops };
      }
      const start = drawing.elements.find((element) => element.id === g.start);
      if (!start || !isBoxed(start)) return { ops: [], shown: [] };
      const from: Point = [start.x + start.w / 2, start.y + start.h / 2];
      const end: Point = [Math.max(0, Math.min(view.w, at[0])), Math.max(0, Math.min(view.h, at[1]))];
      const line = newElement("arrow", g.id as string, from, end, view);
      return { ops: [], shown: line ? [add(line)] : [] };
    }
    const element = newElement(g.tool as Tool, g.id as string, g.from, at, view);
    const ops = element ? [add(element)] : [];
    return { ops, shown: ops };
  }

  function move(event: PointerEvent) {
    const g = gesture;
    const drawing = drawingOf();
    if (!g || !drawing || sceneId === undefined) return;
    if (!g.live) {
      if (Math.hypot(event.clientX - g.x, event.clientY - g.y) < DRAG_THRESHOLD) return;
      g.live = true;
      host.dataset.drawing = g.kind;
      getSelection()?.removeAllRanges();
    }
    const at = toView(event.clientX, event.clientY);
    if (!at) return;
    g.last = at;
    const d: Point = [at[0] - g.from[0], at[1] - g.from[1]];
    if (g.kind === "marquee") {
      const box = {
        x: Math.min(g.from[0], at[0]),
        y: Math.min(g.from[1], at[1]),
        w: Math.abs(d[0]),
        h: Math.abs(d[1]),
      };
      const f = frameOfView();
      const origin = host.getBoundingClientRect();
      if (f) {
        marquee.hidden = false;
        marquee.style.left = `${f.left - origin.left + box.x * f.scale}px`;
        marquee.style.top = `${f.top - origin.top + box.y * f.scale}px`;
        marquee.style.width = `${box.w * f.scale}px`;
        marquee.style.height = `${box.h * f.scale}px`;
      }
      const inside = drawing.elements
        .filter((element) => {
          const b = boxOf(drawing, element);
          return b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h;
        })
        .flatMap((element) => withGroup(drawing, element.id));
      setChosen([...g.kept, ...inside]);
      return;
    }
    let ops: Op[] = [];
    let shown: Op[] | undefined;
    if (g.kind === "create") ({ ops, shown } = creation(g, drawing, at));
    if (g.kind === "move") {
      const f = frameOfView();
      const snap =
        event.altKey || !f
          ? { dx: d[0], dy: d[1], guides: { x: [], y: [] } }
          : snapMove(drawing, chosen, d[0], d[1], SNAP_PX / f.scale);
      ops = moveOps(sceneId, drawing, chosen, snap.dx, snap.dy);
      showGuides(snap.guides);
    }
    const element = drawing.elements.find((candidate) => candidate.id === chosen[0]);
    if (g.kind === "point" && element?.kind === "line") {
      const view = viewOf(drawing);
      const points = element.points.map(
        (point, index): Point =>
          index === g.index
            ? [round(Math.max(0, Math.min(view.w, at[0]))), round(Math.max(0, Math.min(view.h, at[1])))]
            : [point[0], point[1]],
      );
      ops = [{ op: "element.set", scene: sceneId, block: drawing.id, id: element.id, set: { points } } as Op];
    }
    if (element && isBoxed(element) && (g.kind === "resize" || g.kind === "turn")) {
      const box = { x: element.x, y: element.y, w: element.w, h: element.h };
      if (g.kind === "resize") {
        const next = keptIn(resizedElement(box, element.rotate ?? 0, g.corner as Corner, d), viewOf(drawing));
        ops = [
          { op: "element.set", scene: sceneId, block: drawing.id, id: element.id, set: { ...next } } as Op,
        ];
      } else {
        const cx = box.x + box.w / 2;
        const cy = box.y + box.h / 2;
        // Straight up is no turn: the knob sits above the box.
        let angle = (Math.atan2(at[1] - cy, at[0] - cx) * 180) / Math.PI + 90;
        if (!event.altKey) angle = Math.round(angle / TURN_STEP) * TURN_STEP;
        angle = round(((((angle + 180) % 360) + 360) % 360) - 180);
        ops = [
          {
            op: "element.set",
            scene: sceneId,
            block: drawing.id,
            id: element.id,
            set: { rotate: angle === 0 ? null : angle },
          } as Op,
        ];
      }
    }
    const doc = trial(shown ?? ops);
    // A change the deck would refuse is not shown, and not kept: the last one it would take stays.
    if (!doc) return;
    g.ops = ops;
    paint(doc);
    place(doc);
  }

  function swallowClick() {
    const stop = (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", stop, true), 0);
  }

  /** After a creation tool drew an element: it is chosen, the tool goes back to Select, and a text is typed in. */
  function created(id: string) {
    setChosen([id]);
    setTool("select");
    const element = drawingOf()?.elements.find((candidate) => candidate.id === id);
    if (element?.kind === "text") editText(id);
  }

  function finish(commit: boolean) {
    const g = gesture;
    if (!g) return;
    gesture = undefined;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    host.removeAttribute("data-drawing");
    marquee.hidden = true;
    guides.replaceChildren();
    if (!g.live) {
      // A click with a tool that draws boxes or lines makes one of a set size.
      if (g.kind === "create" && commit && g.ops.length > 0 && report(hooks.act(g.ops)))
        created(g.id as string);
      else if (g.kind === "create" && commit && g.tool === "connector")
        hooks.hint("Drag from one shape to another to connect them.", false);
      return;
    }
    swallowClick();
    if (g.kind === "marquee") return;
    if (g.kind === "create" && g.tool === "pen") {
      const drawing = drawingOf();
      const d = drawing ? penPath(g.points ?? [], viewOf(drawing)) : undefined;
      g.ops =
        drawing && d
          ? [
              {
                op: "element.add",
                scene: sceneId,
                block: drawing.id,
                element: newPath(g.id as string, d),
              } as Op,
            ]
          : [];
    }
    if (g.kind === "create" && g.tool === "connector" && g.ops.length === 0 && commit)
      hooks.hint("A connector ends on a shape or a text: let go over one.", true);
    if (commit && g.ops.length > 0 && report(hooks.act(g.ops))) {
      if (g.kind === "create") created(g.id as string);
      return;
    }
    // Put back what was drawn while the pointer moved.
    paint();
    place();
  }

  const onUp = () => finish(true);
  const onCancel = () => finish(false);

  function begin(event: PointerEvent, kind: Gesture["kind"], extra: Partial<Gesture> = {}) {
    const from = toView(event.clientX, event.clientY);
    if (!from) return;
    event.preventDefault();
    event.stopPropagation();
    gesture = {
      kind,
      x: event.clientX,
      y: event.clientY,
      from,
      live: false,
      ops: [],
      kept: event.shiftKey ? [...chosen] : [],
      ...extra,
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  /** Starts drawing with the tool that is picked: a shape, a text, a line, a connector or a pen stroke. */
  function startCreating(event: PointerEvent, drawing: DrawingBlock) {
    const live = scene();
    const from = toView(event.clientX, event.clientY);
    if (!live || !from || sceneId === undefined) return;
    const word = tool === "rect" ? "box" : tool === "pen" ? "stroke" : tool;
    const id = elementId(live, drawing, word);
    if (tool === "connector") {
      const start = boxedAt(drawing, from);
      if (start === undefined) {
        event.preventDefault();
        event.stopPropagation();
        hooks.hint("A connector starts on a shape or a text: press on one and drag to another.", true);
        return;
      }
      begin(event, "create", { tool, id, start });
      return;
    }
    const element = newElement(tool, id, from, from, viewOf(drawing));
    const ops = element ? [{ op: "element.add", scene: sceneId, block: drawing.id, element } as Op] : [];
    begin(event, "create", { tool, id, points: [from] });
    if (gesture) gesture.ops = ops;
  }

  function onPress(event: PointerEvent) {
    if (event.button !== 0 || gesture || current === undefined || !(event.target instanceof Element)) return;
    const target = event.target;
    if (menu && !menu.contains(target)) closeMenu();
    if (bar.element.contains(target) || menu?.contains(target) || typing?.contains(target)) return;
    const handle = target.closest<HTMLElement>("[data-el-handle]");
    if (handle && layer.contains(handle)) {
      begin(event, "resize", { corner: handle.dataset.elHandle as Corner });
      return;
    }
    const point = target.closest<HTMLElement>("[data-el-point]");
    if (point && layer.contains(point)) {
      begin(event, "point", { index: Number(point.dataset.elPoint) });
      return;
    }
    if (target.closest("[data-el-turn]") && layer.contains(target)) {
      begin(event, "turn");
      return;
    }
    const node = nodeOf(current);
    if (!node?.contains(target)) return;
    const drawing = drawingOf();
    if (!drawing) return;
    if (tool !== "select") {
      startCreating(event, drawing);
      return;
    }
    const hit = target.closest<SVGElement>("[data-el]")?.dataset.el;
    if (hit === undefined) {
      if (!event.shiftKey) setChosen([]);
      begin(event, "marquee");
      return;
    }
    const members = withGroup(drawing, hit);
    if (event.shiftKey) {
      const on = chosen.includes(hit);
      setChosen(on ? chosen.filter((id) => !members.includes(id)) : [...chosen, ...members]);
      // Shift with a press only changes what is chosen; dragging what was taken away would surprise.
      if (on) return;
    } else if (!chosen.includes(hit)) setChosen(members);
    begin(event, "move");
  }

  /** A double-click on an element of the open drawing types in it. */
  function onDouble(event: MouseEvent) {
    if (current === undefined || !(event.target instanceof Element)) return;
    if (!nodeOf(current)?.contains(event.target)) return;
    const hit = event.target.closest<HTMLElement>("[data-el]")?.dataset.el;
    if (hit === undefined) return;
    event.preventDefault();
    setChosen([hit]);
    editText(hit);
  }

  /** A right-click on the open drawing shows what can be done with what is chosen, choosing what it is on first. */
  function onMenu(event: MouseEvent) {
    if (current === undefined || !(event.target instanceof Element)) return;
    const drawing = drawingOf();
    if (!drawing || !nodeOf(current)?.contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    const hit = event.target.closest<HTMLElement>("[data-el]")?.dataset.el;
    if (hit !== undefined && !chosen.includes(hit)) setChosen(withGroup(drawing, hit));
    openMenu(event.clientX, event.clientY);
  }

  // In the capture phase, ahead of the drags of whole blocks, which a press inside an open drawing is not for.
  host.addEventListener("pointerdown", onPress, true);
  host.addEventListener("dblclick", onDouble);
  host.addEventListener("contextmenu", onMenu, true);
  overlay.append(layer, bar.element);

  return {
    open,
    close,
    get current() {
      return current;
    },
    get chosen() {
      return chosen;
    },
    get tool() {
      return tool;
    },
    choose: (ids) => setChosen(ids),
    draw(next) {
      finish(false);
      sceneId = next?.id;
      if (current === undefined) return;
      const drawing = drawingOf();
      if (!drawing) {
        close();
        return;
      }
      const node = nodeOf(current);
      node?.setAttribute("data-drawing-open", "");
      node?.setAttribute("data-draw-tool", tool);
      setChosen(chosen);
    },
    place: () => place(),
    destroy() {
      close();
      host.removeEventListener("pointerdown", onPress, true);
      host.removeEventListener("dblclick", onDouble);
      host.removeEventListener("contextmenu", onMenu, true);
      layer.remove();
      bar.element.remove();
    },
  };
}
