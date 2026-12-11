import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOOL_NAMES } from "../src/server.ts";

// The helpers that `depthcue control` loads into Claude Code as a plugin. Each names the deck tools it may use, so a
// renamed or removed tool must break here and not in a person's session.
const plugin = fileURLToPath(new URL("../../cli/agent", import.meta.url));
const SERVER = "depthcue";

interface Helper {
  file: string;
  name: string;
  description: string;
  tools: string[];
  body: string;
}

function helpers(): Helper[] {
  const dir = join(plugin, "agents");
  return readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .map((file) => {
      const text = readFileSync(join(dir, file), "utf8");
      const found = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
      if (!found) throw new Error(`${file} has no frontmatter`);
      const fields = Object.fromEntries(
        (found[1] as string).split("\n").map((line) => {
          const at = line.indexOf(":");
          return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
        }),
      );
      return {
        file,
        name: fields.name ?? "",
        description: fields.description ?? "",
        tools: (fields.tools ?? "").split(",").map((tool: string) => tool.trim()),
        body: found[2] as string,
      };
    });
}

const deckTools = (helper: Helper) =>
  helper.tools.filter((tool) => tool.startsWith("mcp__")).map((tool) => tool.replace(`mcp__${SERVER}__`, ""));

describe("the deck helpers", () => {
  it("is a plugin named depthcue with the four helpers", () => {
    const manifest = JSON.parse(readFileSync(join(plugin, ".claude-plugin", "plugin.json"), "utf8"));
    expect(manifest.name).toBe(SERVER);
    expect(helpers().map((helper) => helper.name)).toEqual(["diagrammer", "notes", "researcher", "reviewer"]);
  });

  it("names only tools the deck's server has, and each helper has a description and a prompt", () => {
    for (const helper of helpers()) {
      expect(helper.file).toBe(`${helper.name}.md`);
      expect(helper.description.length, helper.file).toBeGreaterThan(40);
      expect(helper.body.trim().length, helper.file).toBeGreaterThan(200);
      for (const tool of helper.tools.filter((name) => name.startsWith("mcp__"))) {
        expect(tool.startsWith(`mcp__${SERVER}__`), `${helper.file}: ${tool}`).toBe(true);
      }
      for (const tool of deckTools(helper)) {
        expect(TOOL_NAMES as readonly string[], `${helper.file}: ${tool}`).toContain(tool);
      }
    }
  });

  it("keeps presenting with the main session, and the reviewer and the researcher read-only", () => {
    const byName = Object.fromEntries(helpers().map((helper) => [helper.name, deckTools(helper)]));
    for (const tools of Object.values(byName)) expect(tools).not.toContain("deck_present");
    for (const name of ["reviewer", "researcher"]) {
      for (const writer of ["deck_apply", "deck_draw", "deck_asset", "deck_export"]) {
        expect(byName[name], `${name}: ${writer}`).not.toContain(writer);
      }
    }
  });
});
