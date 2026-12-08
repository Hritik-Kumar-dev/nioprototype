import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { copyToClipboard } from "./src/benchmark-results";
import { parseSheetLink, readPublicSheetRows, RESTRUCTURED_SHEET } from "./src/benchmark-sheet";
import { ratingBlocks, type JudgeResults } from "./src/judge-results";
import { judgePlan, pendingAnswers, readJudgeSelection, selectJudgeModels } from "./src/judge-sheet";
import { errorMessage } from "./src/ollama-benchmark";
import { JUDGE_MODEL, JUDGE_SYSTEM_PROMPT, judgePrompt } from "./src/openai-judge";

const directory = join(import.meta.dir, ".cache/judge");
const batchSize = 4;

function promptRange(from?: string, to?: string, saved?: JudgeResults) {
  const firstId = from === undefined ? saved?.firstId : Number(from);
  const lastId = to === undefined ? saved?.lastId : Number(to);
  if (firstId === undefined || lastId === undefined || !Number.isSafeInteger(firstId) ||
      !Number.isSafeInteger(lastId) || firstId < 1 || lastId < firstId) {
    throw new Error("Pass an inclusive prompt ID range with --from and --to, for example --from 1 --to 5.");
  }
  return { firstId, lastId };
}

async function readResults(path: string) {
  const results = (await Bun.file(path).json()) as JudgeResults;
  if (results?.version !== 1 || !Array.isArray(results.prompts) || !Array.isArray(results.models) ||
      (results.layout !== "columns" && results.layout !== "rows")) {
    throw new Error(`Unsupported judge results file ${path}.`);
  }
  return results;
}

async function saveResults(path: string, results: JudgeResults) {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(results, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

function sameSheetTab(left: string, right: string) {
  const a = parseSheetLink(left);
  const b = parseSheetLink(right);
  return a.id === b.id && a.gid === b.gid;
}

async function latestResults(modelName: string, sheetUrl: string) {
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of files.filter((name) => name.endsWith(".json")).sort().reverse()) {
    const path = join(directory, file);
    const results = await readResults(path);
    if (!sameSheetTab(results.sheetUrl, sheetUrl)) continue;
    const model = results.models.find(({ label }) => label.toLowerCase() === modelName.toLowerCase());
    if (model && results.prompts.some(({ models }) =>
      models.some(({ label, runs }) => label === model.label && runs.some((run) => run !== null)))) {
      return { path, results };
    }
  }
  throw new Error(`No saved ratings for "${modelName}" on the configured tab. Grade that model on this tab first.`);
}

async function main() {
  const { values } = parseArgs({ options: {
    from: { type: "string" },
    to: { type: "string" },
    list: { type: "boolean" },
    copy: { type: "boolean" },
    model: { type: "string" },
    file: { type: "string" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log([
      "npm run tokens:judge -- --list     Show every model, response range and Rating column",
      'npm run tokens:judge -- --model "LFM 2.5"     Grade the selected model\'s unrated responses',
      "Add --from 1 --to 5 to restrict grading to those prompt IDs.",
      'npm run tokens:judge -- --copy --model "LFM 2.5"     Copy one model\'s Rating column',
      "Use --file <absolute path> to resume grading or copy a specific results file.",
      "Set OPENAI_API_KEY in the root .env. The judge defaults to the Restructured Data Set tab.",
    ].join("\n"));
    return;
  }

  const file = values.file ? resolve(values.file) : undefined;
  const configuredSheet = process.env.JUDGE_SHEET_URL?.trim() || RESTRUCTURED_SHEET;
  const saved = file ? await readResults(file) : undefined;
  if (saved && !sameSheetTab(saved.sheetUrl, configuredSheet)) {
    throw new Error("That results file belongs to a different tab. Grade the model on the configured tab first.");
  }
  const modelName = values.model?.trim();
  if (values.model !== undefined && !modelName) throw new Error("Pass a model name with --model.");
  if (values.copy) {
    if (values.list) throw new Error("Run --list and --copy as separate commands.");
    if (!modelName) throw new Error("Pass --model to choose which ratings to copy. Run --list to see the model names.");
    const { path, results } = file && saved ? { path: file, results: saved } : await latestResults(modelName, configuredSheet);
    const { firstId, lastId } = promptRange(values.from, values.to, results);
    const current = readJudgeSelection(await readPublicSheetRows(results.sheetUrl), { firstId, lastId });
    const { model, blocks } = ratingBlocks(results, modelName, firstId, lastId, current);
    const { first, last, tsv, ratedCells } = blocks[0]!;
    const output = await copyToClipboard(tsv, `${path.replace(/\.json$/i, "")}-${model.ratingColumn}${first}.tsv`);
    const { id, gid } = parseSheetLink(results.sheetUrl);
    const cell = `${model.ratingColumn}${first}`;
    const target = new URLSearchParams();
    if (gid !== null) target.set("gid", String(gid));
    target.set("range", cell);
    const pasteUrl = `https://docs.google.com/spreadsheets/d/${id}/edit#${target}`;
    console.log(output.copied ? `Copied ${model.label} ratings.` : `Saved ${model.label} ratings to ${output.path}.`);
    console.log(`Paste into ${cell}. The paste covers ${cell}:${model.ratingColumn}${last} with ${ratedCells} rated cells.`);
    console.log(pasteUrl);
    if (blocks.length > 1) console.log(`${blocks.length - 1} more blocks remain. Run the copy command again after pasting this block.`);
    return;
  }

  const wholeSheet = !file && values.from === undefined && values.to === undefined;
  const list = values.list || (wholeSheet && !modelName);
  if (list && file) throw new Error("--list reads the current Sheet. Use --from and --to to list a specific range.");
  if (!list && !file && !modelName) throw new Error("Pass --model to select the model to grade. Run --list to see the model names.");
  const range = wholeSheet ? undefined : promptRange(values.from, values.to, saved);
  const sheetUrl = saved?.sheetUrl ?? configuredSheet;
  const sheet = readJudgeSelection(await readPublicSheetRows(sheetUrl), range);
  const savedLabels = saved?.models.map(({ label }) => label);
  if (savedLabels && modelName && (savedLabels.length !== 1 || savedLabels[0]?.toLowerCase() !== modelName.toLowerCase())) {
    throw new Error(`The results file is for ${savedLabels.join(", ")}. Resume with its original model selection.`);
  }
  const labels = savedLabels ?? (modelName ? [modelName] : undefined);
  const selection = labels ? selectJudgeModels(sheet, labels) : sheet;
  const { firstId, lastId, layout, models, prompts } = selection;
  const plan = judgePlan(selection);
  console.log(`Scanned prompt IDs ${firstId}–${lastId} on ${sheetUrl}`);
  for (const { label, responseRange, answerCount, pendingCount, ratingColumn, pasteRange } of plan) {
    const destination = pasteRange ? `unrated cells span ${pasteRange}` : `Rating column ${ratingColumn}`;
    console.log(`${label} | read ${responseRange} | ${pendingCount} of ${answerCount} answers need ratings | ${destination}`);
  }
  if (list) {
    console.log("Pass --model without --list to grade its responses. Add --from and --to to limit the prompt IDs.");
    return;
  }
  const unrated = prompts.map((prompt) => ({ ...prompt, answers: pendingAnswers(prompt, layout) }))
    .filter(({ answers }) => answers.some((runs) => runs.some((answer) => answer !== null)));
  if (!unrated.length) {
    console.log("No unrated responses in this range.");
    return;
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("Add OPENAI_API_KEY to the root .env before running the judge.");
  const fingerprint = Bun.CryptoHasher.hash("sha256",
    JSON.stringify([
      sheetUrl, layout, models, prompts.map(({ id, row, text, answers }) => ({ id, row, text, answers })),
      JUDGE_MODEL, JUDGE_SYSTEM_PROMPT,
    ]), "hex");
  if (saved && (saved.fingerprint !== fingerprint || saved.firstId !== firstId || saved.lastId !== lastId)) {
    throw new Error("The source rows or rubric changed since this file was saved. Start a new run with --model.");
  }
  const answerPromptIds = unrated.map(({ id }) => id);
  const answerPromptIdSet = new Set(answerPromptIds);
  const results: JudgeResults = {
    version: 1, sheetUrl, layout, models, judgeModel: JUDGE_MODEL, firstId, lastId, fingerprint, answerPromptIds,
    prompts: saved?.prompts.filter(({ id }) => answerPromptIdSet.has(id)) ?? [],
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${new Date().toISOString().replaceAll(":", "-")}-${crypto.randomUUID()}.json`);
  await saveResults(path, results);
  const answerCount = plan.reduce((total, model) => total + model.pendingCount, 0);
  console.log(`Preparing ${answerCount} missing ratings across ${unrated.length} prompts with ${JUDGE_MODEL}. Saving to ${path}`);

  const previous = new Map(results.prompts.map((prompt) => [prompt.id, prompt]));
  const pending = unrated.filter(({ id, answers }) => answers.some((runs, model) =>
    runs.some((answer, run) => answer !== null && !previous.get(id)?.models[model]?.runs[run]),
  ));
  let completed = unrated.length - pending.length;
  for (let offset = 0; offset < pending.length;) {
    const batch = pending.slice(offset, offset + (offset === 0 && !completed ? 1 : batchSize));
    const settled = await Promise.allSettled(batch.map((prompt) => judgePrompt(apiKey, prompt, models, previous.get(prompt.id))));
    const errors: string[] = [];
    settled.forEach((result, index) => {
      if (result.status === "fulfilled") {
        previous.set(result.value.id, result.value);
        completed++;
      }
      else errors.push(`Prompt ${batch[index]!.id}: ${errorMessage(result.reason)}`);
    });
    results.prompts = [...previous.values()].sort((a, b) => a.id - b.id);
    await saveResults(path, results);
    console.log(`Saved ratings for ${completed}/${unrated.length} prompts.`);
    if (errors.length) throw new Error(`${errors.join("\n")}\nResume with --file "${path}".`);
    offset += batch.length;
  }
  console.log(`Use npm run tokens:judge -- --copy --model ${JSON.stringify(models[0]!.label)} to copy ratings.`);
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
