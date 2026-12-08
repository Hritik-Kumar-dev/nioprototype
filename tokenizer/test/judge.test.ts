import { expect, spyOn, test } from "bun:test";
import { ratingBlocks, type JudgeResults } from "../src/judge-results";
import { judgePlan, pendingAnswers, readJudgeSelection, selectJudgeModels } from "../src/judge-sheet";
import { judgePrompt } from "../src/openai-judge";

const fields = [
  ...Array.from({ length: 8 }, (_, index) => `Response ${index + 1}`),
  "TTFL", "Difficulty", "Rating", "Input Token", "Output Token", "Extra",
];
const prefix = ["", "", "", ""];

function runFile(selection: ReturnType<typeof readJudgeSelection>, prompts: JudgeResults["prompts"]): JudgeResults {
  return {
    version: 1,
    sheetUrl: "https://docs.google.com/spreadsheets/d/example/edit?gid=1",
    layout: selection.layout,
    models: selection.models,
    judgeModel: "gpt-6-luna",
    firstId: prompts[0]!.id,
    lastId: prompts.at(-1)!.id,
    fingerprint: "",
    prompts,
  };
}

test("wide tab keeps Rating cells aligned and compares blind answers with ties", async () => {
  const groups = [...prefix, "LFM 2.5 HRITIK", ...Array<string>(13).fill(""), "llama 3.1 DIVYANSHU"];
  const row = (id: number, lfm: string[]) => [
    String(id), "What is 5 + 10?", "math", "",
    ...Array.from({ length: 8 }, (_, run) => lfm[run] ?? ""),
    "[100,99]", "", "", "", "", "", "15",
  ];
  const selection = readJudgeSelection([
    ["ID", "Prompt", "Type"], groups, [...prefix, ...fields, ...fields],
    row(1, ["<think>private scratchpad</think>\\n15", "", "16"]), row(2, []), row(3, ["15"]),
  ]);
  expect(selection.models.map(({ ratingColumn }) => ratingColumn)).toEqual(["O", "AC"]);
  expect(judgePlan(selection)).toEqual([
    { label: "LFM 2.5", responseRange: "E4:L6", answerCount: 3, pendingCount: 3, ratingColumn: "O", pasteRange: "O4:O6" },
    { label: "Llama 3.1", responseRange: "S4:Z6", answerCount: 3, pendingCount: 3, ratingColumn: "AC", pasteRange: "AC4:AC6" },
  ]);
  const llama = selectJudgeModels(selection, ["llama 3.1"]);
  expect(judgePlan(llama)).toEqual([judgePlan(selection)[1]!]);
  expect(llama.prompts[0]?.answers).toEqual([["15", null, null, null, null, null, null, null]]);

  const respond: (...args: Parameters<typeof fetch>) => Promise<Response> = async (url, init) => {
    expect(url).toBe("https://api.openai.com/v1/responses");
    const request = JSON.parse(String(init?.body));
    expect(request.model).toBe("gpt-6-luna");
    expect(request.text.format.strict).toBe(true);
    const input = JSON.parse(request.input) as { prompt: string; answers: Record<string, string> };
    expect(Object.keys(input)).toEqual(["prompt", "answers"]);
    expect(Object.values(input.answers).every((answer) => answer === "15" || answer === "16")).toBe(true);
    const ratings = Object.fromEntries(Object.entries(input.answers).map(([key, answer]) =>
      [key, { score: answer === "15" ? 5 : 1, reason: "Arithmetic checked." }],
    ));
    return Response.json({
      status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(ratings) }] }],
    });
  };
  const mock = spyOn(globalThis, "fetch").mockImplementation(Object.assign(respond, { preconnect: fetch.preconnect }));
  try {
    const prompts = await Promise.all(selection.prompts.map((prompt) => judgePrompt("test-key", prompt, selection.models)));
    expect(prompts[0]?.best).toEqual({ score: 5, models: ["LFM 2.5", "Llama 3.1"] });
    expect(ratingBlocks(runFile(selection, prompts), "LFM 2.5", 1, 3, selection).blocks[0]).toMatchObject({
      first: 4, last: 6, ratedCells: 2,
      tsv: "[5,null,1,null,null,null,null,null]\n\n[5,null,null,null,null,null,null,null]",
    });
    const sparse = {
      ...runFile(selection, [prompts[0]!, prompts[2]!]),
      lastId: 5,
      answerPromptIds: [1, 3],
    };
    expect(ratingBlocks(sparse, "LFM 2.5", 1, 5, selection).blocks[0]).toMatchObject({
      first: 4, last: 6, ratedCells: 2,
      tsv: "[5,null,1,null,null,null,null,null]\n\n[5,null,null,null,null,null,null,null]",
    });
    expect(() => ratingBlocks({ ...sparse, prompts: [prompts[0]!] }, "LFM 2.5", 1, 5, selection))
      .toThrow("Prompt 3 is pending.");
    selection.prompts[0]!.ratingCells[0]![0] = "[4,null,null,null,null,null,null,null]";
    expect(pendingAnswers(selection.prompts[0]!, selection.layout)[0])
      .toEqual([null, null, "16", null, null, null, null, null]);
    expect(ratingBlocks(sparse, "LFM 2.5", 1, 5, selection).blocks[0]?.tsv)
      .toBe("[4,null,1,null,null,null,null,null]\n\n[5,null,null,null,null,null,null,null]");
  } finally {
    mock.mockRestore();
  }
});

test("one-run-per-row tab pastes numeric scores at their original run rows", () => {
  const selection = readJudgeSelection([
    [...prefix, "LFM 2.5 (Hritik)"],
    ["ID", "Prompt", "Type", "Response #"],
    [...prefix, "Response", "TTFT (ms)", "Rating"],
    ...Array.from({ length: 8 }, (_, index) => ["1", "Prompt text", "general", String(index + 1), "Answer", "", index === 2 ? "4" : ""]),
  ], { firstId: 1, lastId: 1 });
  expect(judgePlan(selection)[0]).toMatchObject({
    responseRange: "E4:E11", ratingColumn: "G", pasteRange: "G4:G11", answerCount: 8, pendingCount: 7,
  });
  expect(pendingAnswers(selection.prompts[0]!, selection.layout)[0]?.[2]).toBeNull();
  const file = runFile(selection, [{
    id: 1, row: 4, best: null, models: [{
      label: "LFM 2.5",
      runs: [null, { score: 3, reason: "Partial answer." }, null, { score: 5, reason: "Complete answer." },
        null, null, null, null],
    }],
  }]);
  expect(ratingBlocks(file, "LFM 2.5", 1, 1, selection)).toMatchObject({
    model: { ratingColumn: "G" },
    blocks: [{ first: 5, last: 5, tsv: "3" }, { first: 7, last: 7, tsv: "5" }],
  });
  selection.prompts[0]!.ratingCells[0]![1] = "3";
  expect(ratingBlocks(file, "LFM 2.5", 1, 1, selection).blocks).toEqual([
    { first: 7, last: 7, tsv: "5", ratedCells: 1 },
  ]);
});
