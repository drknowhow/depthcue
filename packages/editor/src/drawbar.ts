import {
  ANCHOR_SIDES,
  type ApplyOptions,
  type ApplyResult,
  DRAW_COLORS,
  type DrawingBlock,
  type DrawingElement,
  isBoxed,
  LINE_DASHES,
  LINE_ENDS,
  LINE_ROUTES,
  type Op,
  SHAPES,
  TEXT_ALIGNS,
  TEXT_SIZES,
  TONES,
} from "@depthcue/core";
import { h } from "@depthcue/player";
import type { Tool } from "./drawops.ts";
import { problemOf } from "./fields.ts";

/** What the bar's buttons and the context menu ask the open drawing to do with what is chosen. */
export const COMMANDS = {
  cut: "Cut",
  copy: "Copy",
  paste: "Paste",
  duplicate: "Duplicate",
  group: "Group",
  ungroup: "Ungroup",
  lock: "Lock",
  unlock: "Unlock",
  front: "Bring to front",
  forward: "Bring forward",
  backward: "Send backward",
  back: "Send to back",
  delete: "Delete",
  done: "Done",
} as const;
export type Command = keyof typeof COMMANDS;

/** The keys that do each command while a drawing is open, as the bar's titles say them. */
const KEYS: Partial<Record<Command, string>> = {
  cut: "Ctrl+X",
  copy: "Ctrl+C",
  paste: "Ctrl+V",
  duplicate: "Ctrl+D",
  group: "Ctrl+G",
  ungroup: "Ctrl+Shift+G",
  lock: "Ctrl+Shift+L",
  unlock: "Ctrl+Shift+L",
  front: "Ctrl+Shift+]",
  forward: "Ctrl+]",
  backward: "Ctrl+[",
  back: "Ctrl+Shift+[",
  delete: "Delete",
  done: "Escape",
};

export const TOOL_LABEL: Record<Tool, { label: string; key: string }> = {
  select: { label: "Select", key: "V" },
  rect: { label: "Box", key: "R" },
  ellipse: { label: "Ellipse", key: "O" },
  diamond: { label: "Diamond", key: "D" },
  text: { label: "Text", key: "T" },
  line: { label: "Line", key: "L" },
  arrow: { label: "Arrow", key: "A" },
  connector: { label: "Connector", key: "C" },
  pen: { label: "Pen", key: "P" },
};

const COLOR_LABEL: Record<(typeof DRAW_COLORS)[number], string> = {
  none: "None",
  bg: "Background",
  surface: "Surface",
  line: "Line",
  text: "Text",
  muted: "Muted",
  action: "Action",
  evidence: "Evidence",
};
const SIZE_LABEL = { s: "Small", m: "Medium", l: "Large", xl: "Extra large" } as const;
const SHAPE_LABEL: Record<(typeof SHAPES)[number], string> = {
  rect: "Rectangle",
  round: "Rounded box",
  ellipse: "Ellipse",
  diamond: "Diamond",
  triangle: "Triangle",
  hexagon: "Hexagon",
  cylinder: "Cylinder",
  note: "Note",
};
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export interface DrawBarHooks {
  tool(): Tool;
  setTool(tool: Tool): void;
  /** Applies ops as one undo step; `coalesce` joins keystrokes in one field. */
  act(ops: readonly Op[], options?: ApplyOptions): ApplyResult;
  command(name: Command): void;
  /** Whether a command has something to work on now. */
  can(name: Command): boolean;
  hint(text: string, problem: boolean): void;
}

export interface DrawBar {
  readonly element: HTMLElement;
  /**
   * Draws the bar for the open drawing and what is chosen in it. A field being typed in is left as it is, unless
   * `force` says the bar's own state changed, as after a command.
   */
  render(scene: string, drawing: DrawingBlock, chosen: readonly string[], force?: boolean): void;
}

type Changes = Record<string, unknown>;
type Kind = DrawingElement["kind"];
const LINES: readonly Kind[] = ["line", "connector"];
const LABELLED: readonly Kind[] = ["shape", "line", "connector"];
const FILLED: readonly Kind[] = ["shape", "text", "path"];

let visits = 0;

/**
 * The bar under an open drawing: its tools, the commands for what is chosen, and the inspector, which changes how
 * the chosen elements look. A field changes every chosen element it applies to, as one undo step; what it shows is
 * the first of them.
 */
export function createDrawBar(hooks: DrawBarHooks): DrawBar {
  const element = h("div", { class: "ed-draw-bar", role: "group", "aria-label": "Drawing" });
  // The pointer in the bar works on the bar, not the drawing or the slide under it.
  element.addEventListener("pointerdown", (event) => event.stopPropagation());
  let shown = "";

  function render(scene: string, drawing: DrawingBlock, chosen: readonly string[], force = false) {
    const els = drawing.elements.filter((candidate) => chosen.includes(candidate.id));
    const signature = `${scene}|${drawing.id}|${hooks.tool()}|${els.map((el) => `${el.id}:${el.kind}`).join(",")}`;
    // A field in the bar is being typed in or was just chosen: the deck changed because of it, so leave it be.
    if (!force && signature === shown && element.contains(document.activeElement)) return;
    shown = signature;

    const tools = h(
      "div",
      { class: "ed-draw-tools", role: "toolbar", "aria-label": "Drawing tools" },
      ...(Object.keys(TOOL_LABEL) as Tool[]).map((tool) => {
        const { label, key } = TOOL_LABEL[tool];
        const button = h(
          "button",
          {
            type: "button",
            "data-draw-tool": tool,
            "aria-pressed": String(hooks.tool() === tool),
            title: `${label} (${key})`,
          },
          label,
        );
        button.addEventListener("click", () => hooks.setTool(tool));
        return button;
      }),
    );

    const command = (name: Command) => {
      const keys = KEYS[name];
      const button = h(
        "button",
        {
          type: "button",
          "data-draw-cmd": name,
          title: keys ? `${COMMANDS[name]} (${keys})` : COMMANDS[name],
          disabled: hooks.can(name) ? undefined : "",
        },
        COMMANDS[name],
      );
      button.addEventListener("click", () => hooks.command(name));
      return button;
    };
    const locked = els.length > 0 && els.every((el) => el.locked);
    const actions = h(
      "div",
      { class: "ed-draw-actions" },
      ...(
        [
          "duplicate",
          "group",
          "ungroup",
          locked ? "unlock" : "lock",
          "backward",
          "forward",
          "delete",
        ] as const
      ).map(command),
      command("done"),
    );

    element.replaceChildren(tools, actions, inspector(scene, drawing, els));
  }

  /** The ops that set `changes` on every chosen element of the kinds given. */
  const setOn =
    (scene: string, drawing: DrawingBlock, els: readonly DrawingElement[], kinds?: readonly Kind[]) =>
    (changes: Changes): Op[] =>
      els
        .filter((el) => !kinds || kinds.includes(el.kind))
        .map((el) => ({ op: "element.set", scene, block: drawing.id, id: el.id, set: changes }) as Op);

  function run(ops: Op[], coalesce?: string): boolean {
    if (ops.length === 0) return true;
    const result = hooks.act(ops, coalesce ? { coalesce } : undefined);
    hooks.hint(result.ok ? "" : problemOf(result), !result.ok);
    return result.ok;
  }

  function field(label: string, control: HTMLElement) {
    return h("label", { class: "ed-draw-field" }, h("span", { class: "ed-label" }, label), control);
  }

  function pick(
    key: string,
    label: string,
    options: ReadonlyArray<{ value: string; label: string }>,
    current: string,
    ops: (value: string) => Op[],
  ) {
    const control = h(
      "select",
      { "data-field": key },
      ...options.map((option) => h("option", { value: option.value }, option.label)),
    );
    control.value = current;
    control.addEventListener("change", () => {
      if (!run(ops(control.value))) control.value = current;
    });
    return field(label, control);
  }

  function number(key: string, label: string, current: number, ops: (value: number) => Op[], min?: number) {
    const control = h("input", { type: "number", step: "any", inputmode: "decimal", "data-field": key });
    control.value = String(Math.round(current * 100) / 100);
    if (min !== undefined) control.min = String(min);
    let visit = 0;
    control.addEventListener("focus", () => {
      visit = ++visits;
    });
    control.addEventListener("input", () => {
      const value = Number(control.value);
      if (control.value.trim() === "" || !Number.isFinite(value)) return;
      run(ops(value), `draw-field:${key}:${visit}`);
    });
    return field(label, control);
  }

  function words(
    key: string,
    label: string,
    current: string,
    ops: (value: string) => Op[],
    multiline = false,
  ) {
    const control = multiline
      ? h("textarea", { rows: 3, spellcheck: true, "data-field": key })
      : h("input", { type: "text", spellcheck: true, "data-field": key });
    control.value = current;
    let visit = 0;
    control.addEventListener("focus", () => {
      visit = ++visits;
    });
    control.addEventListener("input", () => {
      run(ops(control.value), `draw-field:${key}:${visit}`);
    });
    return field(label, control);
  }

  /** The palette's colors as swatches, one pressed: a new palette recolors what they chose. */
  function swatches(key: string, label: string, current: string, ops: (value: string) => Op[]) {
    const buttons = DRAW_COLORS.map((color) => {
      const button = h("button", {
        type: "button",
        class: "ed-draw-swatch",
        "data-swatch": color,
        "aria-pressed": String(color === current),
        "aria-label": `${label}: ${COLOR_LABEL[color]}`,
        title: COLOR_LABEL[color],
      });
      if (color !== "none") button.style.setProperty("--swatch", `var(--dc-${color})`);
      button.addEventListener("click", () => {
        if (!run(ops(color))) return;
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      });
      return button;
    });
    return h(
      "div",
      { class: "ed-draw-field", role: "group", "aria-label": label, "data-field": key },
      h("span", { class: "ed-label" }, label),
      h("span", { class: "ed-draw-swatches" }, ...buttons),
    );
  }

  const listed = <T extends string>(values: readonly T[], labels?: Partial<Record<T, string>>) =>
    values.map((value) => ({ value, label: labels?.[value] ?? capital(value) }));

  function inspector(scene: string, drawing: DrawingBlock, els: readonly DrawingElement[]) {
    const body = h("div", { class: "ed-draw-inspector", role: "group", "aria-label": "Chosen elements" });
    const first = els[0];
    if (!first) {
      body.append(
        h(
          "p",
          { class: "ed-hint-text" },
          "Choose an element to change how it looks, or pick a tool and draw on the drawing.",
        ),
      );
      return body;
    }
    const on = (kinds?: readonly Kind[]) => setOn(scene, drawing, els, kinds);
    const has = (kinds: readonly Kind[]) => els.some((el) => kinds.includes(el.kind));
    const all = (kinds: readonly Kind[]) => els.every((el) => kinds.includes(el.kind));
    const firstOf = (name: string, fallback: string): string => {
      const holder = els.find((el) => name in el) as Record<string, unknown> | undefined;
      const value = holder?.[name];
      return typeof value === "string" ? value : fallback;
    };
    const one = els.length === 1 ? first : undefined;
    const rows: HTMLElement[] = [];

    if (all(["shape"]))
      rows.push(
        pick("el:shape", "Shape", listed(SHAPES, SHAPE_LABEL), firstOf("shape", "rect"), (value) =>
          on(["shape"])({ shape: value }),
        ),
      );
    if (has(FILLED))
      rows.push(swatches("el:fill", "Fill", firstOf("fill", "none"), (value) => on(FILLED)({ fill: value })));
    rows.push(
      swatches("el:stroke", "Line color", firstOf("stroke", "line"), (value) => on()({ stroke: value })),
    );
    const firstWidth = els.find((el) => el.width !== undefined)?.width ?? 2;
    rows.push(
      number(
        "el:width",
        "Line width",
        firstWidth,
        (value) => on()({ width: Math.min(24, Math.max(0.5, value)) }),
        0.5,
      ),
      pick("el:dash", "Dash", listed(LINE_DASHES), firstOf("dash", "solid"), (value) =>
        on()({ dash: value === "solid" ? null : value }),
      ),
      number(
        "el:opacity",
        "Opacity (%)",
        Math.round((first.opacity ?? 1) * 100),
        (value) => {
          const share = Math.min(1, Math.max(0.05, value / 100));
          return on()({ opacity: share >= 1 ? null : share });
        },
        5,
      ),
    );

    if (one && one.kind !== "connector")
      rows.push(
        number("el:rotate", "Turn (degrees)", one.rotate ?? 0, (value) =>
          on()({ rotate: value === 0 ? null : Math.max(-360, Math.min(360, value)) }),
        ),
      );
    if (one && isBoxed(one)) {
      for (const name of ["x", "y", "w", "h"] as const)
        rows.push(
          number(`el:${name}`, { x: "Left", y: "Top", w: "Width", h: "Height" }[name], one[name], (value) =>
            on()({ [name]: Math.max(name === "w" || name === "h" ? 1 : 0, value) }),
          ),
        );
    }

    if (one?.kind === "text")
      rows.push(
        words("el:text", "Text", one.text, (value) => (value === "" ? [] : on()({ text: value })), true),
      );
    if (one && LABELLED.includes(one.kind)) {
      const current = "label" in one && typeof one.label === "string" ? one.label : "";
      rows.push(words("el:label", "Label", current, (value) => on()({ label: value === "" ? null : value })));
    }
    if (has(["shape", "text"]))
      rows.push(
        pick("el:tone", "Text color", listed(TONES), firstOf("tone", "text"), (value) =>
          on(["shape", "text"])({ tone: value === "text" ? null : value }),
        ),
        pick("el:size", "Text size", listed(TEXT_SIZES, SIZE_LABEL), firstOf("size", "m"), (value) =>
          on(["shape", "text"])({ size: value === "m" ? null : value }),
        ),
      );
    if (has(["text"]))
      rows.push(
        pick("el:align", "Align", listed(TEXT_ALIGNS), firstOf("align", "start"), (value) =>
          on(["text"])({ align: value === "start" ? null : value }),
        ),
      );

    if (has(LINES))
      rows.push(
        pick("el:route", "Route", listed(LINE_ROUTES), firstOf("route", "straight"), (value) =>
          on(LINES)({ route: value === "straight" ? null : value }),
        ),
        pick("el:start", "Start", listed(LINE_ENDS), firstOf("start", "none"), (value) =>
          on(LINES)({ start: value === "none" ? null : value }),
        ),
        pick("el:end", "End", listed(LINE_ENDS), firstOf("end", "none"), (value) =>
          on(LINES)({ end: value === "none" ? null : value }),
        ),
      );
    if (one?.kind === "connector") {
      const ends = drawing.elements
        .filter((candidate) => isBoxed(candidate) && candidate.id !== one.id)
        .map((candidate) => ({
          value: candidate.id,
          label:
            (candidate.kind === "text"
              ? candidate.text
              : "label" in candidate
                ? candidate.label
                : undefined
            )?.slice(0, 30) || candidate.id,
        }));
      const sides = listed(ANCHOR_SIDES);
      for (const end of ["from", "to"] as const) {
        const anchor = one[end];
        rows.push(
          pick(`el:${end}`, end === "from" ? "From" : "To", ends, anchor.id, (value) =>
            on()({ [end]: { ...anchor, id: value } }),
          ),
          pick(
            `el:${end}-side`,
            end === "from" ? "Leaves from" : "Meets at",
            sides,
            anchor.side ?? "auto",
            (value) => on()({ [end]: value === "auto" ? { id: anchor.id } : { ...anchor, side: value } }),
          ),
        );
      }
    }
    body.append(
      h(
        "p",
        { class: "ed-draw-count" },
        els.length === 1 ? `${capital(first.kind)} chosen` : `${els.length} chosen`,
      ),
      ...rows,
    );
    return body;
  }

  return { element, render };
}

/** The menu a right-click on an open drawing shows, of the commands that have something to do. */
export function drawMenu(can: (name: Command) => boolean, run: (name: Command) => void): HTMLElement {
  const menu = h("div", { class: "ed-draw-menu", role: "menu", "aria-label": "Drawing" });
  const items: Command[][] = [
    ["cut", "copy", "paste", "duplicate"],
    ["group", "ungroup", "lock", "unlock"],
    ["front", "forward", "backward", "back"],
    ["delete"],
  ];
  for (const group of items) {
    const usable = group.filter(can);
    if (usable.length === 0) continue;
    if (menu.childElementCount > 0) menu.append(h("hr", { role: "separator" }));
    for (const name of usable) {
      const item = h(
        "button",
        { type: "button", role: "menuitem", "data-draw-cmd": name },
        h("span", {}, COMMANDS[name]),
        KEYS[name] ? h("kbd", {}, KEYS[name]) : undefined,
      );
      item.addEventListener("click", () => run(name));
      menu.append(item);
    }
  }
  return menu;
}
