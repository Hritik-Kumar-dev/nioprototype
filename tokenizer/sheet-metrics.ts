import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { copyToClipboard } from "./src/benchmark-results";
import { parseSheetLink, readPublicSheetRows, RESTRUCTURED_SHEET } from "./src/benchmark-sheet";
import { errorMessage } from "./src/ollama-benchmark";
import { calculateSheetMetric, metricColumns, type SheetMetric } from "./src/sheet-metrics";

const metrics: SheetMetric[] = [
  "quality", "baseline-ttft", "normalized-ttft", "latency", "difficulty", "total-latency", "mean-rating",
];

async function main() {
  const { values } = parseArgs({ options: {
    quality: { type: "boolean" },
    "baseline-ttft": { type: "boolean" },
    "normalized-ttft": { type: "boolean" },
    latency: { type: "boolean" },
    difficulty: { type: "boolean" },
    "total-latency": { type: "boolean" },
    "mean-rating": { type: "boolean" },
    model: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
    "dry-run": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help || !process.argv.slice(2).length) {
    console.log([
      'npm run tokens:metrics -- --quality --model "LFM3 Omni" --from BM4',
      "Pick one metric per run: " + metrics.map((metric) => `--${metric}`).join(", "),
      "Use --from and --to with inclusive Sheet cells or row numbers. Omit --to to stop at the last computable value.",
      "Supply --model or give a cell inside the model block. Add --dry-run to see the destination without copying.",
      "All runs of the same prompt in the selected model block share a median TTFT baseline.",
    ].join("\n"));
    return;
  }
  const chosen = metrics.filter((metric) => values[metric]);
  const metric = chosen[0];
  if (chosen.length !== 1 || !metric) throw new Error("Select exactly one metric. Run with --help for the available flags.");

  const sheetUrl = process.env.JUDGE_SHEET_URL?.trim() || RESTRUCTURED_SHEET;
  const { id, gid } = parseSheetLink(sheetUrl);
  const result = calculateSheetMetric(await readPublicSheetRows(sheetUrl), metric, {
    model: values.model,
    from: values.from,
    to: values.to,
  });
  const label = metric === "total-latency" ? "Total latency (ms)" : metric === "mean-rating" ? "Mean rating" : metricColumns[metric];
  const span = result.target ? `${result.target}${result.first}:${result.target}${result.last}` : `rows ${result.first}–${result.last}`;
  console.log(`${result.model} | ${label} | ${result.count} values in ${span}.`);
  const blanks = result.last - result.first + 1 - result.count;
  if (blanks) console.log(`The output includes ${blanks} blank rows to preserve alignment.`);

  if (!values["dry-run"]) {
    const directory = join(import.meta.dir, ".cache", "metrics");
    await mkdir(directory, { recursive: true });
    const path = join(directory, `${metric}-${crypto.randomUUID()}.tsv`);
    const output = await copyToClipboard(result.tsv, path);
    console.log(output.copied ? "Copied to the clipboard." : `Saved TSV to ${output.path}.`);
  }
  if (result.target) {
    const cell = `${result.target}${result.first}`;
    const params = new URLSearchParams();
    if (gid !== null) params.set("gid", String(gid));
    params.set("range", cell);
    console.log(`Paste into ${cell} on Restructured Data Set.`);
    console.log(`https://docs.google.com/spreadsheets/d/${id}/edit#${params}`);
  } else {
    console.log(`This metric has no column in the model block. Use a separate column starting at row ${result.first}.`);
  }
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
