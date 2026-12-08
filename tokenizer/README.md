# Token counter CLI

Interactive Bun CLI that counts the real tokens a query costs as input, and the tokens a response costs as output, for each model NIO talks about.

```bash
npm run tokens:install   # from the repo root; installs this folder's dependencies
npm run tokens           # pick a model (or all), paste the query, then the response
npm run tokens:test
npm run tokens:typecheck
```

Or run it directly from this folder:

```bash
bun install
bun run start
```

Pick a model by number, or pick `7` to count every model at once. Then paste the query, finish with a line containing only `.`, paste the response, and finish the same way. The final table shows input, output and total tokens per model, plus how the count was obtained.

## How the counts are computed

Each model maps to a tokenizer source in `src/model.ts`, and `src/token-counter.ts` loads that source:

| Model          | Vendor     | Weights      | Tokenizer                                | Accuracy                                                    |
| -------------- | ---------- | ------------ | ---------------------------------------- | ----------------------------------------------------------- |
| Claude Opus 5.5 | Anthropic | Closed       | Anthropic Opus 5 codec, vendored offline | Matches `/v1/messages/count_tokens` content count            |
| GPT-6.1 Sol    | OpenAI     | Closed       | `o200k_base` tiktoken BPE                | Assumed; OpenAI has not published a GPT-6 tokenizer          |
| GPT-6 Luna     | OpenAI     | Closed       | `o200k_base` tiktoken BPE                | Assumed; OpenAI has not published a GPT-6 tokenizer          |
| Kimi K3.1 Pro  | Moonshot AI | Open weights | Official `tokenizer.json` from the Hub    | Exact                                                        |
| DeepSeek V4.1  | DeepSeek   | Open weights | Official `tokenizer.json` from the Hub    | Exact                                                        |
| GLM-5.3        | Z.ai       | Open weights | Official `tokenizer.json` from the Hub    | Exact                                                        |

- **Claude Opus 5.5** uses a vendored port of Anthropic's tokenizer in `vendor/ai-tokenizer/`, so it needs no network access.
- **GPT-6.1 Sol / GPT-6 Luna** use OpenAI's public `o200k_base` BPE encoding through `ai-tokenizer`. It is the closest published encoding, not a confirmed GPT-6 tokenizer, so treat those numbers as estimates.
- **Kimi K3.1 Pro, DeepSeek V4.1, GLM-5.3** download the model's own `tokenizer.json` and `tokenizer_config.json` from Hugging Face on first use and cache them in `.cache/tokenizers/`. Later runs are offline. Encoding runs with `add_special_tokens: false`, so counts are raw text only.

## What the numbers do not include

These are raw text token counts. A real API call also bills a small chat-template overhead per message (role markers, separators), and reasoning models bill hidden thinking tokens as output on top of the visible response. For exact provider-side numbers, use the provider's own counting endpoint (for example Anthropic's `/v1/messages/count_tokens`).

## Ollama benchmark

Install the CLI dependencies with `npm run tokens:install` from the repo root. Add the fields below to `tokenizer/.env.local` and fill in the Sheet link and the exact IDs of the models installed on your Ollama server. A blank model field skips that model.

```dotenv
BENCHMARK_SHEET_URL=
GOOGLE_APPLICATION_CREDENTIALS=
OLLAMA_URL=
MODEL_LFM_2_5=
MODEL_LLAMA_3_1=
MODEL_MISTRAL_7B=
MODEL_GRANITE_4_2=
MODEL_LFM3_OMNI=
```

For Sheet mode, enable the Google Sheets API and give the Google identity running the CLI Viewer access to the Sheet. With a service account, set `GOOGLE_APPLICATION_CREDENTIALS` to the absolute path of its credentials file. The CLI also accepts existing Application Default Credentials authorized for Sheets. [Google Sheets API scopes](https://developers.google.com/workspace/sheets/api/scopes)

```bash
npm run tokens:benchmark
npm run tokens:benchmark -- --copy
npm run tokens:benchmark -- --prompt "Why is the sky blue?"
```

In Sheet mode, the CLI reads the tab linked by `gid`, or the first visible tab for a link without `gid`. It looks for a `Prompt` header in row 1. Enter inclusive row numbers such as `1` and `500`, or cell addresses such as `B2` and `B500` in the prompt column. The CLI saves each finished prompt to a local file under `tokenizer/.cache/ollama-benchmark/`. The single-prompt command saves a file too and prints the runs as JSON. It works without Google credentials.

On macOS, `--copy` loads the latest results file into the clipboard as a tab-separated grid. Select the first result column on the row you started benchmarking, such as `C2` for a benchmark beginning at `B2` with results starting in column C. Press ⌘V with the cell selected. The grid preserves blank prompt rows and includes column headings if you selected the prompt header row. For an earlier run, add `--file /absolute/path/to/run.ndjson`. You can copy an interrupted run through its last finished prompt and any blank rows before the next pending prompt.

The paste grid puts configured models left to right in the order listed above. Each model uses 48 columns, with response, TTFT, latency, input tokens, output tokens and status repeated for each of its eight runs. In the pasted copy, line breaks and tabs inside responses appear as `\n` and `\t` to keep the grid aligned. Text exceeding the Sheets cell limit is shortened and flagged in its status cell. The local file keeps the original text.

The CLI sends eight independent text chat requests per prompt and model, with `think: false` on every request. It runs the repeats for each model sequentially and runs up to two models at a time by default. TTFT is client wall time to the first streamed response text. Latency is client wall time to Ollama's completion event. Both are in milliseconds and can include Ollama queueing and model loading. Each failed run stays in its original slot with its error and any partial response.

Token counts come from the loaded model's tokenizer via `prompt_eval_count` and `eval_count` in Ollama's final event. Input counts include the model's chat formatting. The script uses the tokenizer attached to the exact installed tag or custom model ID. The published model files show the upstream tokenizer assets for these reference variants. [Ollama chat API](https://docs.ollama.com/api/chat)

| Reference variant | Publisher text tokenizer |
| --- | --- |
| LFM2.5 8B-A1B | [Liquid AI tokenizer.json](https://huggingface.co/LiquidAI/LFM2.5-8B-A1B/blob/main/tokenizer.json) |
| Llama 3.1 8B Instruct | [Meta tokenizer.json](https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct/blob/main/tokenizer.json) |
| Mistral 7B Instruct v0.3 | [Mistral tokenizer.model.v3](https://huggingface.co/mistralai/Mistral-7B-Instruct-v0.3/blob/main/tokenizer.model.v3) |
| Granite 4.2 8B | [IBM tokenizer.json](https://huggingface.co/ibm-granite/granite-4.2-8b/blob/main/tokenizer.json) |
| LFM3 Omni 2B | [Liquid AI tokenizer.json](https://huggingface.co/LiquidAI/LFM3-Omni-2B/blob/main/tokenizer.json) |

| Optional field | Default or effect |
| --- | --- |
| `OLLAMA_URL` | `http://127.0.0.1:11434` |
| `OLLAMA_OPTIONS` | JSON object of Ollama generation options. Blank uses the installed model's settings. |
| `OLLAMA_TIMEOUT_MS` | `600000` per request |
| `BENCHMARK_PARALLEL_MODELS` | `2` |
| `BENCHMARK_SOURCE_TAB` | Overrides the tab selected by the link |
| `BENCHMARK_PROMPT_HEADER` | `Prompt` |
| `BENCHMARK_HEADER_ROW` | `1` |

## Difficulty score

`difficulty.ts` takes a prompt and prints its difficulty with every step of the calculation shown.

```bash
bun run difficulty "A store sells pens at \$1.50, \$2.00 and \$2.50. If a customer buys 4, 5 and 3 of each, what is the total?"
echo "Translate 'good morning' to French" | bun run difficulty
npm run difficulty -- "your prompt"     # from the repo root
```

### The formula

```
difficulty = Σ P(type | prompt) · base(type)  +  wₜ · (ln(1 + T) − T̄)  +  wₙ · (ln(1 + N) − N̄)
             └──── what kind of task ────┘     └── how long it is ──┘     └─ numbers to carry ─┘
```

| Symbol             | Meaning                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `P(type │ prompt)` | Probability the prompt is math, code, translation, ... from a Naive Bayes word classifier |
| `base(type)`       | Difficulty of a typical-length prompt of that type                                        |
| `T`                | Prompt length in tokens, averaged across the six models' tokenizers                       |
| `N`                | Count of numbers in the prompt (`12`, `3.5`, `2/9`): each is a value the model must use    |
| `T̄`, `N̄`           | Dataset averages of `ln(1 + T)` and `ln(1 + N)`, so a typical prompt adds 0 for each      |
| `wₜ`, `wₙ`          | Weights fitted by least squares                                                           |

The output uses the dataset's own scale. It is a z-score: 0 is the average prompt, +1 is one standard deviation harder. Log terms are used because going from 5 to 50 tokens changes difficulty far more than going from 500 to 545.

**Step 1: task type.** Multinomial Naive Bayes, trained on the dataset's labelled types:
`P(type | prompt) ∝ P(type) · Π P(word | type)`, with Laplace smoothing `P(word | type) = (count + 1) / (words in type + vocabulary)`. Every number counts as one `<num>` word. The type term is the probability-weighted average of the bases, so an unsure guess sits between types instead of jumping.

**Step 2: length.** Each of the six tokenizers above counts the prompt; `T` is their mean.

**Step 3: numbers.** A regex counts the numeric values in the prompt.

### Fitted weights (2,750 prompts)

`wₜ = 0.578`, `wₙ = 0.585`, `T̄ = 3.190`, `N̄ = 0.718`.

| Type | base | | Type | base |
| --- | --- | --- | --- | --- |
| arts | −1.05 | | language | −0.42 |
| geography | −0.94 | | science | −0.19 |
| general | −0.82 | | writing | +0.17 |
| translation | −0.81 | | math | +0.45 |
| history | −0.68 | | reasoning | +0.85 |
| literature | −0.63 | | code | +1.23 |

Tiers are the dataset's thirds: easy below −0.75, medium up to 0.74, hard from 0.74.

### How well it matches the dataset

The formula is fitted on 80% of the prompts and tested on the 20% it never saw (every prompt whose id is a multiple of 5):

| | R² | Mean error | Type guessed right | Tier right |
| --- | --- | --- | --- | --- |
| Held-out 20% | 0.907 | ±0.19 | 89.1% | 83.8% |

R² 0.907 means the three terms explain about 91% of the variation in the dataset's difficulty column. With the true type label instead of the guessed one it reaches about 0.96, so most of the remaining error comes from type guesses.

### Worked example

`What is the derivative of x^3 * sin(x)?`

1. Type: math 87%, general 13%, so `0.87·0.454 + 0.13·(−0.818) + … = 0.292`
2. Length: token counts 18, 12, 12, 12, 12, 12, so `T = 13.0`, giving `0.578 × (ln 14 − 3.190) = −0.319`
3. Numbers: `N = 1` (the `3`), giving `0.585 × (ln 2 − 0.718) = −0.015`

`difficulty = 0.292 − 0.319 − 0.015 = −0.04`, harder than 44% of the dataset, so the tier is **medium**.

### Retraining

```bash
bun run calibrate
```

This reads `data/difficulty-dataset.csv` (`id,prompt,type,difficulty`, exported from the dataset spreadsheet), fits everything above, prints the weights and accuracy table, and writes `model/difficulty-model.json`. Rerun it whenever the dataset changes.

### Recomputed dataset

```bash
bun run recompute
```

This writes `data/difficulty-recomputed.csv`, which holds every prompt's difficulty as calculated by the formula (column `difficulty`), with the old label kept in `original_difficulty`. Each value is exactly what `bun run difficulty` prints for that prompt, and `test/recomputed.test.ts` checks all 2,750 rows.

### Limits

- It only reads the prompt. It cannot tell that a short prompt hides a hard problem unless its words resemble hard prompts in the dataset.
- Types with few examples (code: 9, reasoning: 21) have less reliable bases than math (1,631).
- Symbolic math such as calculus is rare in the dataset next to arithmetic word problems, so such prompts can score lower than they should.

## Layout

```
index.ts               interactive prompt and result table
benchmark.ts           local Ollama benchmark for Sheet ranges or one prompt
difficulty.ts          prompt difficulty CLI, prints each step of the formula
calibrate.ts           fits the difficulty formula to the dataset
src/difficulty.ts      features, fitting, scoring and model file parsing
src/naive-bayes.ts     task type classifier
src/least-squares.ts   linear least squares solver
src/dataset.ts         CSV parser for the labelled dataset
data/                  labelled prompts used for fitting
model/                 fitted difficulty model
src/model.ts           the model list and each model's tokenizer source
src/token-counter.ts   loading and counting for every tokenizer kind
test/                  Bun tests, with a recorded Claude count fixture
vendor/ai-tokenizer/   offline Claude Opus 5 tokenizer port
```
