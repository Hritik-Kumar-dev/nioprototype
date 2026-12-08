import { expect, test } from "bun:test";
import type { sheets_v4 } from "@googleapis/sheets";
import { clipboardCommand } from "../src/benchmark-results";
import { openPromptSheet } from "../src/benchmark-sheet";

const link = "https://docs.google.com/spreadsheets/d/1ARIK1-lqjBNYM70BF_gqBje3pI1IPngyfEGV2EEi2uo/edit#gid=1167228610";
const config = { header: "Prompt", headerRow: 1 };

function fixture(changeHeaders?: (headers: string[]) => void) {
  const models = Array<string>(88).fill("");
  const headers = Array<string>(88).fill("");
  const blocks = [[18, "LFM 2.5"], [32, "llama 3.1"], [46, "Mistral"], [60, "Granite 4.2"], [74, "LFM 3omni"]] as const;
  const fields = ["Response 1", "Response 2", "Response 3", "Response 4", "Response 5", "Response 6", "Response 7", "Response 8",
    "TTFL", "Difficulty", "Rating", "Input Token", "Output Token", "Extra"];
  for (const [column, model] of blocks) {
    models[column] = model;
    headers.splice(column, fields.length, ...fields);
  }
  changeHeaders?.(headers);
  const rows = Array.from({ length: 501 }, (_, index) => [index + 1, `Prompt ${index + 1}`]);
  return {
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: {
        title: "Benchmark", sheetId: 1167228610, sheetType: "GRID", gridProperties: { rowCount: 504 },
      } }] } }),
      values: {
        get: async ({ range }: { range: string }) => {
          if (range === "'Benchmark'!1:3") return { data: { values: [["ID", "Prompt"], models, headers] } };
          if (range === "'Benchmark'!A4:A") return { data: { values: rows.map(([id]) => [id]) } };
          const match = range.match(/^'Benchmark'!B(\d+):B(\d+)$/);
          if (!match) throw new Error(`Unexpected range ${range}`);
          return { data: { values: rows.slice(Number(match[1]) - 4, Number(match[2]) - 3).map(([, text]) => [text]) } };
        },
      },
    },
  } as unknown as sheets_v4.Sheets;
}

test("bare prompt IDs exclude the three header rows without reducing the prompt count", async () => {
  const source = await openPromptSheet(fixture(), link, config);
  const range = await source.readPrompts("1", "500");
  expect([range.first, range.last, range.prompts.length]).toEqual([4, 503, 500]);
  expect(range.prompts[0]).toEqual({ row: 4, text: "Prompt 1" });
  expect(range.prompts.at(-1)).toEqual({ row: 503, text: "Prompt 500" });
  expect(source.layout?.columns["LFM 2.5"]).toBe("S");
});

test("explicit Sheet cells still use physical row numbers", async () => {
  const source = await openPromptSheet(fixture(), link, config);
  const range = await source.readPrompts("B4", "B500");
  expect([range.first, range.last, range.prompts.length]).toEqual([4, 500, 497]);
  await expect(source.readPrompts("1", "B500")).rejects.toThrow("two prompt IDs or two Sheet cell addresses");
});

test("result column drift stops the benchmark before a misaligned paste", async () => {
  await expect(openPromptSheet(fixture((headers) => { headers[26] = "Moved"; }), link, config))
    .rejects.toThrow("LFM 2.5 result headers at S3");
});

test("clipboard tools are selected on macOS, Linux, and Windows", () => {
  expect(clipboardCommand("darwin")?.file).toBe("pbcopy");
  expect(clipboardCommand("linux")).toEqual({ file: "xclip", args: ["-selection", "clipboard"] });
  const windows = clipboardCommand("win32");
  expect(windows?.file).toBe("powershell.exe");
  expect(windows?.args.at(-1)).toContain("[Console]::InputEncoding = [System.Text.UTF8Encoding]");
  expect(windows?.args.at(-1)).toContain("Set-Clipboard -Value ([Console]::In.ReadToEnd())");
});
