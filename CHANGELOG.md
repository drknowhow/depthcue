# Changelog

Notable changes to Depthcue, newest first. Nothing has been released yet, so everything is under Unreleased.

## Unreleased

### Attach a Claude session that is already running

`depthcue control <deck> --attach "<session name>"` makes a running Claude session the deck's controller. Depthcue
starts a relay on Haiku with the deck's tools and channel: it sends the editor's events to that session over Claude's
session messages and runs the deck's tools when the session asks. See
[a session that is already running](docs/comments-and-review.md#a-session-that-is-already-running).

### Helpers for the controller session

`depthcue control` loads four helpers into Claude Code as a plugin: a reviewer that checks the deck and leaves
comments without editing it, a diagrammer, a researcher that finds sources, and a notes writer. Each sees only the
deck tools it needs, and only the main session presents. `deck_render` without a `scene` checks the whole deck in one
call. See [helpers](docs/comments-and-review.md#helpers).

### Drawings: diagrams an agent and a person can both edit

A `drawing` block holds a diagram as separate elements, in paint order: shapes (box, rounded box, ellipse, diamond,
triangle, hexagon, cylinder, note), text, lines, connectors that follow the shapes they join, and freehand paths.
Colors are palette roles, so a new palette or a brand recolors a drawing. Element ids share the scene's ids, so a
reveal step can build a diagram up one element at a time. The schema is 0.8, and older decks load unchanged.

- **Agents.** `deck_draw` and `depthcue draw` lay out a graph (flow, tree, cycle or timeline), or convert an SVG into
  elements in the deck's colors and list what could not be converted. `deck_apply` gains `element.add`, `element.set`,
  `element.move` and `element.remove`. `deck_render` reports drawing text taller than its box.
- **Editor.** Double-click a drawing to work inside it.
  - Tools: Select, Box, Ellipse, Diamond, Text, Line, Arrow, Connector and Pen, each with a key.
  - Editing: choose, marquee, move with snapping guides, resize, turn, and drag a line's points. Type labels in place.
  - An inspector for fill, line, width, dash, opacity, words and line ends.
  - Commands: cut, copy, paste, duplicate, group, lock and element order, from a bar, the keyboard and a right-click
    menu.
  - Insert gets Drawing.
- **Blocks.** Dragging a block by its body pins it where it is let go. Pinned blocks get a layer, `frame.z`, with Bring
  forward, Send backward, Bring to front and Send to back (`Ctrl+]`, `Ctrl+[`). A layer below 0 is drawn under the
  page's text.
- **Player.** Drawings are drawn as SVG built from the data, never from markup. Words are real text in the deck's
  fonts, and the reading view gives the alt text and the words.
- **Export.** The offline folder draws drawings as the player does. The PowerPoint export writes each element as a
  native, editable shape. The report says what PowerPoint does not keep: connectors become lines that do not follow
  their shapes, groups are not kept, and a bar end is drawn plain.
- **SVG pictures** are now screened by parsing them as XML, not with a pattern.

See [drawings](docs/drawings.md). The fixture deck `fixtures/decks/drawings` shows a laid-out flow and a hand-built
sketch.

### Open a deck with a double-click

- `depthcue new` writes `<folder>.dcue` beside `deck.json`. The file holds no part of the deck: it marks the folder,
  so agents, git and every command still work on the plain files. `depthcue file` gives an older deck its `.dcue`.
- `depthcue open` takes a `.dcue` file, a deck folder or its `deck.json`, starts the editor on port 4173 (or the next
  free one) and opens it in the browser. When an editor is open on the deck already, it shows that one again.
- `depthcue register` makes `.dcue` files open with `depthcue open` on Windows, for the current user, with the
  Depthcue icon. `depthcue unregister` takes it away. A double-click on a file that cannot open keeps its window
  until Enter, so the reason can be read.

### Working desk: a new layout for the editor, the player and the presenter view

The editor now has the layout of familiar slide tools: slides down the left, the slide in the middle, and one
inspector on the right.

- The top bar is in three groups: the Deck chip, which opens the deck menu; Undo and Redo; and Review, Export and
  Present. The checks are a status chip whose list opens under it, and choosing a problem chooses its block.
- The filmstrip has one More menu per slide (duplicate, delete, move earlier or later) and an Add slide tile after
  the last slide. The pager under the slide is gone; the zoom control stays.
- In windows 1440 px and wider, one inspector column on the right holds the slide's and the chosen block's settings,
  titled Slide or with the block's name. `\` folds it to a narrow rail. In narrower windows the same settings open
  under their chips as before.
- One Insert menu on the quick bar holds the kinds of block and the claim. The quick bar keeps Script, Build order,
  Comment, Everything and `?`.
- The Script drawer runs along the foot of the stage with tabs for Speaker notes, Reveal order, Reading version and
  Voice-over. Reveal order lists each step's blocks and opens the slide's steps to change them. The footer opens each
  tab.

In the player, while a deck is presented, the slide fills the window and the controls float over its foot. They fade
two seconds after the pointer stops and stay while they have the keyboard, the pointer or an open menu. The count
reads "3 of 7 · reveal 1 of 2". The scene's planned lead is labelled Planned and the lease chip Live, so the two are
not confused. Reading view, Speaker notes, Captions and Voice leads (the old Auto) moved into a More menu with All
scenes, and `g` opens an overview of every scene.

The presenter view shows pictures of the scene on screen, of what the next click will show, and of the scene after
that, drawn by the player so they match the room. It has two clocks: one for the talk and one for the scene on
screen. See [presenter view](docs/presenter.md) and [the editor](docs/editor.md).

The exported page script's size limit went from 19 KB to 20 KB brotli, the presenter script's from 2.25 KB to 3 KB,
and the editor script's to 102 KB.

### Voice-over

A scene can have a `voiceover` with the text Kokoro reads aloud. `depthcue voice build <deck> [scene]` runs the `kokoro`
Python package and writes `assets/<scene>.voice.wav` and the word times, names them in the scene and skips scenes whose
text and voice did not change. `depthcue voice doctor` says what Python is missing. The player plays a scene's
recording when the scene shows, with small play or pause, captions and Auto controls (`p`, `c`, `a`). Write `{step}` in
a voice-over's text and `voice build` times it, so the slide shows that step as the words are said. With Auto on, the
deck moves to the next scene when a recording ends, so you do not press Next. The presenter view has the same controls.
The editor's Script button opens a drawer beside the slide with the speaker notes, the reading version and the
voice-over: write the text, add `{step}` marks with a button, press Make audio, and hear the result. The title shows whether the audio still matches the text. The folder and zip exports carry the recording, its captions and its marks, so the voice-over plays from a double-click.
`depthcue export <deck> --format mp4` (and Video in the editor's Export dialog) writes a 1920x1080 MP4 with the voice-over: each scene
is held for its recording and the `{step}` marks bring in the steps, and `--captions` draws the captions in. It needs `ffmpeg`. See [voice-over](docs/voice.md).

### Moving between slides and zooming

The editor has a footer. On the left it says which slide is on show and what it holds: steps, speaker notes, reading
version and voice-over, each of which opens the script. On the right it has Previous and Next with a "3 / 12" count, and zoom out, zoom level
and zoom in. The zoom steps from 50% to 300%, and the level button returns to Fit. `[` and `]` change slide, `+`, `-`
and `0` zoom, and Ctrl with the wheel zooms. The zoom is a view setting: it is not saved and is not an undo step.

### Version and upgrade

`depthcue --version` prints the installed version, `depthcue --help` prints the usage and exits 0, and `depthcue upgrade`
says whether a newer version is on npm. `depthcue upgrade --yes` installs it with `npm install -g depthcue@latest`.

### Export button

The editor bar has an Export button. It opens one dialog where a person picks PowerPoint, PDF or HTML (a zip of the
offline page) and whether the speaker notes and the comments go in. PowerPoint gets the comments as PowerPoint comments
on each scene's first slide, the PDF gets a notes and comments section after the last page, and the zip gets
`comments.html` and `comments.json` beside the page. The page itself never carries comments. The live server has two new
calls, `/_depthcue/api/export.pdf` and `/_depthcue/api/export.html`, and the PowerPoint call takes `comments`.

### Images: crop, fit, focus, backgrounds and a library

A picture can be cropped, shown whole or made to fill its box around a point you choose, marked decorative, and put
behind a whole slide with a scrim. An agent can add the image file and set the same properties. The guides are
[the editor](docs/editor.md#pictures), [placing blocks](docs/placement.md#pictures-in-a-frame) and
[the export](docs/export.md#pictures). The build record is [docs/IMAGES.md](docs/IMAGES.md).

A person can:

- Crop a picture with handles on its edges and corners, move the picture under the crop, and choose the focus point that
  stays in view when a filled picture is cut. Enter or a click outside applies the crop as one step of Undo, and `Esc`
  cancels. The keyboard does all of it, and each handle has a spoken name.
- Switch a picture between Fit and Fill, reset it, and tick Decorative for a picture that carries no information.
- Resize a pinned picture by a corner and keep its shape (Shift frees it), and use Fit box to picture.
- Put a picture behind the whole slide from the right-click menu or the Scene popover's Background section, with a
  scrim, a scrim color and a focus point, and take it off again.
- Open an image library from the Image button, the `I` key or Edit's "Choose from library": thumbnails with each
  file's size, its size in pixels and the slides that use it, with add, replace and delete for a file nothing uses.
  Dropping several pictures adds one block each.

An agent can:

- Add an image file with the new `deck_asset` tool (or `depthcue asset add`), list what uses each file, and remove one
  that nothing names. `depthcue asset unused` lists files nothing names.
- Set `fit`, `crop`, `focus` and `decorative` on an image block and `background` on a scene with `block.set` and
  `scene.set`. No operation was added.
- Rely on new checks: `image-crop-outside` (error), `asset-unused` (info), `asset-large` (warning, over 4 MB) and, from
  `depthcue render`, `image-low-resolution` (warning). Text over a scene background gets the measured
  `background-low-contrast` check, whose fix names the scene's scrim.

The schema is 0.6. Decks and scenes written for 0.1 to 0.5 load and draw as they did, and a scene moves to 0.6 only
when it gains one of the new fields. A picture that is not decorative still needs alt text.

Changed:

- The player draws crop and focus with a clipping box and CSS container units, so no browser feature beyond those is
  needed. An export copies a scene's background file. In PowerPoint a crop is the picture's own source rectangle, a
  focused fill is cut around the focus, a scene background is the slide's background with the scrim laid over it, and a
  decorative picture gets PowerPoint's decorative mark.
- `depthcue render` no longer reports a cropped or filled picture as cut off, since its box clips the file on purpose.
- The demo deck has three more slides and a scene background, and the demo video was recorded again from it.
  Tests that need the old demo deck read `fixtures/decks/demo-0-3`.
- CI runs four test groups, and the groups were rebalanced.
- Sizes. The editor script is 93.5 KB (was 91.1), and its limit went from 92 to 93.5 KB, the most the plan allowed. Its
  styles are 15.1 KB (was 14.5). The two new chunks are 1.7 KB (image library) and 3.6 KB (crop mode and the
  background section), each against 4 KB. The player script is 12.5 KB (was 12.2) and its styles 6.0 KB (was 5.8). The
  exported page script is 15.8 KB (was 15.4) of 16 KB. The core runtime is 46.8 KB gzip (was 46.2).
- Tests. @@TESTS@@

Not done:

- The brand's logo plate on a template scene that has its own background still shows the template's plate.
- In crop mode on a very tall or very wide crop of a filled picture, a handle can lie outside the slide. Only the
  keyboard reaches it.
- Zooming into part of a picture as a build step, and adding an image from a URL with `deck_asset`.
- Rotation, flipping, opacity, color filters, crop shapes, and controls for animated GIFs.

### Tables, charts, text styles and a deck style

A deck can now hold a table, six kinds of chart and formatted text, and it can have its own colors and fonts. The
guides are [tables and charts](docs/tables-and-charts.md), [style](docs/style.md) and [the editor](docs/editor.md). The
build record is [docs/CONTENT_RANGE.md](docs/CONTENT_RANGE.md).

A person can:

- Add a table from the quick bar, type into its cells, paste cells from Excel, Google Sheets or a CSV file, and
  right-click a cell to insert or delete rows and columns, hide the header row, or make a column hold numbers with a unit.
- Add a chart, edit its rows and series in a grid, and change it between bar, stacked bar, line, area, scatter and
  donut from the right-click menu. An old bar chart becomes a chart of any kind under the same id.
- Make words bold, italic, linked or colored, and make bulleted or numbered lists, from a format bar under the text's
  toolbar and with `Ctrl+B`, `Ctrl+I` and `Ctrl+K`. A text's size, alignment and color are in a Style chip and in its
  right-click menu.
- Choose Paper or Ink, change any of seven palette colors and pick one of four font pairs in the Deck popover. A color
  that would leave text hard to read is refused, with the reason.
- Right-click more things: a text, a chart, a table cell, the empty slide (Deck style) and a scene saved before 0.3
  (Use text styles).

An agent can:

- Write `table` and `chart` blocks, markup in text (`**bold**`, `*italic*`, links, `[words]{tone}`, and `- ` and `1. `
  lists), and `tone`, `size` and `align` on a text block.
- Set `palette` and `fonts` with `deck.set`, and bring an older scene forward with the new `scene.upgrade` operation.
  `deck_get` and `deck_apply` describe all of it.
- Rely on new checks: `row-length`, `cell-kind`, `donut-shape` and `donut-value` for data, `palette-low-contrast` and
  `tone-low-contrast` for color, and `<part>-needs-version` for a 0.3 part in an older file.

The schema is 0.3. Decks and scenes written for 0.1 or 0.2 load and draw as they did. A scene moves to 0.3 when a block
gets a part that needs it, or with `scene.upgrade`, and its text is escaped so it reads the same. Markup is read only in
the text blocks of a 0.3 scene. A Depthcue that does not know a file's version refuses the file and writes nothing.
`bar-chart` is still valid.

Changed:

- Add chart adds a `chart` block, and not a `bar-chart`. Add bar and Sort stay on old bar charts only.
- In a 0.3 scene, a text's length limit counts the characters the audience sees, so `**bold**` counts four.
- The bar beside a quote and the dot on a title slide use the deck's accent color. With no palette that is a slightly
  different red from before.
- An export has a `fonts/` folder with the deck's font pair (192 to 293 KB), and its script is larger.
- `apply` refuses a change that holds an error, so a palette or tone that is too faint never reaches a file. The editor
  shows the reason in a hint, not in the problem ribbon.
- The demo deck has a fourth slide with a table and a line chart, and a list, a link and a colored phrase on the last
  one. The demo video was recorded again from it.
- Sizes. The core runtime is 45.2 KB gzip (was 34.6, budget 60). The player script is 10.1 KB brotli (was 5.7) and its
  styles 4.7 KB (was 3.8). The exported page script is 13.3 KB (was 8.4), so its limit went from 10 to 14 KB, and the
  core code inside the player is 5.1 KB, so that limit went from 5 to 6 KB. The editor script is 89.3 KB (was 61.0, budget
  90) and its styles 11.4 KB (was 9.4). The new table module is 0.6 KB of 3.0 KB.
- Tests. 3,479 passed and 7 skipped in 137 files (was 2,884 passed and 1 skipped in 116). The tests read a copy of the
  old sample deck, `fixtures/decks/v0-1`, so the sample deck can change without moving them.

Not done:

- A color for one block that is not in the palette, your own fonts, and per-block animation.
- Cell-level sources, and data from a CSV file or a URL. Both belong to 0.4 in [the plan](docs/PLAN.md).
- A chart's per-column unit can only be set by an agent.
- `depthcue apply` does not print warnings, so an agent that writes markup into a scene older than 0.3 sees no sign
  that it shows as typed. `deck_apply` returns it as `text-is-literal`.
- The fonts cover Latin letters. Text in another script is drawn in the viewer's own font.

### The editor was rebuilt around the slide

`depthcue edit` used to show a small slide beside a tall form panel. The slide now fills the window, and each block is
edited where it sits. The guides are [the editor](docs/editor.md), [placing blocks](docs/placement.md) and
[comments and review](docs/comments-and-review.md). The build record is [docs/EDITOR_REMAKE.md](docs/EDITOR_REMAKE.md).

Added:

- A slim top bar, a scene strip with a thumbnail for each scene, and a floating toolbar for the chosen block. The
  details panel is gone, and a test fails when a property in the schema has no control.
- Direct editing: drag a chart bar or move it with the arrow keys, drop or paste an image, add video cue markers,
  drag a block between the layout's areas by its grip, click an empty area to fill it, and set the build order with
  badges on the slide.
- Autosave, 0.8 seconds after you stop editing, in place of the Save button. When the files change under unsaved edits,
  saving stops and the editor offers Reload or Keep mine as copy. It never overwrites newer files.
- Free placement. A block can be pinned and given a position and size in percent of a 16 by 9 slide, moved and resized
  with snap guides, typed into a Pinned popover, or put back with Layout or Auto layout. Agents place blocks in areas
  as before and can pin with the new `block.frame` and `block.unframe` operations. The schema is 0.2; 0.1 decks load
  unchanged.
- A quick bar for adding blocks, the keys `T`, `C`, `I`, `M`, `P` and `G`, a `?` sheet that lists every key, and a
  `Ctrl+K` palette for everything the editor can do.
- A problem ribbon that lists what needs a look, one at a time, from the core checks and from a real render of the
  files on disk. It needs Chrome or Edge for the render checks.
- Comments pinned to blocks, kept in `comments.json` beside the deck and never in it. An agent reads and answers them
  with the new `deck_comment` tool, but cannot delete one or mark one as a request. `depthcue comments list` and
  `depthcue comments apply` do the same from a terminal.
- Review of an agent's changes, kept in `review.json`. The editor's Review button opens a drawer where each change can
  be accepted or reverted, and a revert can be undone. `depthcue diff` lists changes and accepts or reverts them.
- A storyboard of every scene on one screen, opened with `G`, with the lead, changes, open comments, pinned blocks and
  problems of each.
- Checks: `alt-is-filename`, `missing-source` and `frame-outside-safe-area` from `depthcue check`, and `frame-overlap`
  and `frame-overflow` from `depthcue render`.

Changed:

- The MCP server has five tools. `deck_comment` is new, and `deck_get` now shows comments and each pinned block's frame.
- The core runtime is 34.6 KB gzip (budget 60 KB), and comments and review added 8.1 KB of that. The editor script is
  61.0 KB brotli (budget 90 KB). [Results](docs/EDITOR_REMAKE.md#results) has the rest of the budgets.
- `depthcue edit` help, the README and the site now say that the editor saves by itself.

Not done:

- Scene change time with default motion is probably still over its 50 ms budget on a 60 Hz display. See
  [Results](docs/EDITOR_REMAKE.md#results).

### Fixed

- The demo video and its scene text still showed the v0.1 editor and said that changes save only when you ask. The video
  was recorded again and now shows the editor as it is.
- A test of the edit API's token check failed about one run in 64, when the made-up wrong token happened to equal
  the real one.
