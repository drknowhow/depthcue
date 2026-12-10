import type { FromSchema } from "json-schema-to-ts";
import type {
  ANCHOR_SIDES,
  BLOCK_KINDS,
  blockStyleSchema,
  brandSchema,
  DRAW_COLORS,
  deckSchema,
  FONT_PAIRS,
  facesSchema,
  LINE_DASHES,
  LINE_ENDS,
  LINE_ROUTES,
  SHAPES,
  sceneSchema,
  TEXT_ALIGNS,
  TEXT_SIZES,
  TONES,
  templateSchema,
} from "./schema.ts";

type DrawColor = (typeof DRAW_COLORS)[number];
/** What every element may carry, as `elementSchema` has it. */
interface ElementBase {
  id: string;
  rotate?: number;
  opacity?: number;
  group?: string;
  locked?: boolean;
  fill?: DrawColor;
  stroke?: DrawColor;
  width?: number;
  dash?: (typeof LINE_DASHES)[number];
}
interface LineLook {
  route?: (typeof LINE_ROUTES)[number];
  start?: (typeof LINE_ENDS)[number];
  end?: (typeof LINE_ENDS)[number];
  label?: string;
}
export interface AnchorEnd {
  id: string;
  side?: (typeof ANCHOR_SIDES)[number];
}
/**
 * One element of a drawing, written out by hand from `elementSchema`: the type generator cannot read that schema, and
 * a test keeps the two in step.
 */
export type DrawingElement =
  | (ElementBase & {
      kind: "shape";
      shape: (typeof SHAPES)[number];
      x: number;
      y: number;
      w: number;
      h: number;
      label?: string;
      tone?: (typeof TONES)[number];
      size?: (typeof TEXT_SIZES)[number];
    })
  | (ElementBase & {
      kind: "text";
      x: number;
      y: number;
      w: number;
      h: number;
      text: string;
      tone?: (typeof TONES)[number];
      size?: (typeof TEXT_SIZES)[number];
      align?: (typeof TEXT_ALIGNS)[number];
    })
  | (ElementBase & LineLook & { kind: "line"; points: [number, number][] })
  | (ElementBase & LineLook & { kind: "connector"; from: AnchorEnd; to: AnchorEnd })
  | (ElementBase & { kind: "path"; d: string });

export type Deck = FromSchema<typeof deckSchema>;
type RawScene = FromSchema<typeof sceneSchema>;
type RawBlock = RawScene["blocks"][number];
export type ElementKind = DrawingElement["kind"];
export type DrawingBlock = Omit<Extract<RawBlock, { type: "drawing" }>, "elements"> & {
  elements: DrawingElement[];
};
export type Block = Exclude<RawBlock, { type: "drawing" }> | DrawingBlock;
export type Scene = Omit<RawScene, "blocks"> & { blocks: Block[] };
export type BlockType = Block["type"];

/** A brand's own faces, with the built-in pair they fall back to. */
export type BrandFaces = FromSchema<typeof facesSchema>;
export type BrandFace = BrandFaces["display"];
/**
 * `brand/brand.json`. Its fonts are written out by hand: the schema chooses between a pair and faces with if and then,
 * which reads better in an error than oneOf, and which the type generator does not follow.
 */
export type Brand = Omit<FromSchema<typeof brandSchema>, "fonts"> & {
  fonts?: (typeof FONT_PAIRS)[number] | BrandFaces;
};
/** A template: a file under `brand/templates/`, or one of Depthcue's own. */
export type Template = FromSchema<typeof templateSchema>;
export type TemplateSlot = Template["slots"][number];
/** A component style: one of a brand's `styles`, or one of Depthcue's own. */
export type BlockStyle = FromSchema<typeof blockStyleSchema>;
/** What a slot accepts and a style is for: a text block by its role, any other block by its type. */
export type BlockKind = (typeof BLOCK_KINDS)[number];

export type Severity = "error" | "warning";

export interface Diagnostic {
  severity: Severity;
  code: string;
  /** Deck-relative file, for example `scenes/demand.json`. */
  file: string;
  /** JSON pointer inside the file; empty for the whole file. */
  path: string;
  message: string;
  /** What to change, when the fix is known. */
  fix?: string;
}
