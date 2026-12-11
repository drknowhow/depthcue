import {
  type ApplyResult,
  type Block,
  blockStylesOf,
  kindOf,
  readsMarkup,
  type Scene,
  type Session,
  shownText,
  TEXT_LIMITS,
  TEXT_ROLES,
} from "@depthcue/core";
import { h } from "@depthcue/player";
import { builtInsLoaded } from "./brandchecks.ts";
import { type Canvas, SUMMARY_LIMIT } from "./canvas.ts";
import { addedRow, CHART_ROWS_MAX, sortedRows } from "./chart.ts";
import { dataPanel } from "./chartpanel.ts";
import {
  buildChip,
  type Chip,
  docked,
  fillChip,
  fitPopover,
  focusInto,
  hidePopover,
  showPopover,
  standBeside,
} from "./chip.ts";
import { afterWhenMoving, removeBlock, removeClaim } from "./cleanup.ts";
import { type CueBook, measureClip, videoOf } from "./cues.ts";
import type { CueTools } from "./cuespanel.ts";
import { actionButton, type Edits, problemOf } from "./fields.ts";
import { createFormatBar, type FormatBar } from "./formatbar.ts";
import { framePanel } from "./framepanel.ts";
import { notLoaded, PARTS, type Part, type Parts, withPart } from "./lazy.ts";
import {
  chartPanel,
  citePanel,
  clipPanel,
  contentsPanel,
  drawingPanel,
  evidencePanel,
  hasAltPrompt,
  imagePanel,
  linkPanel,
  type Panel,
  type PanelHost,
  panelHost,
  replaceImage,
} from "./panels.ts";
import { nudged } from "./pin.ts";
import { restingBox } from "./snap.ts";
import { tablePanel } from "./tablepanel.ts";
import { describeBlock, PICTURE, type PictureAction, ROLE_LABEL, type TextRole } from "./templates.ts";
import { stylePanel } from "./textpanel.ts";

/** How far the toolbar floats from the block it belongs to, in pixels. */
const GAP = 8;

/** A text is near its limit from this share of it. */
const NEAR = 0.9;

/** Arrow keys pressed within this long of each other move a block in one undo step. */
const NUDGE_RUN_MS = 1000;

type Text = Extract<Block, { type: "text" }>;

/** What the toolbar is for: a piece of text, the claim, or a block that has no text of its own to set. */
type Target =
  | { kind: "text"; scene: Scene; block: Text }
  | { kind: "claim"; scene: Scene; id: string }
  | { kind: "block"; scene: Scene; block: Block };

const idOf = (target: Target) => (target.kind === "claim" ? target.id : target.block.id);

export interface Spot {
  left: number;
  top: number;
  side: "above" | "below" | "inside";
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a toolbar of `size` goes against a block, all in pixels from the slide's top left corner: above the block,
 * lined up with its left edge, or below it when there is no room above. A block that fills the slide leaves no room
 * on either side, so the toolbar sits inside its top edge.
 */
export function placeToolbar(
  anchor: Box,
  host: { width: number; height: number },
  size: { width: number; height: number },
  gap = GAP,
): Spot {
  const left = Math.min(Math.max(anchor.left, 0), Math.max(0, host.width - size.width));
  const above = anchor.top - size.height - gap;
  if (above >= 0) return { left, top: above, side: "above" };
  const below = anchor.top + anchor.height + gap;
  if (below + size.height <= host.height) return { left, top: below, side: "below" };
  return { left, top: 0, side: "inside" };
}

export interface ToolbarHooks {
  /** How the toolbar changes the deck: `act` for a click or a choice, `type` for a keystroke in one of its fields. */
  edits: Edits;
  /** Says why a change was refused, or clears the message when `text` is undefined. */
  problem(text: string | undefined): void;
  /** Stores a file in the deck and answers with its path. Rejects with a message the person can read. */
  upload(file: File): Promise<string>;
  /** Nothing should stay chosen. */
  deselect(): void;
  /** Choose this block and put the keyboard on it. */
  goTo(id: string): void;
  /** Give the keyboard back to the chosen block. */
  focusBlock(id: string): void;
  /** Opens where the scene's sources are added and edited. */
  openSources(): void;
  /** Opens the image library to choose a file for an image. `back` puts the keyboard where it was. */
  library?(choose: (asset: string) => void, back: () => void): void;
  /** The cues of the clips, which are kept in files beside the videos. */
  cues: CueBook;
  /** Where the editor of a clip's cues and the Style menu are fetched from, the first time they are wanted. */
  parts?: Pick<Parts, "cues" | "brand" | "picture">;
}

export interface Toolbar {
  readonly element: HTMLElement;
  /**
   * Shows the toolbar for the chosen block or claim of a scene, brings it up to date, or hides it. `typing` is true
   * while a keystroke in one of the toolbar's own fields is being applied, so that field is not drawn again.
   */
  render(sceneId: string, id: string | undefined, typing?: boolean): void;
  /** Puts the toolbar against its block again. */
  place(): void;
  /** Takes the length of what is typed on the slide, which the document does not have when it is refused. */
  typed(id: string, length: number, limit: number): void;
  /** Takes a block out of its scene as one undo step, and moves on to its neighbour. */
  remove(id: string): void;
  /** Pins a block of the scene where it is, or puts a pinned one back in its layout's slot. */
  togglePin(id: string): void;
  /** Moves a pinned block by `dx` and `dy` percent of the slide. Presses close together are one undo step. */
  nudge(id: string, dx: number, dy: number): void;
  /**
   * Stores a file and points the image at it, which also starts its alt text over. When the person is still on that
   * image afterwards, its Edit popover opens on the alt text. True when the image was replaced.
   */
  replaceImage(id: string, file: File): Promise<boolean>;
  /**
   * Opens the popover of the chosen block's chip called `name`, with the keyboard on the cell of the grid in it, or on
   * its first control. False when the block is not the one chosen or has no such chip.
   */
  openPanel(id: string, name: string): boolean;
  /** Runs `then` with the picture tools, fetched the first time they are wanted; says so when they do not arrive. */
  withPicture(then: (module: NonNullable<Parts["picture"]["ready"]>) => void): void;
  /** Does a picture command to an image of the scene on show: crop mode, fit, fill, reset, or a slide background. */
  picture(action: PictureAction, id: string): void;
  /** Moves the keyboard into the toolbar. False when there is no toolbar to go to. */
  focus(): boolean;
  /** Puts away a popover that is open in the inspector, before the inspector is shown or hidden. */
  undock(): void;
  destroy(): void;
}

function resolve(scene: Scene, id: string): Target | undefined {
  if (scene.summary?.id === id) return { kind: "claim", scene, id };
  const block = scene.blocks.find((candidate) => candidate.id === id);
  if (!block) return undefined;
  return block.type === "text" ? { kind: "text", scene, block } : { kind: "block", scene, block };
}

/**
 * The toolbar that floats against the chosen block of the slide. Text has its role, a count against the limit and
 * a remove button; every kind of block also has chips that open a popover for what the slide cannot show, such as
 * a chart's rows or the sources a block cites. It is built when the choice changes and brought up to date after
 * that, so a control keeps the keyboard while the deck changes under it.
 */
export function createToolbar(
  session: Session,
  canvas: Pick<Canvas, "element" | "nodeOf" | "measure" | "drawIn">,
  hooks: ToolbarHooks,
): Toolbar {
  const element = h("div", { class: "ed-toolbar", role: "toolbar", hidden: true });
  /** `rich` is true for a text of a scene that reads markup, which has the format bar; upgrading the scene builds it. */
  let shown: { id: string; kind: Target["kind"]; rich: boolean } | undefined;
  /** The scene the keyboard is in, which `remove` acts on: ids repeat from one scene to the next. */
  let sceneId = "";
  let frame: number | undefined;

  // The parts of whichever toolbar is built. Each is only set for the kinds that have it.
  let role: HTMLSelectElement | undefined;
  let count: HTMLElement | undefined;
  let label: HTMLElement | undefined;
  let chips: Chip[] = [];
  let moves: HTMLButtonElement[] = [];
  /** An image's Crop, Fill and Reset buttons. */
  let picTools: HTMLButtonElement[] = [];
  /** A chart's Add bar and Sort buttons, which are built only for a chart. */
  let barTools: { add: HTMLButtonElement; sort: HTMLButtonElement } | undefined;
  /** The Layout and Free buttons, which a text and a block have and the claim does not. */
  let placement: { layout: HTMLButtonElement; free: HTMLButtonElement } | undefined;
  /** The row of formatting controls under a rich text's toolbar, shown while the keyboard is in the text. */
  let formatBar: FormatBar | undefined;
  let open: Chip | undefined;
  let lastNudge = 0;
  let nudgeRun = 0;

  const scene = (id: string) => session.doc.scenes[id];
  const parts = hooks.parts ?? PARTS;

  function report(result: ApplyResult) {
    hooks.problem(result.ok ? undefined : problemOf(result));
    return result.ok;
  }

  const host: PanelHost = panelHost(session, {
    edits: hooks.edits,
    upload: hooks.upload,
    problem: hooks.problem,
    close: () => closePop(),
    openSources: hooks.openSources,
    // The popover is put away while the library is open, and the keyboard goes back to its chip when it is shut.
    ...(hooks.library && {
      library(choose) {
        const chip = open;
        closePop();
        hooks.library?.(choose, () => chip?.button.focus());
      },
    }),
  });

  /** Crop mode, the focus point and the other picture tools are a part of their own, fetched the first time they are used. */
  const withPicture: Toolbar["withPicture"] = (then) =>
    withPart(parts.picture, then, () => hooks.problem(notLoaded("the picture tools")));
  const picture = (action: PictureAction, id: string) =>
    withPicture((module) => module.run({ session, canvas, hooks, scene: sceneId }, action, id));

  /** The video of a clip is on the slide only while the clip is drawn, so it is looked for each time it is needed. */
  const videoFor = (id: string) => videoOf(canvas.nodeOf(id));
  const cueTools: CueTools = {
    book: hooks.cues,
    playhead: (id) => videoFor(id)?.currentTime,
    measure(id) {
      const video = videoFor(id);
      return video ? measureClip(video) : Promise.resolve(undefined);
    },
    seek(id, seconds) {
      const video = videoFor(id);
      if (video) video.currentTime = seconds;
    },
  };

  /**
   * A chip whose popover holds a part of its own: the chip is there at once, and what is in it once the part is in. The
   * first fill fetches it; one that did not arrive says so in the popover, and choosing the block again retries.
   */
  function partChip<M>(
    from: Part<M>,
    what: string,
    id: string,
    shape: Pick<Panel, "name" | "label" | "title">,
    make: (module: M) => Pick<Panel, "body" | "fill" | "state">,
  ): Panel {
    const body = h("div", { class: "ed-part" }, "Loading…");
    let real: Pick<Panel, "body" | "fill" | "state"> | undefined;
    let tried = false;
    return {
      ...shape,
      body,
      fill(current, typing) {
        if (!real && !tried) {
          tried = true;
          let late = false;
          withPart(
            from,
            (module) => {
              real = make(module);
              body.replaceChildren(real.body);
              // A part that came late finds its chip's count and popover drawn without it. Only that chip is drawn
              // again: drawing the whole bar would rebuild the other popovers and lose the selection in their fields.
              const live = scene(sceneId);
              const chip =
                late && live && shown?.id === id
                  ? chips.find((candidate) => candidate.panel.name === shape.name)
                  : undefined;
              if (chip && live) fillChip(chip, live, false);
            },
            () => {
              body.textContent = notLoaded(what);
            },
          );
          late = true;
        }
        real?.fill(current, typing);
      },
      state: (current) => real?.state?.(current) ?? { badge: "", title: shape.title },
    };
  }

  /**
   * The Style chip of a block: what a text has of its own (size, alignment, color), then the deck's styles for the
   * block's kind, from the part that draws them. A block with neither has no chip.
   */
  function styleChip(block: Block, own?: Panel): Panel | undefined {
    const kind = kindOf(block);
    // Until Depthcue's own styles are in, a block may have some, so the chip is there and opening it fetches them.
    const styled =
      !builtInsLoaded() ||
      Object.values(blockStylesOf(session.doc)).some((style) =>
        (style.for as readonly string[]).includes(kind),
      );
    const inScene = sceneId;
    const styles =
      styled &&
      partChip(
        parts.brand,
        "the styles",
        block.id,
        { name: "style", label: "Style", title: "The style of this block" },
        (module) => {
          const section = module.styleSection(session, inScene, () => [block.id], host.run);
          return { body: section.body, fill: (_scene, typing) => section.fill(typing) };
        },
      );
    if (!own || !styles) return own || styles || undefined;
    return {
      ...own,
      body: h("div", {}, own.body, styles.body),
      fill(current, typing) {
        own.fill(current, typing);
        styles.fill(current, typing);
      },
    };
  }

  function closePop(giveBack = false) {
    if (!open) return;
    const chip = open;
    open = undefined;
    hidePopover(chip);
    if (giveBack) chip.button.focus();
  }

  /** Keeps the open popover inside the slide, opening it upward when the toolbar is below its block. */
  function fitPop() {
    if (!open) return;
    const slide = canvas.element.getBoundingClientRect();
    fitPopover(open.pop, slide, element.dataset.side === "below");
    // A chart's data is edited with the chart in view, so its popover stands beside the chart where there is room.
    const anchor = shown && open.panel.name === "data" ? canvas.nodeOf(shown.id) : undefined;
    if (anchor) standBeside(open.pop, restingBox(anchor), slide);
  }

  function openPop(chip: Chip, focus?: HTMLElement | null) {
    closePop();
    open = chip;
    showPopover(chip, focus);
    fitPop();
  }

  function chipFor(panel: Panel): Chip {
    const chip = buildChip(panel);
    chip.pop.classList.add("ed-dock");
    // In the inspector an open popover stays open: pressing its chip again goes into it.
    chip.button.addEventListener("click", () => {
      if (open !== chip) openPop(chip);
      else if (docked(chip.pop)) focusInto(chip.pop);
      else closePop();
    });
    return chip;
  }

  /** With the inspector open, a chosen block shows its first popover there, and the keyboard stays on the slide. */
  function dockFirst() {
    if (open) return;
    const first = chips.find((chip) => !chip.wrap.hidden);
    if (!first || !docked(first.pop)) return;
    open = first;
    first.pop.hidden = false;
    first.button.setAttribute("aria-expanded", "true");
  }

  function remove(id: string) {
    const current = scene(sceneId);
    if (!current) return;
    if (current.summary?.id === id) {
      if (report(hooks.edits.act(removeClaim(current)))) hooks.deselect();
      return;
    }
    const order = current.blocks.map((block) => block.id);
    const at = order.indexOf(id);
    const neighbour = order[at + 1] ?? order[at - 1];
    if (report(hooks.edits.act(removeBlock(current, id)))) {
      if (neighbour) hooks.goTo(neighbour);
      else hooks.deselect();
    }
  }

  async function replaceImageOf(id: string, file: File) {
    const inScene = sceneId;
    const replaced = await replaceImage(host, inScene, id, file);
    // The upload takes a moment, and the person may have gone on to something else by then.
    if (!replaced || shown?.id !== id || sceneId !== inScene) return replaced;
    const chip = chips.find((candidate) => hasAltPrompt(candidate.panel));
    if (chip && hasAltPrompt(chip.panel)) {
      openPop(chip);
      chip.panel.promptAlt();
    }
    return replaced;
  }

  /** Moves the block one place along the slide's order, which is also the order the layout fills its slots. */
  function moveButton(id: string, direction: -1 | 1) {
    const name = direction === -1 ? "earlier" : "later";
    const node = h(
      "button",
      {
        type: "button",
        class: "ed-tb-mini",
        "data-tb": `move-${name}`,
        "aria-label": `Move ${name}`,
        title: `Move ${name}`,
      },
      direction === -1 ? "←" : "→",
    );
    node.addEventListener("click", () => {
      const current = scene(sceneId);
      if (!current) return;
      const after = afterWhenMoving(
        current.blocks.map((block) => block.id),
        id,
        direction,
      );
      if (after === undefined) return;
      report(hooks.edits.act([{ op: "block.move", scene: current.id, id, after }]));
    });
    return node;
  }

  const blockIn = (id: string) => scene(sceneId)?.blocks.find((candidate) => candidate.id === id);

  /** Pins a block where it is on the slide now, so nothing moves until the person moves it. */
  function pin(id: string) {
    const block = blockIn(id);
    if (!block || block.frame) return;
    const frame = canvas.measure(id);
    if (!frame) {
      hooks.problem("That block is not on the slide, so there is nowhere to pin it. Choose it again.");
      return;
    }
    report(hooks.edits.act([{ op: "block.frame", scene: sceneId, id, frame }]));
  }

  function unpin(id: string) {
    if (!blockIn(id)?.frame) return;
    report(hooks.edits.act([{ op: "block.unframe", scene: sceneId, id }]));
  }

  function togglePin(id: string) {
    if (blockIn(id)?.frame) unpin(id);
    else pin(id);
  }

  function nudge(id: string, dx: number, dy: number) {
    const frame = blockIn(id)?.frame;
    if (!frame) return;
    const next = nudged(frame, dx, dy);
    // A block already at the edge it is pushed against has nothing to move, and nothing to undo.
    if (next.x === frame.x && next.y === frame.y) return;
    const now = Date.now();
    if (now - lastNudge > NUDGE_RUN_MS) nudgeRun++;
    lastNudge = now;
    report(
      hooks.edits.act([{ op: "block.frame", scene: sceneId, id, frame: next }], {
        coalesce: `nudge:${sceneId}:${id}:${nudgeRun}`,
      }),
    );
  }

  /** Layout puts the block in its layout's slot; Free pins it where it is, to be moved and resized on the slide. */
  function placementToggle(id: string) {
    const layout = h(
      "button",
      {
        type: "button",
        "data-tb": "layout",
        "aria-pressed": "true",
        title: "Keep the block in its layout's slot",
      },
      "Layout",
    );
    const free = h(
      "button",
      {
        type: "button",
        "data-tb": "free",
        "aria-pressed": "false",
        title: "Pin the block where it is, to move and resize it freely (P)",
      },
      "Free",
    );
    layout.addEventListener("click", () => unpin(id));
    free.addEventListener("click", () => pin(id));
    placement = { layout, free };
    return h("span", { class: "ed-seg", role: "group", "aria-label": "Placement" }, layout, free);
  }

  /** Adds a bar to a chart, or sorts its bars: the two chart changes that do not need a popover. */
  function barButtons(id: string) {
    const rowsOf = () => {
      const block = scene(sceneId)?.blocks.find((candidate) => candidate.id === id);
      return block?.type === "bar-chart" ? block.data : [];
    };
    const change = (data: ReturnType<typeof rowsOf>) =>
      report(hooks.edits.act([{ op: "block.set", scene: sceneId, id, set: { data } }]));
    return {
      add: actionButton("Add bar", () => change(addedRow(rowsOf())), { "data-tb": "add-bar" }),
      sort: actionButton("Sort", () => change(sortedRows(rowsOf())), {
        "data-tb": "sort-bars",
        title: "Sort the bars by value, largest first; again for smallest first",
      }),
    };
  }

  function removeButton(id: string, what: string) {
    const node = h("button", {
      type: "button",
      class: "ed-tb-remove",
      "data-tb": "remove",
      "aria-label": `Remove ${what}`,
      title: "Remove",
    });
    node.addEventListener("click", () => remove(id));
    return node;
  }

  /** What each kind of block can be asked for beyond what it shows, then the sources it cites. */
  function panelsFor(block: Block): Panel[] {
    const own = (): Panel[] => {
      switch (block.type) {
        case "bar-chart":
          return [chartPanel(host, sceneId, block.id)];
        case "chart":
          return [dataPanel(host, sceneId, block.id)];
        case "table":
          return [tablePanel(host, sceneId, block.id)];
        case "image":
          return [imagePanel(host, sceneId, block.id)];
        case "clip": {
          const inScene = sceneId;
          return [
            clipPanel(host, sceneId, block.id),
            partChip(
              parts.cues,
              "the cue editor",
              block.id,
              { name: "cues", label: "Cues", title: "Places to jump to in this clip" },
              (module) => module.cuesPanel(host, cueTools, inScene, block.id),
            ),
          ];
        }
        case "contents":
          return [contentsPanel(host, sceneId, block.id)];
        case "drawing":
          return [drawingPanel(host, sceneId, block.id, (id) => canvas.drawIn(id))];
        default:
          return [];
      }
    };
    const style = styleChip(block, block.type === "text" ? stylePanel(host, sceneId, block.id) : undefined);
    // A contents block cites no source and follows no link: it is built from the deck.
    const built = block.type === "contents";
    return [
      ...own(),
      ...(style ? [style] : []),
      framePanel(host, sceneId, block.id),
      ...(built ? [] : [citePanel(host, sceneId, block.id), linkPanel(host, sceneId, block.id)]),
    ];
  }

  function build(target: Target) {
    closePop();
    parts.picture.ready?.end();
    role = count = label = undefined;
    moves = [];
    picTools = [];
    barTools = undefined;
    placement = undefined;
    formatBar?.destroy();
    formatBar = undefined;
    const id = idOf(target);
    const controls: HTMLElement[] = [];
    const inScene = target.scene.id;
    sceneId = inScene;
    chips = (target.kind === "claim" ? [evidencePanel(host, inScene)] : panelsFor(target.block)).map(chipFor);

    if (target.kind === "text") {
      const select = h(
        "select",
        { "aria-label": "Text role", "data-tb": "role" },
        ...TEXT_ROLES.map((value) => h("option", { value }, ROLE_LABEL[value])),
      );
      select.addEventListener("change", () => {
        const live = scene(inScene);
        const block = live?.blocks.find((candidate) => candidate.id === id);
        const next = select.value as TextRole;
        if (!live || block?.type !== "text") return;
        const done = report(hooks.edits.act([{ op: "block.set", scene: live.id, id, set: { role: next } }]));
        // A refused role, such as text too long for a heading, leaves the block as it was.
        if (!done) select.value = block.role;
      });
      role = select;
      count = h("span", { class: "ed-tb-count", "data-tb": "count" });
      moves = [moveButton(id, -1), moveButton(id, 1)];
      // Only a scene that reads markup has formatting, so the bar is for it alone.
      if (readsMarkup(target.scene)) {
        // Placed at once, not a frame later: the bar grows the toolbar upward from its top edge, and until it is placed
        // the toolbar would sit over the text the pointer is on.
        formatBar = createFormatBar(canvas.element, placeNow, target.block.role === "body");
      }
      controls.push(
        select,
        count,
        ...moves,
        placementToggle(id),
        ...chips.map((chip) => chip.wrap),
        removeButton(id, "this text"),
        ...(formatBar ? [formatBar.element] : []),
      );
    } else if (target.kind === "claim") {
      count = h("span", { class: "ed-tb-count", "data-tb": "count" });
      controls.push(
        h("span", { class: "ed-tb-label" }, "Claim"),
        count,
        ...chips.map((chip) => chip.wrap),
        removeButton(id, "the claim"),
      );
    } else {
      label = h("span", { class: "ed-tb-label" }, describeBlock(target.block, 28));
      moves = [moveButton(id, -1), moveButton(id, 1)];
      barTools = target.block.type === "bar-chart" ? barButtons(id) : undefined;
      if (target.block.type === "image") {
        picTools = (["crop", "fill", "reset"] as const).map((action) => {
          const node: HTMLButtonElement = actionButton(
            PICTURE[action],
            () =>
              picture(action === "fill" && node.getAttribute("aria-pressed") === "true" ? "fit" : action, id),
            { "data-tb": action },
          );
          return node;
        });
      }
      const drawIn =
        target.block.type === "drawing"
          ? [
              actionButton("Edit drawing", () => canvas.drawIn(id), {
                "data-tb": "draw-in",
                title: "Work inside the drawing: draw, choose and change its elements (or double-click it)",
              }),
            ]
          : [];
      controls.push(
        label,
        ...drawIn,
        ...(barTools ? [barTools.add, barTools.sort] : []),
        ...picTools,
        ...moves,
        placementToggle(id),
        ...chips.map((chip) => chip.wrap),
        removeButton(id, "this block"),
      );
    }
    element.setAttribute(
      "aria-label",
      target.kind === "text" ? "Text options" : target.kind === "claim" ? "Claim options" : "Block options",
    );
    element.replaceChildren(...controls);
  }

  function showCount(length: number, limit: number) {
    if (!count) return;
    count.textContent = `${length} / ${limit}`;
    count.toggleAttribute("data-over", length > limit);
    // Near the limit the count is drawn to be noticed, before it is over.
    count.toggleAttribute("data-near", length <= limit && length >= limit * NEAR);
    count.setAttribute("aria-label", `${length} of ${limit} characters`);
  }

  function sync(target: Target, typing: boolean) {
    if (target.kind === "text") {
      const { block } = target;
      if (role) role.value = block.role;
      // The audience sees the words and not the markup, and the limit is about what they see.
      showCount(shownText(target.scene, block).length, TEXT_LIMITS[block.role]);
      formatBar?.lists(block.role === "body");
    } else if (target.kind === "claim") {
      showCount(target.scene.summary?.text.length ?? 0, SUMMARY_LIMIT);
    } else if (label) {
      label.textContent = describeBlock(target.block, 28);
      if (target.block.type === "image") {
        const { id, fit, crop, focus } = target.block;
        // A picture slot fills its box unless the block says otherwise.
        const cover = fit ? fit === "cover" : canvas.nodeOf(id)?.closest("[data-role=picture]");
        picTools[1]?.setAttribute("aria-pressed", String(Boolean(cover)));
        picTools[2]?.toggleAttribute("disabled", !(fit || crop || focus));
      }
    }
    if (barTools && target.kind === "block" && target.block.type === "bar-chart") {
      const full = target.block.data.length >= CHART_ROWS_MAX;
      barTools.add.disabled = full;
      barTools.add.title = full ? `A chart holds at most ${CHART_ROWS_MAX} bars.` : "";
      barTools.sort.disabled = target.block.data.length < 2;
    }
    // The first block cannot move earlier and the last cannot move later.
    if (target.kind !== "claim") {
      const order = target.scene.blocks.map((block) => block.id);
      const id = idOf(target);
      for (const [index, direction] of ([-1, 1] as const).entries()) {
        const node = moves[index];
        if (node) node.disabled = afterWhenMoving(order, id, direction) === undefined;
      }
    }
    if (placement && target.kind !== "claim") {
      const pinned = target.block.frame !== undefined;
      placement.layout.setAttribute("aria-pressed", String(!pinned));
      placement.free.setAttribute("aria-pressed", String(pinned));
    }
    for (const chip of chips) fillChip(chip, target.scene, typing);
    // A block put back in its slot has no position to show.
    if (open?.wrap.hidden) closePop();
  }

  function place() {
    frame = undefined;
    if (element.hidden || !shown) return;
    const anchor = canvas.nodeOf(shown.id);
    if (!anchor) return;
    const host = canvas.element.getBoundingClientRect();
    const box = restingBox(anchor);
    const spot = placeToolbar(
      { left: box.left - host.left, top: box.top - host.top, width: box.width, height: box.height },
      { width: host.width, height: host.height },
      { width: element.offsetWidth, height: element.offsetHeight },
    );
    element.style.left = `${Math.round(spot.left)}px`;
    element.style.top = `${Math.round(spot.top)}px`;
    element.dataset.side = spot.side;
    fitPop();
  }

  /** The block moves with every keystroke and every redraw, so placing waits for the next frame and happens once. */
  function soon() {
    if (frame === undefined) frame = requestAnimationFrame(place);
  }

  function placeNow() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    place();
  }

  function hide() {
    parts.picture.ready?.end();
    closePop();
    element.hidden = true;
    shown = undefined;
    delete element.dataset.side;
  }

  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !shown) return;
    event.stopPropagation();
    // Out of a docked popover the keyboard goes to its chip, and the popover stays in the inspector.
    const inside = open && event.target instanceof Node && open.pop.contains(event.target);
    if (open && inside && docked(open.pop)) open.button.focus();
    else if (open && !docked(open.pop)) closePop(true);
    else hooks.focusBlock(shown.id);
  });

  const onPointerDown = (event: PointerEvent) => {
    if (open && !docked(open.pop) && !(event.target instanceof Node && element.contains(event.target)))
      closePop();
  };
  document.addEventListener("pointerdown", onPointerDown);
  // A double click on a picture is the same as Crop.
  const onDouble = (event: MouseEvent) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-id]")?.dataset.id;
    if (id && blockIn(id)?.type === "image") picture("crop", id);
  };
  canvas.element.addEventListener("dblclick", onDouble);
  // The slide scales with the room it has, so a resized window or an opened panel moves every block.
  const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => soon());
  resized?.observe(canvas.element);

  return {
    element,
    render(inScene, id, typing = false) {
      sceneId = inScene;
      const current = scene(inScene);
      const target = current && id !== undefined ? resolve(current, id) : undefined;
      if (!target) {
        hide();
        return;
      }
      // A scene that is upgraded while its text is chosen gets the format bar the text did not have.
      const rich = readsMarkup(target.scene);
      if (!shown || shown.id !== idOf(target) || shown.kind !== target.kind || shown.rich !== rich) {
        build(target);
        shown = { id: idOf(target), kind: target.kind, rich };
        // The side is only known once the new target is placed, a frame from now. Until then it is not the old one.
        delete element.dataset.side;
      }
      sync(target, typing);
      element.hidden = false;
      dockFirst();
      soon();
    },
    place,
    typed(id, length, limit) {
      if (shown?.id === id) showCount(length, limit);
    },
    remove,
    togglePin,
    nudge,
    replaceImage: replaceImageOf,
    withPicture,
    picture,
    openPanel(id, name) {
      const chip = shown?.id === id ? chips.find((candidate) => candidate.panel.name === name) : undefined;
      if (!chip) return false;
      openPop(chip, chip.pop.querySelector<HTMLElement>("[data-cell][tabindex='0']"));
      return true;
    },
    undock() {
      if (open && docked(open.pop)) closePop();
    },
    focus() {
      if (element.hidden) return false;
      element.querySelector<HTMLElement>("select, button")?.focus();
      return true;
    },
    destroy() {
      document.removeEventListener("pointerdown", onPointerDown);
      canvas.element.removeEventListener("dblclick", onDouble);
      formatBar?.destroy();
      resized?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    },
  };
}
