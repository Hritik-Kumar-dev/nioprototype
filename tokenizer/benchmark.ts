import { parseArgs } from "node:util";
import { auth, sheets } from "@googleapis/sheets";
import { copyResults, createResultsFile } from "./src/benchmark-results";
import { openPromptSheet } from "./src/benchmark-sheet";
import { benchmarkPrompt, checkModels, errorMessage, RUNS, type OllamaConfig } from "./src/ollama-benchmark";

const modelFields = [
  ["LFM 2.5", "MODEL_LFM_2_5"],
  ["Llama 3.1", "MODEL_LLAMA_3_1"],
  ["Mistral 7B", "MODEL_MISTRAL_7B"],
  ["Granite 4.2", "MODEL_GRANITE_4_2"],
  ["LFM3 Omni", "MODEL_LFM3_OMNI"],
] as const;

function env(key: string): string | undefined {
  return process.env[key]?.trim() || undefined;
}

function positiveInt(key: string, fallback: number) {
  const value = Number(env(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} must be a positive integer.`);
  return value;
}

function readConfig(): OllamaConfig {
  const models = modelFields.flatMap(([label, key]) => {
    const id = env(key);
    return id ? [{ label, id }] : [];
  });
  if (!models.length) throw new Error(`Set at least one model ID in tokenizer/.env.local. Model fields: ${modelFields.map(([, key]) => key).join(", ")}.`);

  const baseUrl = env("OLLAMA_URL") ?? "http://127.0.0.1:11434";
  const url = URL.parse(baseUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("OLLAMA_URL must be an HTTP or HTTPS base URL.");
  }
  let options: Record<string, unknown> | undefined;
  const rawOptions = env("OLLAMA_OPTIONS");
  if (rawOptions) {
    const parsed: unknown = JSON.parse(rawOptions);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("OLLAMA_OPTIONS must be a JSON object.");
    }
    options = parsed as Record<string, unknown>;
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    models,
    options,
    parallelism: positiveInt("BENCHMARK_PARALLEL_MODELS", 2),
    timeoutMs: positiveInt("OLLAMA_TIMEOUT_MS", 600_000),
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    prompt: { type: "string" },
    copy: { type: "boolean" },
    file: { type: "string" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log("Run `bun run benchmark` to benchmark a Google Sheets range and save results locally.\n" +
      "Run `bun run benchmark --prompt \"Your prompt\"` to benchmark one prompt without Google Sheets.\n" +
      "Run `bun run benchmark --copy` to copy the latest saved results. Use `--file <path>` to select an older run.\n" +
      "Set your Ollama model IDs and Sheet URL in tokenizer/.env.local. See tokenizer/README.md for setup.");
    return;
  }
  if (values.copy) {
    if (values.prompt !== undefined) throw new Error("Run --copy and --prompt as separate commands.");
    await copyResults(values.file);
    return;
  }
  if (values.file !== undefined) throw new Error("Use --file with --copy.");
  const config = readConfig();

  if (values.prompt !== undefined) {
    if (!values.prompt.trim()) throw new Error("Enter a non-empty prompt.");
    await checkModels(config);
    const file = await createResultsFile({ first: 1, last: 1, models: config.models, promptRows: [1] });
    const results = await benchmarkPrompt(config, values.prompt);
    await file.append({ row: 1, prompt: values.prompt, results });
    console.log(JSON.stringify(results, null, 2));
    console.error(`Saved to ${file.path}`);
    if (results.some(({ runs }) => runs.some(({ issue }) => issue))) process.exitCode = 1;
    return;
  }

  const link = env("BENCHMARK_SHEET_URL");
  if (!link) throw new Error("Set BENCHMARK_SHEET_URL in tokenizer/.env.local or use --prompt for a single prompt.");
  const client = new auth.GoogleAuth({ scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  const api = sheets({ version: "v4", auth: client });
  const source = await openPromptSheet(api, link, {
    tab: env("BENCHMARK_SOURCE_TAB"),
    header: env("BENCHMARK_PROMPT_HEADER") ?? "Prompt",
    headerRow: positiveInt("BENCHMARK_HEADER_ROW", 1),
  });

  const lines = console[Symbol.asyncIterator]();
  let selection: Awaited<ReturnType<typeof source.readPrompts>>;
  try {
    console.log(`Reading prompts from column ${source.column} in ${source.title}. Enter row numbers or cell addresses.`);
    process.stdout.write("First prompt cell: ");
    const first = (await lines.next()).value;
    if (!first) throw new Error("A first prompt cell is required.");
    process.stdout.write("Last prompt cell (inclusive): ");
    const last = (await lines.next()).value;
    if (!last) throw new Error("A last prompt cell is required.");
    selection = await source.readPrompts(first, last);
  } finally {
    await lines.return?.();
  }
  const { prompts, ...range } = selection;
  if (!prompts.length) throw new Error("There are no prompts in that range.");

  await checkModels(config);
  const file = await createResultsFile({
    ...range,
    title: source.title,
    models: config.models,
    promptRows: prompts.map(({ row }) => row),
  });
  const requestCount = prompts.length * config.models.length * RUNS;
  console.log(`${requestCount} requests for ${prompts.length} prompts across ${config.models.length} models.`);
  console.log(`Saving to ${file.path}`);

  let issueCount = 0;
  let completed = 0;
  for (const { row, text } of prompts) {
    const results = await benchmarkPrompt(config, text);
    await file.append({ row, prompt: text, results });
    issueCount += results.flatMap(({ runs }) => runs).filter(({ issue }) => issue).length;
    completed += 1;
    console.log(`Saved ${source.column}${row} (${completed}/${prompts.length}).`);
  }
  console.log(`Saved all ${requestCount} runs to ${file.path}. Runs with issues: ${issueCount}.`);
  console.log("Run npm run tokens:benchmark -- --copy to copy the latest results.");
  if (issueCount) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
