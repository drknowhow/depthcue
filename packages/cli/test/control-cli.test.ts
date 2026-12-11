import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { writeController } from "../src/controller-file.ts";
import { run } from "../src/index.ts";
import { readLink } from "../src/link.ts";

const demo = fileURLToPath(new URL("../../../fixtures/decks/v0-1", import.meta.url));
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function capture() {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    io: { out: (line: string) => lines.push(line), err: (line: string) => errors.push(line) },
  };
}

/** A deck to control, and a program that stands in for Claude Code: it writes the arguments it got, then exits 7. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "depthcue-control-"));
  temps.push(root);
  const deck = join(root, "deck");
  cpSync(demo, deck, { recursive: true });
  const seen = join(root, "seen.json");
  const stand = join(root, "claude-stand-in.mjs");
  writeFileSync(
    stand,
    `import { writeFileSync, existsSync } from "node:fs";
writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.exit(7);`,
  );
  return { deck, seen, claude: [process.execPath, stand] as const };
}

describe("depthcue control", () => {
  it("shows both commands, and runs neither, with --print", async () => {
    const { deck, claude } = setup();
    const { io, lines } = capture();
    expect(await run(["control", deck, "--print"], io, { claude })).toBe(0);
    expect(lines[0]).toMatch(/^Editor: {2}depthcue edit /);
    const session = lines[1] ?? "";
    expect(session).toContain("--dangerously-load-development-channels server:depthcue");
    expect(session).toContain("--mcp-config");
    expect(session).toContain("--plugin-dir");
  });

  it("loads the deck helpers as a Claude Code plugin", async () => {
    const { deck, claude } = setup();
    const { io, lines } = capture();
    await run(["control", deck, "--print"], io, { claude });
    const dir = /--plugin-dir (\S+|"[^"]+")/.exec(lines[1] ?? "")?.[1]?.replaceAll('"', "") ?? "";
    expect(existsSync(join(dir, ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(dir, "agents", "reviewer.md"))).toBe(true);
  });

  it("writes a configuration that starts the deck's server on this folder", async () => {
    const { deck, claude } = setup();
    const { io, lines } = capture();
    await run(["control", deck, "--print"], io, { claude });
    const path = /--mcp-config (\S+|"[^"]+")/.exec(lines[1] ?? "")?.[1]?.replaceAll('"', "") ?? "";
    const config = JSON.parse(readFileSync(path.replaceAll("\\\\", "\\"), "utf8"));
    expect(config.mcpServers.depthcue.command).toBe(process.execPath);
    expect(config.mcpServers.depthcue.args[1]).toBe(resolve(deck));
    expect(existsSync(config.mcpServers.depthcue.args[0])).toBe(true);
  });

  it("starts the editor, starts the session with the channel on, and ends the editor with it", async () => {
    const { deck, seen, claude } = setup();
    const { io, lines, errors } = capture();
    expect(await run(["control", deck, "--port", "0"], io, { claude })).toBe(7);
    expect(errors).toEqual([]);
    expect(lines[0]).toMatch(/^Editing .* at http:\/\/127\.0\.0\.1:\d+\//);
    const got = JSON.parse(readFileSync(seen, "utf8"));
    expect(got.args).toEqual([
      "--mcp-config",
      expect.stringContaining("depthcue-control"),
      "--plugin-dir",
      expect.stringMatching(/agent$/),
      "--dangerously-load-development-channels",
      "server:depthcue",
    ]);
    expect(resolve(got.cwd)).toBe(resolve(deck));
    // The editor's link, which agents use to find it, is gone with the editor.
    expect(readLink(deck)).toBeUndefined();
  });

  it("starts a relay on a small model for a session named by --attach, whatever the deck's saved model", async () => {
    const { deck, seen, claude } = setup();
    writeController(deck, { model: "opus", effort: "max" });
    const { io, lines, errors } = capture();
    expect(await run(["control", deck, "--port", "0", "--attach", "Deck planning"], io, { claude })).toBe(7);
    expect(errors).toEqual([]);
    expect(lines.join("\n")).toContain('should act on messages from "depthcue relay deck"');
    const got = JSON.parse(readFileSync(seen, "utf8"));
    const args: string[] = got.args;
    expect(args.slice(0, 6)).toEqual([
      "--mcp-config",
      expect.stringContaining("depthcue-control"),
      "--plugin-dir",
      expect.stringMatching(/agent$/),
      "--dangerously-load-development-channels",
      "server:depthcue",
    ]);
    expect(args.slice(6, 10)).toEqual(["--model", "haiku", "--name", "depthcue relay deck"]);
    expect(args).not.toContain("--effort");
    const system = args[args.indexOf("--append-system-prompt") + 1] ?? "";
    expect(system).toContain('named "Deck planning"');
    expect(system).toContain(resolve(deck));
    // The first prompt comes last, after `--`, so no flag can take it as a value.
    expect(args.at(-2)).toBe("--");
    expect(args.at(-1)).toContain('find the session named "Deck planning"');
  });

  it("lets --model and --effort choose the relay's model", async () => {
    const { deck, claude } = setup();
    const { io, lines } = capture();
    await run(
      ["control", deck, "--print", "--attach", "Deck planning", "--model", "sonnet", "--effort", "low"],
      io,
      {
        claude,
      },
    );
    expect(lines[1]).toContain("--model sonnet --effort low --name");
    // One line, so it can be pasted into a terminal.
    expect(lines[1]).not.toContain("\n");
  });

  it("says how to get Claude Code when it cannot be started", async () => {
    const { deck } = setup();
    const { io, errors } = capture();
    expect(await run(["control", deck, "--port", "0"], io, { claude: ["depthcue-no-such-program"] })).toBe(2);
    expect(errors.join("\n")).toContain("DEPTHCUE_CLAUDE");
  });

  it("refuses what it does not take", async () => {
    const { deck } = setup();
    for (const argv of [
      ["control"],
      ["control", deck, "--json"],
      ["control", deck, "--port", "x"],
      ["check", deck, "--print"],
      ["control", deck, "--attach", " "],
      ["control", deck, "--attach", 'say "hi"'],
      ["check", deck, "--attach", "Deck planning"],
    ]) {
      const { io, errors } = capture();
      expect(await run(argv, io)).toBe(2);
      expect(errors.length).toBeGreaterThan(0);
    }
  });
});
