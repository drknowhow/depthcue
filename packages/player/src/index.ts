import "./player.css";

export { captionEdges, type Line, lineAt, linesFromText, linesFromWords, readWords } from "./captions.ts";
export { CHART_KIND_LABELS, chartTable, renderChart } from "./charts/draw.ts";
export { niceTicks } from "./charts/scale.ts";
export { h } from "./dom.ts";
export { renderDrawing } from "./drawing.ts";
export type { PlayerSource } from "./load.ts";
export { loadDeck, readDeckJson } from "./load.ts";
export type { Position, Route } from "./model.ts";
export {
  clampPosition,
  formatRoute,
  gatedIds,
  nextPosition,
  parseRoute,
  previousPosition,
  progress,
  revealedIds,
  stepCount,
} from "./model.ts";
export { firstPartyModules } from "./modules/index.ts";
export { firstPartyManifests } from "./modules/manifests.ts";
export type {
  HydrateContext,
  ModuleCode,
  ModuleEntry,
  ModuleEvent,
  ModuleHost,
  ModuleInstance,
  ModuleManifest,
  ModuleRegistry,
  ModuleState,
} from "./modules.ts";
export { createModuleHost, satisfies, settingFor } from "./modules.ts";
export type { Mode, Player, PlayerOptions, PlayerState } from "./player.ts";
export { mountPlayer } from "./player.ts";
export { renderReading } from "./reading.ts";
export { assetUrl, brandUrl, safeUrl } from "./safe.ts";
export type { RenderContext } from "./scene.ts";
export { renderChartTable, renderScene, renderSources } from "./scene.ts";
export type { Look } from "./style.ts";
export { applyLook, faceCss, lookKey } from "./style.ts";
export { numberText, renderTable, unitText } from "./table.ts";
export { renderFlow, renderSpans, renderText } from "./text.ts";
export type { VoiceState } from "./voice.ts";
