import { appendFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { RUNS, selectModels, type benchmarkPrompt, type BenchmarkModel, type BenchmarkRun } from "./ollama-benchmark";

type ClipboardCommand = { file: string; args: string[] };

export function clipboardCommand(platform: NodeJS.Platform): ClipboardCommand | undefined {
  if (platform === "darwin") return { file: "pbcopy", args: [] };
  if (platform === "linux") return { file: "xclip", args: ["-selection", "clipboard"] };
  if (platform === "win32") return {
    file: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", [
      "$ErrorActionPreference = 'Stop'",
      "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
      "Set-Clipboard -Value ([Console]::In.ReadToEnd())",
    ].join("; ")],
  };
}

async function copyToClipboard(text: string, resultsPath: string) {
  const command = clipboardCommand(process.platform);
  const executable = command && Bun.which(command.file);
  if (command && executable) {
    try {
      const input = process.platform === "win32" ? text.replaceAll("\n", "\r\n") : text;
      const copy = Bun.spawn([executable, ...command.args], { stdin: new Blob([input]), stdout: "ignore", stderr: "inherit" });
      if (await copy.exited === 0) return { copied: true } as const;
    } catch (error) {
      console.error(`Could not start ${command.file}.`, error);
    }
  }
  const path = resultsPath.replace(/(?:\.ndjson)?$/i, ".tsv");
  await writeFile(path, text);
  return { copied: false, path, command: command?.file } as const;
}

type Selection = {
  title?: string;
  layout?: { firstDataRow: number; columns: Record<string, string> };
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

function sheetRunCells(runs: BenchmarkRun[]) {
  const responses = runs.map(({ response }) => {
    const text = clipboardText(response);
    const suffix = " [Shortened for Sheets. Full text in the results file.]";
    return text.length > cellLimit
      ? text.slice(0, cellLimit - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix
      : text;
  });
  return [
    ...responses,
    JSON.stringify(runs.map(({ ttftMs }) => ttftMs)),
    "", // Difficulty
    "", // Rating
    JSON.stringify(runs.map(({ inputTokens }) => inputTokens)),
    JSON.stringify(runs.map(({ outputTokens }) => outputTokens)),
    `Latency (ms) ${JSON.stringify(runs.map(({ latencyMs }) => latencyMs))}`,
  ];
}

export async function copyResults(file?: string, modelName?: string) {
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

  const { last, models, layout } = selection;
  const first = Math.max(selection.first, layout?.firstDataRow ?? 1);
  const firstMissing = selection.promptRows.find((row) => !savedRows.has(row));
  const end = firstMissing === undefined ? last : firstMissing - 1;
  if (end < first) throw new Error(`No finished prompt rows to paste from ${path}.`);

  let selected = selectModels(models, modelName);
  let pasteColumn: string | undefined;
  if (layout) {
    const labels = Object.keys(layout.columns);
    selected = selected.toSorted((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label));
    const start = labels.indexOf(selected[0]!.label);
    if (start < 0 || selected.some(({ label }, index) => label !== labels[start + index])) {
      throw new Error("These model blocks are separated in the Sheet. Use --copy --model with one model name at a time.");
    }
    pasteColumn = layout.columns[selected[0]!.label];
  }
  const headers = selected.flatMap(({ label }) => Array.from({ length: RUNS }, (_, index) =>
    metrics.map((metric) => `${label} Run ${index + 1} ${metric}`),
  ).flat());
  const modelWidth = layout ? RUNS + 6 : RUNS * metrics.length;
  const blank = Array<string>(modelWidth).fill("");
  const tsv = Array.from({ length: end - first + 1 }, (_, offset) => {
    const row = first + offset;
    if (!layout && row === selection.headerRow) return headers.join("\t");
    const saved = savedRows.get(row);
    return selected.flatMap(({ label }) => {
      const runs = saved?.results.find(({ model }) => model.label === label)?.runs;
      if (!runs) return blank;
      if (runs.length !== RUNS) throw new Error(`Saved row ${row} for ${label} has ${runs.length} responses. Expected ${RUNS}.`);
      return layout ? sheetRunCells(runs) : runs.flatMap(runCells);
    }).join("\t");
  }).join("\n");

  const destination = await copyToClipboard(tsv, path);
  if (destination.copied) {
    console.log(`Copied ${end - first + 1} rows by ${selected.length * modelWidth} columns from ${path}.`);
  } else {
    const reason = destination.command ? `${destination.command} could not copy to the clipboard.` : "Clipboard copying is unavailable on this platform.";
    console.log(`${reason} Wrote ${end - first + 1} rows to ${destination.path}. Paste the TSV starting at the cell below.`);
  }

  if (pasteColumn) {
    console.log(`Paste into ${pasteColumn}${first} on the linked Sheet tab. The block covers rows ${first}–${end}.`);
  } else if (selection.title) {
    const rows = first === end ? `row ${first}` : `rows ${first}–${end}`;
    console.log(`In ${selection.title}, select the first result column on row ${first} and paste. The block covers ${rows}.`);
  }
  if (firstMissing !== undefined) console.log(`Copied results through row ${end}. The run has pending prompts starting at row ${firstMissing}.`);
}
