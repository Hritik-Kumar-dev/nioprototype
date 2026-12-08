import { RUNS } from "./ollama-benchmark";
import { existingScores, type JudgeSheetModel, type RunLayout, type readJudgeSelection } from "./judge-sheet";
import type { PromptRatings } from "./openai-judge";

export type JudgeResults = {
  version: 1;
  sheetUrl: string;
  layout: RunLayout;
  models: JudgeSheetModel[];
  judgeModel: string;
  firstId: number;
  lastId: number;
  fingerprint: string;
  answerPromptIds?: number[];
  prompts: PromptRatings[];
};

export function ratingBlocks(
  results: JudgeResults, name: string, firstId: number, lastId: number,
  current: ReturnType<typeof readJudgeSelection>,
) {
  const model = results.models.find(({ label }) => label.toLowerCase() === name.trim().toLowerCase());
  if (!model) throw new Error(`Unknown model "${name}". Choose ${results.models.map(({ label }) => label).join(", ")}.`);
  if (firstId < results.firstId || lastId > results.lastId) {
    throw new Error(`Choose prompt IDs within the saved range ${results.firstId}–${results.lastId}.`);
  }
  const byId = new Map(results.prompts.map((prompt) => [prompt.id, prompt]));
  const currentById = new Map(current.prompts.map((prompt) => [prompt.id, prompt]));
  const currentModel = current.models.findIndex(({ label }) => label === model.label);
  if (current.layout !== results.layout || current.models[currentModel]?.ratingColumn !== model.ratingColumn) {
    throw new Error("The Sheet layout changed after these ratings were saved.");
  }
  const occupied = new Set<number>();
  for (const { row, ratingCells } of currentById.values()) {
    ratingCells[currentModel]!.forEach((cell, run) => {
      if (cell.trim()) occupied.add(row + run);
    });
  }
  const cells = new Map<number, string>();
  const promptIds = results.answerPromptIds?.filter((id) => id >= firstId && id <= lastId)
    ?? Array.from({ length: lastId - firstId + 1 }, (_, offset) => firstId + offset);
  for (const id of promptIds) {
    const prompt = byId.get(id);
    if (!prompt) throw new Error(`Prompt ${id} is pending. Resume the file or copy a finished subrange with --from and --to.`);
    const live = currentById.get(id);
    if (live?.row !== prompt.row) throw new Error(`Prompt ${id} moved after these ratings were saved.`);
    const runs = prompt.models.find(({ label }) => label === model.label)?.runs;
    const scores = runs?.map((rating) => rating?.score ?? null);
    if (!scores || scores.length !== RUNS || scores.some((score) =>
      score !== null && ![1, 2, 3, 4, 5].includes(score))) {
      throw new Error(`Invalid saved ratings for ${model.label}, prompt ${id}.`);
    }
    if (results.layout === "columns") {
      const existing = existingScores(live.ratingCells[currentModel]?.[0] ?? "");
      if (existing && scores.some((score, run) => score !== null && existing[run] === null)) {
        cells.set(prompt.row, JSON.stringify(scores.map((score, run) => existing[run] ?? score)));
      }
    } else {
      scores.forEach((score, run) => {
        const row = prompt.row + run;
        if (score !== null && !occupied.has(row)) cells.set(row, String(score));
      });
    }
  }

  const rows = [...cells.keys()].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const row of rows) {
    const previous = groups.at(-1);
    const previousRow = previous?.at(-1);
    let split = previousRow === undefined;
    for (let gap = (previousRow ?? row) + 1; gap < row && !split; gap++) {
      if (occupied.has(gap)) split = true;
    }
    if (split) groups.push([row]);
    else previous!.push(row);
  }
  if (!groups.length) throw new Error(`No new ratings to paste for ${model.label} in the selected range.`);
  const blocks = groups.map((group) => {
    const first = group[0]!;
    const last = group.at(-1)!;
    const tsv = Array.from({ length: last - first + 1 }, (_, offset) => cells.get(first + offset) ?? "").join("\n");
    return { first, last, tsv, ratedCells: group.length };
  });
  return { model, blocks };
}
