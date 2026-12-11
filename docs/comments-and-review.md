# Comments and review

Two features let a person and an agent work on one deck without stepping on each other. Comments are notes pinned to
a block, and the agent can read and answer them. Review lists what an agent changed, so you can accept each change or
put it back.

Both live in files beside the deck, and neither is part of the deck. They do not change the deck's revision, an export
leaves them out, and the player and presenter view never load them.

## Comments

### Making one

Press the Comment button in the quick bar under the slide, or press `M`. The next press on a block starts a comment
at the spot you pressed, marked by a dashed pin. Drag instead of pressing to mark an area of the block: a dashed
outline shows what you covered, and the pin sits at its top left. A drag that moves under 8 pixels is a press. Type the note and choose:

- Comment, which saves it.
- Ask the agent, which saves it as a request for the agent to act on. This is the only way to ask the agent
  something. A later reply never turns a comment into a request.

The pin sits at a spot on the block, as a fraction of the block, so it follows the block when you move, resize or pin
it, and so does an area, which is kept as the same kind of fractions (`x`, `y`, `w`, `h`). An agent reads the area in
the comment's `anchor`, and can mark one the same way. `Esc` closes the box and gives the keyboard back to the pin.

### Reading and answering

Each pin has a number, which counts the scene's comments in the order they were made. Resolved comments keep their
numbers. A pin shows its state by color and by its label: open, waiting for the agent, answered by the agent, or
resolved. Press a pin to open its thread. The thread has a reply box, Resolve or Reopen, and Delete, which asks twice.

The top bar has a Comments button with the number of open comments, in the action color while any is waiting on the
agent, and a Resolved button that shows or hides resolved pins (dimmed). Each scene on the strip shows its open count,
and the storyboard shows it too. A pin whose block was later deleted moves to the slide's top left with a dashed edge,
and its thread says the block is gone. It can still be answered, resolved or deleted.

Comments are not part of Undo, because an agent may already have read a reply. If the agent writes a comment while you
are saving one, the editor reads the file again and tries once more, so neither is lost.

### What the agent can do

The agent reads comments through `deck_get`. The outline shows the comments file's revision, the count of open
comments, and the tasks: open comments you marked "Ask the agent" whose last message is yours. A task stops being a
task when the agent replies and becomes one again when you write next. `deck_get` with `view: "comments"` returns whole
threads.

The agent writes through a separate tool, `deck_comment`, which can add, reply, resolve and reopen. It cannot delete a
comment or mark one as a request, and it cannot sign as you. Only a person asks the agent to act, and only the person
who wrote a comment removes it. A comment the agent writes shows up in an open editor without a reload.

From a terminal, `depthcue comments list <deck-folder> [--all] [--json]` prints the comments and the revision to pass
back, and `depthcue comments apply <deck-folder> <ops.json> --base-rev <rev>` changes them all-or-nothing, with exit
code 3 for a stale revision. The operations file names the author, because the command cannot know who is typing.

The file is `comments.json`, with 1 to 50 messages per comment, 2000 characters per message and 500 comments per deck.

## Review

### What gets recorded

When an agent changes the deck through `deck_apply` or `depthcue apply`, the review starts from the deck as it was
before that first change and marks what the agent touched. Your own edits in the editor are never listed, because
saving folds them into the reviewed copy. A change made some other way, such as editing a file by hand, is listed
with an Outside tag. The record is `review.json`; it holds a copy of the reviewed deck and works out the list of
changes fresh each time, so the list cannot go stale.

A change is one property of the deck, a scene or a block, such as a block's text, the order of the scenes, or a scene
that was added or removed.

### In the editor

The Review button in the top bar says "Agent changed 3" while the agent has changes nobody answered, "Changed 1" when
only hand edits are waiting, and "Reviewed" when nothing is. Under 1280 px wide the button is hidden while there is
nothing to review. It opens a drawer over the right of the stage with a row for each change: where it is, the old value
struck out and the new one marked, and Accept and Revert. Accept all is at the top, and `Esc` closes the drawer.
A scene with changes shows a Changed mark on its strip thumbnail, and its storyboard card says how many.

- Accept keeps the change and drops it from the list. The deck stays as it is.
- Revert puts the change back as it was. This is an ordinary edit, so Undo takes it back and autosave saves it. If you
  undo a revert, the change returns to the list as the agent's.
- Undo also takes back an accept, unless the review file changed since. Then Undo says so and leaves it alone.

Accept and Revert are refused while the files on disk changed under your unsaved edits, because the list would then
describe a deck that is not the one on disk. A revert that would bring back a block that names an image file since
deleted from `assets/` is refused too, because the deck would not be valid.

### From a terminal

```
depthcue diff <deck-folder> [--json]
depthcue diff <deck-folder> accept <change-id...> | --all
depthcue diff <deck-folder> revert <change-id...> | --all
```

`diff` lists the changes, each marked `agent` or `outside`. `accept` marks changes as reviewed, and `revert` writes
them back as a new revision, so the history is not rewritten. `accept --all` also starts a review from the deck as it
is. A refusal exits with 1, and a deck that changed on disk while the command ran exits with 3.

## Audit log

`audit.jsonl` beside the deck keeps one line for each thing that happened: an edit, a comment, a reply, a resolve,
a reopen, a delete, an accept or a revert. Each line has the time, who did it (`you`, `agent` or `outside`), the kind,
the scene and block it concerns, the comment id when there is one, and a sentence. It is not part of the deck, so it
does not change the revision, an export leaves it out, and the player and presenter never load it. Past 1 MiB the log
moves to `audit.1.jsonl` and a new one starts. A line that is not an entry is skipped when reading and left in the file.

```
depthcue log <deck-folder> [--scene <id>] [--by you|agent|outside] [--kind <kind>] [--since <entry-id>] [--limit <n>] [--json]
```

In the editor, the Review drawer has a History tab that lists the log newest first. "This slide" keeps the entries of the slide being edited and follows the selection; "All slides" lists everything, and a menu keeps one author's entries. An entry that names a slide has a button that goes to that slide and block. The tab shows the latest 500 entries and reads the log again when the file changes.

`--scene` keeps one slide's entries. `--since` takes an entry id from an earlier run and prints only what was written
after it. Edits made in the editor are logged as `you`; edits through `deck_apply` and `depthcue apply` as `agent`.
A hand edit to the files is not logged, because nothing sees it happen.

An agent following the deck reads the log with `deck_get` and `view: "activity"`. The answer has `cursor`, the id of the
newest entry, and `entries`, the latest 100 after `since`. The agent keeps the cursor and sends it as `since` on its
next look, so it sees only what is new, including what the person did in the editor. `scene` narrows it to one slide.
The agent asks; nothing is pushed to it unless the client has the channel on.

`depthcue-mcp` also declares the `claude/channel` capability. While it runs it watches `audit.jsonl` and sends a
`notifications/claude/channel` message with what the person added: edits, comments and replies, one line each starting
with the slide id, as one message for a burst of saves. The agent's own entries are left out. A client that does not
have the channel on ignores the message, and `deck_get` with `since` stays the way to read the log. Claude Code takes
channels from servers it is started with channels for.

`depthcue control <deck-folder>` does the setup: it starts the editor, writes an MCP configuration for the folder, and
starts `claude --mcp-config <file> --dangerously-load-development-channels server:depthcue` in the deck folder. Claude
Code shows a confirmation for the channel when it starts. The editor stops when the session ends. `DEPTHCUE_CLAUDE`
names another command in place of `claude`, and `--print` prints both commands without running them.

The editor's Settings button (top bar) does the same from the page. It sets the model (`opus`, `sonnet`, a full name,
or empty for Claude Code's default) and the effort (`low` to `max`), shows the command, and has Copy command and Start
session. Start opens a terminal on this computer, on Windows or macOS, and runs the command in it; Claude Code asks you
to confirm the channel there. The two settings are kept in `controller.json` beside the deck. It is not part of the
deck: the revision does not move, an export leaves it out, and the page does not reload when it changes.
`depthcue control` reads it, and `--model` and `--effort` win over it. What Start runs always comes from the saved file,
never from the page's request, and a model name is limited to letters, digits and `. _ : -`.

## Helpers

`depthcue control` also loads a Claude Code plugin, `--plugin-dir` pointing at `agent/` in the installed package, with
four helpers the session can hand work to. Each sees only the deck tools it needs:

| Helper                | Deck tools                                   | What it does                                                                 |
| --------------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| `depthcue:reviewer`   | `deck_get`, `deck_render`, `deck_comment`    | Checks every scene and each claim against its sources; leaves comments.     |
| `depthcue:diagrammer` | `deck_get`, `deck_draw`, `deck_apply`, `deck_render` | Draws or fixes one diagram and renders until the scene has no diagnostics. |
| `depthcue:researcher` | `deck_get`, plus web search and fetch        | Finds sources for claims and hands them back; it does not edit the deck.     |
| `depthcue:notes`      | `deck_get`, `deck_apply`                     | Writes speaker notes and voice-over for named scenes.                        |

The reviewer and the researcher never change the deck, so they can run beside anything. The diagrammer and the notes
writer edit it, so the session runs one of them at a time. Two edits made at once still cannot overwrite each other:
`deck_apply` refuses a change made against an old revision, and the helper reads the deck again and redoes it. Only
the main session presents with `deck_present`. Ask for a helper by name ("have the reviewer check the deck"), or let
the session decide; `/agents` in Claude Code lists them.

`deck_render` without a `scene` checks every scene in one call and returns each scene's diagnostics without pictures,
the way `depthcue render <deck>` does. The reviewer starts there.

## A session that is already running

`depthcue control <deck-folder> --attach "<session name>"` makes a Claude session that is already running the deck's
controller, without restarting it. Claude sessions on one computer can message each other by name: `ListAgents` lists
them and `SendMessage` sends. Depthcue cannot send those messages itself, so `control` starts a relay: a Claude Code
session with the deck's tools and channel, named `depthcue relay <folder name>`, on Haiku unless `--model` says
otherwise. The deck's saved model and effort are for a session that decides, so the relay does not use them.

The relay:

- finds the named session when it starts and tells it which deck it relays and which tools it can run;
- sends it each editor event from the channel, unchanged;
- runs the deck's tools when that session asks, and replies with what they returned;
- does not act on messages from other sessions, and tells you about them in its terminal;
- says so in its terminal when the named session is not listed or cannot be reached, and works with you there instead.

Tell the attached session once that it controls the deck and should act on messages from the relay. A Claude session
treats another session's message as information, not as its user's request. If the attached session has the deck's
tools itself, from the MCP configuration in the README's "Connect an agent", it uses them and the relay only forwards events.

Limits: each event and each request is a turn on the relay's model, and each message between the sessions takes
seconds. The attached session must be in the session list on this computer; a cloud session can answer only while
Remote Control is connected and allowed to. A session in another permission mode than the relay holds the relay's
messages for your approval. The editor's Start session button starts an ordinary controller, not a relay.

## Related guides

- [The editor](editor.md): the drawer, the storyboard and the rest of the editor.
- [Placing blocks](placement.md): what a block's position is.
