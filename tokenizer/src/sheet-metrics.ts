import { BLOCK_HEADERS, columnIndex, columnLetter } from "./benchmark-sheet";
import { benchmarkModelLabel } from "./judge-sheet";
import { RUNS } from "./ollama-benchmark";

export const metricColumns = {
  quality: "q (quality)",
  "baseline-ttft": "baseline ttft",
  "normalized-ttft": "normalized ttft",
  latency: "t (latency)",
  difficulty: "difficulty",
} as const;

export type SheetMetric = keyof typeof metricColumns | "total-latency" | "mean-rating";
const normalize = (value?: string) => (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const offset = (header: string) => BLOCK_HEADERS.indexOf(header);

function modelBlocks(cells: string[][]) {
  const [names = [], sections = [], fields = []] = cells;
  if (normalize(sections[0]) !== "id" || normalize(sections[3]) !== "response") {
    throw new Error("Expected the Restructured Data Set layout with one response per row.");
  }
  const blocks = fields.flatMap((field, start) => {
    if (normalize(field) !== "response") return [];
    if (BLOCK_HEADERS.some((expected, i) => normalize(expected) !== normalize(fields[start + i]))) {
      throw new Error(`The benchmark headers at ${columnLetter(start)}3 are out of order.`);
    }
    const label = names[start]?.trim();
    if (!label) throw new Error(`Missing model name at ${columnLetter(start)}1.`);
    return [{ start, name: benchmarkModelLabel(label) }];
  });
  if (!blocks.length) throw new Error("No benchmark model blocks were found.");
  return blocks;
}

function cellAddress(value?: string, fallback?: number) {
  if (value === undefined && fallback !== undefined) return { row: fallback, column: undefined };
  const match = value?.trim().match(/^\$?([A-Z]+)?\$?([1-9]\d*)$/i);
  const row = Number(match?.[2]);
  if (!Number.isSafeInteger(row) || row < 4) throw new Error("Use a data row or cell at row 4 or later, such as BJ4.");
  return { row, column: match?.[1] ? columnIndex(match[1]) : undefined };
}

function numeric(value = "") {
  const text = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text.replaceAll(",", ""));
  return Number.isFinite(number) ? number : null;
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function average(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function calculateSheetMetric(cells: string[][], metric: SheetMetric, options: {
  model?: string;
  from?: string;
  to?: string;
}) {
  const blocks = modelBlocks(cells);
  const from = cellAddress(options.from, 4);
  const to = options.to === undefined ? undefined : cellAddress(options.to);
  const column = from.column ?? to?.column;
  const model = options.model === undefined
    ? blocks.find(({ start }) => column !== undefined && column >= start && column < start + BLOCK_HEADERS.length)
    : blocks.find(({ name }) => name.toLowerCase() === options.model?.trim().toLowerCase());
  if (!model) throw new Error(`Choose --model from ${blocks.map(({ name }) => name).join(", ")}, or give a cell in its block.`);
  const inModel = (column: number | undefined) =>
    column === undefined || (column >= model.start && column < model.start + BLOCK_HEADERS.length);
  if (!inModel(from.column) || !inModel(to?.column)) throw new Error(`Choose cells in the ${model.name} block or use row numbers.`);
  const lastRow = to?.row ?? cells.length;
  if (lastRow < from.row || lastRow > cells.length) throw new Error(`Choose an inclusive row range within rows 4–${cells.length}.`);
  const times = new Map<number, number[]>();
  const promptRatings = new Map<number, number[]>();
  const records = cells.slice(3).map((row) => {
    const input = (header: string) => row[model.start + offset(header)];
    const id = numeric(row[0]);
    const run = numeric(row[3]);
    const valid = id !== null && Number.isSafeInteger(id) && id > 0 &&
      run !== null && Number.isSafeInteger(run) && run >= 1 && run <= RUNS;
    const ttft = numeric(input("ttft (ms)"));
    const rating = numeric(input("rating"));
    const validRating = valid && rating !== null && rating >= 1 && rating <= 5 ? rating : null;
    const validTtft = valid && ttft !== null && ttft > 0 ? ttft : null;
    if (validTtft !== null) {
      if (!times.has(id!)) times.set(id!, []);
      times.get(id!)!.push(validTtft);
    }
    if (validRating !== null) {
      if (!promptRatings.has(id!)) promptRatings.set(id!, []);
      promptRatings.get(id!)!.push(validRating);
    }
    const extra = input("extra")?.trim();
    const elapsed = extra?.match(/^latency\s*\(ms\)\s*:?\s*(.+)$/i)?.[1] ?? extra;
    const recorded = Boolean(input("response")?.trim()) || validRating !== null || validTtft !== null;
    return { valid, recorded, id, run, rating: validRating, ttft: validTtft, totalLatency: numeric(elapsed) };
  });
  const baselines = new Map([...times].map(([group, ttfts]) => [group, median(ttfts)]));
  const runDifficulties = new Map<number, number[]>();
  const measured = records.map((record) => {
    const quality = record.rating === null ? null : (5 - record.rating) / 4;
    const baseline = record.ttft === null ? null : baselines.get(record.id!)!;
    const normalized = baseline === null ? null : record.ttft! / baseline;
    const latency = normalized === null ? null : Math.min(1, Math.max(0, normalized - 1));
    if (metric === "difficulty" && quality !== null && latency !== null) {
      const id = record.id!;
      if (!runDifficulties.has(id)) runDifficulties.set(id, []);
      runDifficulties.get(id)!.push(0.8 * quality + 0.2 * latency);
    }
    return { ...record, quality, baseline, normalized, latency };
  });
  const promptDifficulty = new Map([...runDifficulties].map(([id, scores]) => [id, average(scores)]));

  const values = measured.slice(from.row - 4, lastRow - 3).map((record) => {
    if (!record.valid) return null;
    switch (metric) {
      case "quality": return record.quality;
      case "baseline-ttft": return record.baseline;
      case "normalized-ttft": return record.normalized;
      case "latency": return record.latency;
      case "difficulty": return record.recorded ? promptDifficulty.get(record.id!) ?? null : null;
      case "total-latency": return record.totalLatency;
      case "mean-rating": return record.run === 1 ? average(promptRatings.get(record.id!) ?? []) : null;
    }
  });
  const end = values.findLastIndex((value) => value !== null);
  if (end === -1) throw new Error(`No valid inputs to calculate ${metric} for ${model.name} in rows ${from.row}–${lastRow}.`);
  const output = values.slice(0, end + 1);
  const target = metric === "total-latency" || metric === "mean-rating"
    ? null : columnLetter(model.start + offset(metricColumns[metric]));
  return {
    model: model.name, target, first: from.row, last: from.row + end,
    count: output.filter((value) => value !== null).length,
    tsv: output.map((value) => value === null ? "" : String(Number(value.toFixed(8)))).join("\n"),
  };
}
