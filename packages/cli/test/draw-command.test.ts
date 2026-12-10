// `depthcue draw`: a graph or an SVG onto a slide from the command line, printed as operations or applied.
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../src/index.ts";
import { temporaryFolders } from "./brand-import-fixtures.ts";

const make = temporaryFolders();
const demo = fileURLToPath(new URL("../../../fixtures/decks/demo-0-3", import.meta.url));

async function cli(...args: string[]) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await run(args, { out: (line) => lines.push(line), err: (line) => errors.push(line) });
  return { code, out: lines.join("\n"), err: errors.join("\n") };
}

function deck(): string {
  const dir = make();
  cpSync(demo, dir, { recursive: true });
  return dir;
}

function graph(): string {
  const path = join(make(), "flow.json");
  writeFileSync(
    path,
    JSON.stringify({
      kind: "flow",
      nodes: [
        { id: "orders", label: "Orders" },
        { id: "dedupe", label: "Deduplicate" },
        { id: "count", label: "One count" },
      ],
      edges: [
        { from: "orders", to: "dedupe" },
        { from: "dedupe", to: "count" },
      ],
    }),
  );
  return path;
}

const scene = (dir: string) => readFileSync(join(dir, "scenes", "method.json"), "utf8");

describe("depthcue draw", () => {
  it("prints the operations for a graph and writes nothing", async () => {
    const dir = deck();
    const before = scene(dir);
    const drawn = await cli("draw", dir, "method", "pipeline", graph(), "--alt", "Orders become one count.");
    expect(drawn.code, drawn.err).toBe(0);
    const ops = JSON.parse(drawn.out);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      op: "block.add",
      scene: "method",
      block: { id: "pipeline", type: "drawing" },
    });
    expect(ops[0].block.elements).toHaveLength(5);
    expect(scene(dir)).toBe(before);
  });

  it("applies with --base-rev, and the deck still checks clean", async () => {
    const dir = deck();
    const rev = (await cli("rev", dir)).out.trim();
    const drawn = await cli(
      "draw",
      dir,
      "method",
      "pipeline",
      graph(),
      "--alt",
      "Orders.",
      "--base-rev",
      rev,
      "--json",
    );
    expect(drawn.code, drawn.err).toBe(0);
    expect(JSON.parse(drawn.out)).toMatchObject({ ok: true, applied: true, elements: 5 });
    expect(JSON.parse(scene(dir)).blocks.some((block: { id: string }) => block.id === "pipeline")).toBe(true);
    const checked = await cli("check", dir);
    expect(checked.code, checked.out).toBe(0);

    const stale = await cli("draw", dir, "method", "pipeline", graph(), "--base-rev", rev);
    expect(stale.code).toBe(3);
  });

  it("converts an SVG the deck holds into elements in the deck's colors", async () => {
    const dir = deck();
    const drawn = await cli(
      "draw",
      dir,
      "method",
      "flowchart",
      "assets/method.svg",
      "--alt",
      "Two channels.",
      "--json",
    );
    expect(drawn.code, drawn.err).toBe(0);
    const result = JSON.parse(drawn.out);
    expect(result.view).toEqual({ w: 640, h: 360 });
    expect(result.elements).toBeGreaterThan(3);
    const colors = JSON.stringify(result.ops[0].block.elements);
    expect(colors).not.toMatch(/#[0-9a-f]{3,6}/i);
  });

  it("says what is missing or wrong", async () => {
    const dir = deck();
    const noAlt = await cli("draw", dir, "method", "pipeline", graph());
    expect(noAlt.code).toBe(1);
    expect(noAlt.err).toContain("needs `alt`");
    const notInput = await cli("draw", dir, "method", "pipeline", "notes.txt", "--alt", "X.");
    expect(notInput.code).toBe(2);
    expect(notInput.err).toContain("not a graph .json");
    const short = await cli("draw", dir, "method");
    expect(short.code).toBe(2);
    const stray = await cli("draw", dir, "method", "pipeline", graph(), "--alt", "X.", "--port", "3");
    expect(stray.code).toBe(2);
  });
});
