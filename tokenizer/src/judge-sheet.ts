import { columnLetter } from "./benchmark-sheet";
import { RUNS } from "./ollama-benchmark";

const FIRST_DATA_ROW = 4;
const modelNames = [
  [/^base model\b/i, "Base Model"],
  [/^lfm\s*2\.5\b/i, "LFM 2.5"],
  [/^llama\s*3\.1\b/i, "Llama 3.1"],
  [/^mistral\b/i, "Mistral 7B"],
  [/^granite\s*4\.2\b/i, "Granite 4.2"],
  [/^lfm\s*3[\s-]*omni\b/i, "LFM3 Omni"],
] as const;

export function benchmarkModelLabel(name: string) {
  return modelNames.find(([pattern]) => pattern.test(name))?.[1] ?? name;
}

export type JudgeSheetModel = { label: string; ratingColumn: string };
export type JudgePrompt = { id: number; row: number; text: string; answers: (string | null)[][] };
export type RunLayout = "columns" | "rows";
type SheetPrompt = JudgePrompt & { ratingCells: string[][] };

export function existingScores(cell: string): (number | null)[] | null {
  if (!cell.trim()) return Array<null>(RUNS).fill(null);
  try {
    const scores: unknown = JSON.parse(cell);
    if (Array.isArray(scores) && scores.length === RUNS &&
        scores.every((score) => score === null || [1, 2, 3, 4, 5].includes(score))) return scores;
  } catch {
    // Treat a nonempty cell in an unfamiliar format as occupied.
  }
  return null;
}

export function pendingAnswers(prompt: SheetPrompt, layout: RunLayout): (string | null)[][] {
  return prompt.answers.map((answers, index) => {
    const cells = prompt.ratingCells[index]!;
    if (layout === "rows") return answers.map((answer, run) => cells[run]?.trim() ? null : answer);
    const scores = existingScores(cells[0] ?? "");
    return answers.map((answer, run) => scores?.[run] === null ? answer : null);
  });
}

function finalAnswer(cell = "") {
  const parts = cell.split(/<\/think>/i);
  const answer = parts.at(-1)!.replace(/^(?:\s|\\[nr])+/, "").trimEnd();
  return answer && !/^<think>/i.test(answer) ? answer : null;
}

export function readJudgeSelection(cells: string[][], range?: { firstId: number; lastId: number }) {
  const [groups = [], sections = [], fields = []] = cells;
  const header = (value?: string) => value?.trim().toLowerCase();
  const hasPromptHeader = (row: string[]) => header(row[0]) === "id" && header(row[1]) === "prompt";
  let layout: RunLayout;
  if (hasPromptHeader(groups)) layout = "columns";
  else if (hasPromptHeader(sections) && header(sections[3]) === "response #") layout = "rows";
  else throw new Error("The selected tab needs the NIO benchmark's ID, Prompt, Response and Rating headers.");

  const responseHeaders = layout === "columns"
    ? Array.from({ length: RUNS }, (_, run) => `response ${run + 1}`)
    : ["response"];
  const labelRow = layout === "columns" ? sections : groups;
  const blocks = fields.flatMap((value, start) => {
    if (header(value) !== responseHeaders[0]) return [];
    const rating = start + (layout === "columns" ? RUNS + 2 : 2);
    if (header(fields[rating]) !== "rating" || responseHeaders.some((name, i) => header(fields[start + i]) !== name)) {
      throw new Error(`The response block at ${columnLetter(start)}3 does not match the Rating layout.`);
    }
    const name = labelRow[start]?.trim() || (start === 4 ? "Base Model" : "");
    if (!name) throw new Error(`The response block at ${columnLetter(start)}3 needs a model name.`);
    const label = benchmarkModelLabel(name);
    return [{ start, rating, label, ratingColumn: columnLetter(rating) }];
  });
  if (!blocks.length || blocks.length !== fields.filter((field) => header(field) === "rating").length ||
      new Set(blocks.map(({ label }) => label.toLowerCase())).size !== blocks.length) {
    throw new Error("Each benchmark model needs one uniquely named response block and Rating column.");
  }

  const rowsPerPrompt = layout === "columns" ? 1 : RUNS;
  const dataRows = cells.slice(FIRST_DATA_ROW - 1);
  const hasId = (row: string[]) => /^[1-9]\d*$/.test(row[0]?.trim() ?? "");
  const firstId = range?.firstId ?? Number(dataRows.find(hasId)?.[0]);
  const lastId = range?.lastId ?? Number(dataRows.findLast(hasId)?.[0]);
  if (!Number.isSafeInteger(firstId) || !Number.isSafeInteger(lastId) || lastId < firstId) {
    throw new Error("Could not find a valid range of prompt IDs on the linked tab.");
  }
  const prompts: SheetPrompt[] = [];
  for (let offset = FIRST_DATA_ROW - 1; offset < cells.length; offset += rowsPerPrompt) {
    const first = cells[offset]!;
    const id = Number(first[0]);
    if (id < firstId || id > lastId || !Number.isSafeInteger(id)) continue;
    const row = offset + 1;
    const text = first[1]?.trim();
    if (!text || id !== firstId + prompts.length) {
      throw new Error(`Expected prompt ID ${firstId + prompts.length} in order, with text, at Sheet row ${row}.`);
    }
    const runs = cells.slice(offset, offset + rowsPerPrompt);
    if (layout === "rows" && (runs.length !== RUNS || runs.some((run, i) =>
      Number(run[0]) !== id || (run[1]?.trim() && run[1].trim() !== text) || Number(run[3]) !== i + 1
    ))) {
      throw new Error(`Prompt ${id} must occupy ${RUNS} rows starting at row ${row}, with run numbers 1–${RUNS}.`);
    }
    const answers = blocks.map(({ start }) => Array.from({ length: RUNS }, (_, run) =>
      finalAnswer(layout === "columns" ? first[start + run] : runs[run]?.[start]),
    ));
    const ratingCells = blocks.map(({ rating }) => runs.map((run) => run[rating] ?? ""));
    prompts.push({ id, row, text, answers, ratingCells });
  }
  if (prompts.length !== lastId - firstId + 1) {
    throw new Error(`Could not find every prompt ID from ${firstId} through ${lastId} on the linked tab.`);
  }
  const models: JudgeSheetModel[] = blocks.map(({ label, ratingColumn }) => ({ label, ratingColumn }));
  const responseColumns = blocks.map(({ start }) => ({
    first: columnLetter(start),
    last: columnLetter(start + responseHeaders.length - 1),
  }));
  return { firstId, lastId, layout, models, prompts, responseColumns };
}

export function judgePlan(selection: ReturnType<typeof readJudgeSelection>) {
  const { layout, models, prompts, responseColumns } = selection;
  const lastRunOffset = layout === "rows" ? RUNS - 1 : 0;
  const firstRow = prompts[0]!.row;
  const lastRow = prompts.at(-1)!.row + lastRunOffset;
  return models.map(({ label, ratingColumn }, index) => {
    const { first, last } = responseColumns[index]!;
    const responseRange = `${first}${firstRow}:${last}${lastRow}`;
    let answerCount = 0;
    let pendingCount = 0;
    let firstRatingRow: number | undefined;
    let lastRatingRow: number | undefined;
    for (const prompt of prompts) {
      const { row, answers } = prompt;
      const pending = pendingAnswers(prompt, layout)[index]!;
      answers[index]!.forEach((answer, run) => {
        if (answer === null) return;
        answerCount++;
        if (pending[run] === null) return;
        const ratingRow = row + (layout === "rows" ? run : 0);
        firstRatingRow ??= ratingRow;
        lastRatingRow = ratingRow;
        pendingCount++;
      });
    }
    const pasteRange = firstRatingRow === undefined ? null
      : `${ratingColumn}${firstRatingRow}:${ratingColumn}${lastRatingRow}`;
    return { label, responseRange, answerCount, pendingCount, ratingColumn, pasteRange };
  });
}

export function selectJudgeModels(selection: ReturnType<typeof readJudgeSelection>, labels: string[]) {
  const indexes = labels.map((label) => {
    const index = selection.models.findIndex((model) => model.label.toLowerCase() === label.trim().toLowerCase());
    if (index === -1) {
      throw new Error(`Unknown model "${label}". Choose ${selection.models.map((model) => model.label).join(", ")}.`);
    }
    return index;
  });
  return {
    ...selection,
    models: indexes.map((index) => selection.models[index]!),
    responseColumns: indexes.map((index) => selection.responseColumns[index]!),
    prompts: selection.prompts.map((prompt) => ({
      ...prompt,
      answers: indexes.map((index) => prompt.answers[index]!),
      ratingCells: indexes.map((index) => prompt.ratingCells[index]!),
    })),
  };
}
