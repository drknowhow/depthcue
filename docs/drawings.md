# Drawings

A drawing is a block that holds a diagram as separate objects: boxes, text, lines, connectors and freehand strokes.
An agent can lay one out from a list of steps, or convert an SVG into one. A person can then open it in the editor and
choose, move, restyle, connect and draw on each object by hand. Both edit the same JSON, so the agent can read back
what the person changed and keep working.

A picture of a diagram (an `image` block with an SVG) is still the right choice when nobody needs to change what is
inside it.

The fixture deck `fixtures/decks/drawings` has two slides built this way. One is a flow laid out by `depthcue draw`;
the other is a sketch built by hand that uses every kind of element and builds up in two steps.

## What a drawing holds

A drawing block needs schema 0.8. Its fields:

- `elements`: up to 200 objects, in paint order (the last one is on top).
- `view`: the drawing's own units, 1600 by 900 when left out. The player scales the view into the block's box without
  stretching it, so resizing the block scales the drawing.
- `alt`: required, unless `decorative` is true. The reading view gives the alt text and then the drawing's words.
- `frame`, `slot`, `style`, `link` and `sourceIds`: as on other blocks. A new drawing from the editor or from
  `deck_draw` is pinned.

Every element has an `id`. Element ids share the scene's id space, so a reveal step can name an element and the drawing
builds up step by step, as blocks do. Every element may also have:

- `rotate`: degrees, about the element's center.
- `opacity`: 0.05 to 1.
- `group`: elements with the same group are chosen and moved together.
- `locked`: the editor does not pick or move a locked element with the pointer; operations still change it.
- `fill` and `stroke`: palette roles, not colors.
- `width`: line width in pixels, 0.5 to 24.
- `dash`: `solid`, `dash` or `dot`.

| Kind | Its own fields |
|---|---|
| `shape` | `shape` (`rect`, `round`, `ellipse`, `diamond`, `triangle`, `hexagon`, `cylinder`, `note`), `x`, `y`, `w`, `h`, and an optional `label`, `tone` and `size` |
| `text` | `x`, `y`, `w`, `h`, `text` (the same inline markup as a text block, with lists), `tone`, `size` (`s`, `m`, `l`, `xl`), `align` (`start`, `center`, `end`) |
| `line` | `points` (2 to 50 `[x, y]` pairs), `route` (`straight`, `elbow`, `curved`), `start` and `end` (`none`, `arrow`, `dot`, `bar`), `label` |
| `connector` | `from` and `to`, each `{ "id": <a shape or text>, "side": "auto" \| "top" \| "right" \| "bottom" \| "left" }`, and the same `route`, ends and `label` as a line. Its path is worked out when it is drawn, so it follows its ends when they move. |
| `path` | `d`: absolute `M`, `L`, `Q`, `C` and `Z` commands only, up to 2000 points |

**Colors.** `fill` and `stroke` take `none`, `bg`, `surface`, `line`, `text`, `muted`, `action` or `evidence`. The
player draws each one as the deck's color of that name, so a new palette or a brand recolors every drawing. There is no
way to write a color code into a drawing.

**Defaults.** When `fill` and `stroke` are left out:

- A shape has a `surface` fill and a `text` outline.
- Lines, connectors and paths are drawn in `text`, and a path has no fill.
- Words are drawn in `text` at size `m`.

**Text size.** Words are sized in the drawing's own units (`s` 22, `m` 28, `l` 36, `xl` 48), so they scale with the
drawing as a picture's words would.

## For an agent

### `deck_draw`

`deck_draw` puts a diagram on a slide as native elements. Give it `scene`, a drawing id as `block`, and one of these:

- `graph`: `{ kind, direction, nodes, edges }`.
  - `kind` is `flow`, `tree`, `cycle` or `timeline`.
  - `direction` is `right` or `down`.
  - Each node is `{ id, label, shape?, tone? }`, and each edge is `{ from, to, label? }`.

  The graph is laid out for you: flows and trees in layers, a cycle as a ring, a timeline as a row. Each edge becomes
  a connector.
- `svg` (the markup) or `asset` (an SVG already under `assets/`). This is converted into shapes, lines, paths and text:
  - Rectangles, circles and ellipses become shapes.
  - Lines and short polylines become lines.
  - Polygons and paths become paths: arcs become curves, and transforms are applied.
  - Text becomes a text element, or the label of the shape it sits in.
  - Every color becomes the nearest color in the deck's palette.
  - Gradients, filters, masks, clip paths, pictures and references are listed in `skipped`, never dropped without a
    word.

  The markup is parsed as XML and screened before anything is read from it.

A new drawing needs `alt`. It is pinned at `frame`, by default under the title (5, 22, 90 by 72). Naming a drawing that
already exists replaces its elements. With `base_rev`, `deck_draw` applies the change. Without it, it returns the
operations to send with `deck_apply`.

### Element operations

`deck_apply` changes elements one at a time:

- `element.add {scene, block, element, after?}` adds an element, after the one named by `after`, or last.
- `element.set {scene, block, id, set}` changes fields; `null` removes one.
- `element.move {scene, block, id, after}` changes paint order. `after: null` sends it to the back.
- `element.remove {scene, block, id}` removes the element, every connector joined to it, and its id from the steps.

The z-order of pinned blocks is `frame.z`, from -10 to 10 (default 0), written by `block.frame`. A block below 0 is
drawn under the page's own text.

### Checks

The deck check refuses:

- an element id that clashes with another id in the scene;
- path data outside the allowed commands, or longer than the limits;
- a connector end that is not a shape or a text of the same drawing, or a connector that joins an element to itself;
- an element that runs off its view.

`deck_render` measures the drawing in a real browser and reports `drawing-text-overflow` when a label or a text is
taller than its box, with the height that would hold it.

### From the command line

```
depthcue draw <deck-folder> <scene> <drawing-id> <graph.json | file.svg | assets/x.svg> [--alt <text>] [--base-rev <rev>] [--json]
```

It uses the same planner as `deck_draw`. Without `--base-rev` it prints the operations; with it, it applies them. Get
the revision with `depthcue rev <deck-folder>`.

## In the editor

**Opening a drawing.**

- Insert, then Drawing, adds a drawing with one box and opens it.
- To open an existing drawing, double-click it, or press Edit drawing in its toolbar. The block's Edit chip holds its
  alt text, Decorative, and Edit drawing.
- `Esc` steps back, in this order: it closes an open menu, cancels a gesture, returns to Select, clears the choice, and
  finally leaves the drawing.

**The bar.** A bar under the open drawing holds the tools, the commands and an inspector for the chosen elements.

**Tools.** Each tool has a key:

| Tool | Key | What it does |
|---|---|---|
| Select | `V` | choose and move |
| Box | `R` | a rounded box |
| Ellipse | `O` | an ellipse |
| Diamond | `D` | a diamond |
| Text | `T` | a text box; you type straight into it |
| Line | `L` | a straight line |
| Arrow | `A` | a line with an arrowhead |
| Connector | `C` | drag from one shape or text to another; it follows them when they move |
| Pen | `P` | freehand; the stroke is thinned and smoothed into curves |

Drag with a tool to draw that size, or click for a default size. The new element is chosen, and the tool goes back to
Select.

**Choosing and changing elements.**

- **Choosing.** Click to choose an element, Shift-click to add to the choice, and drag on empty space to choose with a
  rectangle. `Ctrl+A` chooses everything.
- **Moving.** Drag to move. Moves snap the edges and middles to those of other elements and of the view, within 6
  pixels, and a guide shows the line they snapped to. With nothing near, a move snaps to a 10-unit grid. Hold Alt to
  move freely.
- **Resizing and turning.** Corner handles resize a box. The knob above it turns it in 15-degree steps, or freely with
  Alt. A chosen line has a handle on each of its points.
- **Nudging.** The arrow keys move the choice 5 units, or 25 with Shift.
- **Typing.** Double-click, or press Enter, to type an element's label or words in place. For a label, Enter keeps it;
  for a text, `Ctrl+Enter` does. `Esc` puts the words back.
- **The inspector.**
  - For every chosen element: shape, fill and line color as palette swatches, width, dash and opacity.
  - For a single element: turn, plus left, top, width and height for a box.
  - Words: label or text, text color, size and alignment.
  - Lines and connectors: route and ends. For a single connector, also its two ends and the side each attaches to.

**Commands.** These are in the bar, the keyboard and the right-click menu:

| Command | Keys |
|---|---|
| Cut, Copy, Paste | `Ctrl+X`, `Ctrl+C`, `Ctrl+V` |
| Duplicate | `Ctrl+D` |
| Delete | `Delete` |
| Group, Ungroup | `Ctrl+G`, `Ctrl+Shift+G` |
| Lock or unlock | `Ctrl+Shift+L` |
| Bring forward, Send backward | `Ctrl+]`, `Ctrl+[` |
| Bring to front, Send to back | `Ctrl+Shift+]`, `Ctrl+Shift+[` |

- Paste works across drawings. Each paste lands a little further down and to the right.
- A copied connector comes along only when both of its ends do.

**Undo.** Every gesture, command or visit to a field is one step of Undo. While you drag, the editor applies the
gesture to a copy of the deck and draws that, so the preview is exactly what you get when you let go.

**Blocks.** Outside a drawing, dragging a block that sits in its layout area pins it where you let go, as one step of
Undo. Pinned blocks have Send to back, Send backward, Bring forward and Bring to front in the Pinned chip and the
command menu (`Ctrl+[` and `Ctrl+]`).

## Exporting

**Offline folder.** The exported page draws a drawing exactly as the player does, in the deck's colors, with its build
steps, and with no network.

**PowerPoint.** The export writes each element as a native shape that can be edited in PowerPoint:

- shapes become PowerPoint's own shapes, with the label as the shape's text;
- text elements become text boxes;
- lines, connectors and paths become custom outlines, with arrowheads, dots, dashes, transparency and rotation kept.

Shapes sit where the page drew them, in the colors the page drew. An empty shape the size of the drawing carries its
alt text. With `--steps`, an element that a step holds back is left off that step's slide.

The report names what PowerPoint does not keep:

- Connectors become lines that do not follow their shapes.
- Groups are not kept.
- A `bar` end is drawn plain.

## Not done yet

- **Back edges in a graph.** In a `graph`, an edge back to an earlier node draws over the edge that goes forward.
- **Padding around a laid-out graph.** The laid-out view is padded out to the slide's shape, so a single row of steps
  ends up small. Crop the `view` and the block's frame, as the fixture's flow slide does, when it matters.
- **Editor gaps.**
  - Copy and paste of elements does not use the system clipboard.
  - Resizing does not snap.
  - Elbow bends cannot be dragged.
  - The inspector has no "Add to reveal step". To reveal an element on a step, put its id in that step's `reveal` list
    with `deck_apply`.
- **Small text.** The render check measures drawing text for overflow, but not for a size that is too small.

## Related guides

- [Placing blocks](placement.md): pinning, frames and z-order.
- [The editor](editor.md).
- [Offline export](export.md).
- [Pictures](IMAGES.md): when a picture of a diagram is the better choice.
