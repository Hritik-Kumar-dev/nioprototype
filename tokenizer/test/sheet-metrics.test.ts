import { expect, test } from "bun:test";
import { BLOCK_HEADERS } from "../src/benchmark-sheet";
import { calculateSheetMetric } from "../src/sheet-metrics";

function run(id: number, index: number, ttft: string, rating: string, tokens: string, extra: string, machine: string) {
  return [String(id), "Prompt", "general", String(index), "Answer", ttft, rating, tokens, "", "", "", "", "", "", extra, machine];
}

const sheet = [
  ["Prompt Metadata", "", "", "", "LFM 3-Omni (Vivek)"],
  ["ID", "Prompt", "Type", "Response #"],
  ["", "", "", "", ...BLOCK_HEADERS, "Machine"],
  run(1, 1, "100", "4", "10", "Latency (ms) 120", "A"),
  run(1, 2, "300", "2", "10", "Latency (ms) 1,350.5", "A"),
  run(1, 3, "700", "5", "10", "", "B"),
  run(1, 4, "900", "3", "64", "", "A"),
  run(2, 1, "400", "", "70", "", "A"),
  run(2, 2, "[100, 200]", "5", "70", "Issue: timeout", "A"),
  run(3, 1, "", "", "", "", ""),
];
const options = { model: "LFM3 Omni" };

test("each prompt's runs share a median, even for a one-cell paste", () => {
  const cell = { ...options, from: "K7", to: "K7" };
  expect(calculateSheetMetric(sheet, "baseline-ttft", cell)).toMatchObject({ target: "K", first: 7, last: 7, tsv: "500" });
  expect(calculateSheetMetric(sheet, "normalized-ttft", cell)).toMatchObject({ target: "L", tsv: "1.8" });
  expect(calculateSheetMetric(sheet, "latency", cell)).toMatchObject({ target: "M", tsv: "0.8" });
  expect(calculateSheetMetric(sheet, "difficulty", cell)).toMatchObject({ target: "N", tsv: "0.36" });
  expect(calculateSheetMetric(sheet, "baseline-ttft", options).tsv).toBe("500\n500\n500\n500\n400");
});

test("difficulty averages complete runs and repeats that prompt score on recorded rows", () => {
  const rows = sheet.toSpliced(7, 0, run(1, 5, "", "", "", "", ""));
  expect(calculateSheetMetric(rows, "difficulty", options)).toMatchObject({
    target: "N", last: 8, tsv: "0.36\n0.36\n0.36\n0.36\n0.36",
  });
});

test("quality is per run, optional means are per prompt, and raw latency comes from Extra", () => {
  const quality = calculateSheetMetric(sheet, "quality", { from: "J4" });
  expect(quality).toMatchObject({ model: "LFM3 Omni", target: "J", last: 9, count: 5, tsv: "0.25\n0.75\n0\n0.5\n\n0" });
  expect(calculateSheetMetric(sheet, "mean-rating", options)).toMatchObject({ target: null, tsv: "3.5\n\n\n\n5" });
  expect(calculateSheetMetric(sheet, "total-latency", options)).toMatchObject({ target: null, last: 5, tsv: "120\n1350.5" });
  expect(() => calculateSheetMetric(sheet, "difficulty", { ...options, from: "N8" })).toThrow("No valid inputs");
});
