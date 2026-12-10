/**
 * The `draw` command: a diagram onto a slide from the command line, through the same planner as the agent's deck_draw
 * tool. The input names itself by its path: a `.json` file is a graph spec, a path under `assets/` is an SVG the deck
 * already holds, and any other `.svg` is a file to convert. Without --base-rev it prints the operations, to read or to
 * send with `depthcue apply`; with it, it applies them. Loaded only when it runs.
 */
import { readFileSync } from "node:fs";
import type { GraphSpec } from "@depthcue/core";
import { applyToFolder, openDeck } from "./deck-api.ts";
import { type DrawRequest, planDrawing } from "./draw.ts";
import { type Io, report, summary } from "./report.ts";

type Usage = (message: string) => number;

export interface DrawFlags {
  json: boolean;
  alt?: string | undefined;
  baseRev?: string | undefined;
  /** Any option that draw does not take. */
  stray: boolean;
}

/** `depthcue draw <deck-folder> <scene> <block> <graph.json | file.svg | assets/x.svg>`. */
export function drawCommand(positional: readonly string[], flags: DrawFlags, io: Io, usage: Usage): number {
  const [folder, scene, block, input, ...more] = positional;
  if (!folder || !scene || !block || !input) {
    return usage(
      "draw needs a deck folder, a scene, a drawing id, and a graph .json, an .svg or an assets/ SVG.",
    );
  }
  if (more.length > 0) return usage(`Unexpected argument ${more[0]}.`);
  if (flags.stray) return usage("draw takes --alt, --base-rev and --json.");

  const request: DrawRequest = { scene, block, ...(flags.alt === undefined ? {} : { alt: flags.alt }) };
  const path = input.replaceAll("\\", "/");
  try {
    if (path.startsWith("assets/")) request.asset = path;
    else if (path.toLowerCase().endsWith(".json"))
      request.graph = JSON.parse(readFileSync(input, "utf8")) as GraphSpec;
    else if (path.toLowerCase().endsWith(".svg")) request.svg = readFileSync(input, "utf8");
    else return usage(`${input} is not a graph .json, an .svg or an SVG under assets/.`);
  } catch (error) {
    io.err(`Could not read ${input}: ${(error as Error).message}`);
    return 2;
  }

  const opened = openDeck(folder);
  if (!opened.ok) {
    report(io, opened.diagnostics, flags.json);
    if (!flags.json) io.out(summary(opened.diagnostics));
    return 1;
  }
  const plan = planDrawing(opened.doc, folder, request);
  if (!plan.ok) {
    if (flags.json) io.out(JSON.stringify({ ok: false, message: plan.message }, null, 2));
    else io.err(plan.message);
    return 1;
  }
  const made = { elements: plan.elements, view: plan.view, skipped: plan.skipped };
  if (flags.baseRev === undefined) {
    // The operations go to standard output on their own, so they can be saved and applied as they are.
    if (flags.json) io.out(JSON.stringify({ ok: true, ...made, ops: plan.ops }, null, 2));
    else {
      io.out(JSON.stringify(plan.ops, null, 2));
      for (const line of plan.skipped) io.err(`Not converted: ${line}`);
    }
    return 0;
  }
  const outcome = applyToFolder(folder, plan.ops, flags.baseRev);
  if (!outcome.ok) {
    report(io, outcome.diagnostics, flags.json, { applied: false, code: outcome.code, rev: outcome.rev });
    if (!flags.json) io.out(`Rejected (${outcome.code}); nothing was written. ${outcome.hint}`);
    return outcome.code === "stale-revision" ? 3 : 1;
  }
  if (flags.json) {
    io.out(JSON.stringify({ ok: true, applied: true, rev: outcome.rev, ...made }, null, 2));
  } else {
    io.out(`Drew ${plan.elements} elements in ${block}. Revision ${outcome.prevRev} -> ${outcome.rev}`);
    for (const line of plan.skipped) io.out(`  not converted: ${line}`);
  }
  return 0;
}
