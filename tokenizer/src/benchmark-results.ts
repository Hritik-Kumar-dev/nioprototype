import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { RUNS, type benchmarkPrompt, type BenchmarkModel, type BenchmarkRun } from "./ollama-benchmark";

type Selection = {
  title?: string;
  first: number;
  last: number;
  headerRow?: number;
  promptRows: number[];
  models: BenchmarkModel[];
};

type SavedRow = { row: number; prompt: string; results: Awaited<ReturnType<typeof benchmarkPrompt>> };

const directory = resolve(import.meta.dir, "../.cache/ollama-benchmark");
const metrics = ["Response", "TTFT (ms)", "Latency (ms)", "Input tokens", "Output tokens", "Status"];
const cellLimit = 50_000;

export async function createResultsFile(selection: Selection) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  const path = join(directory, `${timestamp}-${crypto.randomUUID()}.ndjson`);
  await writeFile(path, JSON.stringify({ version: 1, ...selection }) + "\n", { flag: "wx", mode: 0o600 });
  return {
    path,
    append: (row: SavedRow) => appendFile(path, JSON.stringify(row) + "\n"),
  };
}

async function latestResultsFile() {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const name = names.filter((name) => name.endsWith(".ndjson")).sort().at(-1);
  if (!name) throw new Error("No saved benchmark results. Run the benchmark first.");
  return join(directory, name);
}

function clipboardText(value: string) {
  const line = value.replace(/\r\n|[\n\r\u2028\u2029]/g, "\\n").replaceAll("\t", "\\t").replaceAll("\0", "\\0");
  return /^\s*[="'+@-]/.test(line) ? `'${line}` : line;
}

function fitCell(text: string) {
  return text.slice(0, cellLimit).replace(/[\uD800-\uDBFF]$/, "");
}

function runCells(run: BenchmarkRun) {
  const response = clipboardText(run.response);
  const shortened = response.length > cellLimit ? "Response shortened for Sheets. Full text in results file." : null;
  const status = [shortened, run.issue].filter(Boolean).join(" ") || "OK";
  return [fitCell(response), run.ttftMs ?? "", run.latencyMs ?? "", run.inputTokens ?? "", run.outputTokens ?? "",
    fitCell(clipboardText(status))];
}

export async function copyResults(file?: string) {
  const path = file ? resolve(file) : await latestResultsFile();
  const lines = (await Bun.file(path).text()).split("\n");
  lines.pop(); // Ignore a partial write if the benchmark was interrupted.
  const header = lines.shift();
  if (!header) throw new Error(`No benchmark data in ${path}.`);
  const selection = JSON.parse(header) as Selection & { version: number };
  if (selection.version !== 1) throw new Error(`Unsupported benchmark results file ${path}.`);

  const savedRows = new Map<number, SavedRow>();
  for (const line of lines) {
    const saved = JSON.parse(line) as SavedRow;
    savedRows.set(saved.row, saved);
  }
  if (!savedRows.size) throw new Error(`No finished prompts in ${path}.`);

  const { first, last, models } = selection;
  const firstMissing = selection.promptRows.find((row) => !savedRows.has(row));
  const end = firstMissing === undefined ? last : firstMissing - 1;
  const headers = models.flatMap(({ label }) => Array.from({ length: RUNS }, (_, index) =>
    metrics.map((metric) => `${label} Run ${index + 1} ${metric}`),
  ).flat());
  const blank = Array<string>(headers.length).fill("").join("\t");
  const tsv = Array.from({ length: end - first + 1 }, (_, offset) => {
    const row = first + offset;
    if (row === selection.headerRow) return headers.join("\t");
    const saved = savedRows.get(row);
    return saved ? saved.results.flatMap(({ runs }) => runs.flatMap(runCells)).join("\t") : blank;
  }).join("\n");

  const copy = Bun.spawn(["pbcopy"], { stdin: new Blob([tsv]), stdout: "ignore", stderr: "inherit" });
  if (await copy.exited !== 0) throw new Error("Could not copy the benchmark results to the clipboard.");

  console.log(`Copied ${end - first + 1} rows by ${headers.length} columns from ${path}.`);
  if (selection.title) {
    const rows = first === end ? `row ${first}` : `rows ${first}–${end}`;
    console.log(`In ${selection.title}, select the first result column on row ${first} and paste. The block covers ${rows}.`);
  }
  if (firstMissing !== undefined) console.log(`Copied results through row ${end}. The run has pending prompts starting at row ${firstMissing}.`);
}
