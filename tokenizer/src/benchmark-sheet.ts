import type { sheets_v4 } from "@googleapis/sheets";
import { Dataset } from "./dataset";

type PromptSheetConfig = { tab?: string; header: string; headerRow: number };

function columnLetter(index: number): string {
  let column = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    column = String.fromCharCode(65 + (n - 1) % 26) + column;
  }
  return column;
}

function quotedTab(title: string): string {
  return `'${title.replaceAll("'", "''")}'`;
}

function parseSheetLink(link: string) {
  const url = URL.parse(link);
  const id = url?.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)(?:\/|$)/)?.[1];
  if (url?.origin !== "https://docs.google.com" || !id) throw new Error("Enter a Google Sheets link.");

  const gid = new URLSearchParams(url.hash.slice(1)).get("gid") ?? url.searchParams.get("gid");
  if (gid !== null && !/^\d+$/.test(gid)) throw new Error(`Invalid Google Sheets tab ID ${gid}.`);
  return { id, gid: gid === null ? null : Number(gid) };
}

export function resultLayoutFor(link: string) {
  const { id, gid } = parseSheetLink(link);
  if (id !== "1ARIK1-lqjBNYM70BF_gqBje3pI1IPngyfEGV2EEi2uo" || gid !== 1167228610) return undefined;
  return {
    firstDataRow: 4,
    columns: { "LFM 2.5": "S", "Llama 3.1": "AG", "Mistral 7B": "AU", "Granite 4.2": "BI", "LFM3 Omni": "BW" },
  };
}

function parseRow(cell: string, column: string, maxRow?: number) {
  const match = cell.trim().toUpperCase().match(/^\$?([A-Z]+)?\$?([1-9]\d*)$/);
  const row = Number(match?.[2]);
  if (!match || (match[1] && match[1] !== column) || !Number.isSafeInteger(row) || (maxRow !== undefined && row > maxRow)) {
    const bounds = maxRow === undefined ? "a positive row number" : `a row number from 1 to ${maxRow}`;
    throw new Error(`Enter ${bounds} or a cell in column ${column}.`);
  }
  return row;
}

function promptSource(
  title: string,
  headers: unknown[],
  config: PromptSheetConfig,
  readColumn: (index: number, start: number, last: number) => unknown[] | Promise<unknown[]>,
  maxRow?: number,
) {
  const columns = headers.flatMap((value, index) =>
    String(value).trim().toLowerCase() === config.header.toLowerCase() ? [index] : [],
  );
  const [index] = columns;
  if (columns.length !== 1 || index === undefined) {
    throw new Error(`Expected one "${config.header}" header in row ${config.headerRow} of ${title}. Found ${columns.length}.`);
  }
  const column = columnLetter(index);

  return {
    title,
    column,
    async readPrompts(firstCell: string, lastCell: string) {
      const first = parseRow(firstCell, column, maxRow);
      const last = parseRow(lastCell, column, maxRow);
      if (last < first) throw new Error("The last prompt cell must be at or below the first.");
      const selection = { first, last, headerRow: config.headerRow };
      const start = Math.max(first, config.headerRow + 1);
      if (last < start) return { ...selection, prompts: [] };

      const values = await readColumn(index, start, last);
      const prompts = values.flatMap((value, offset) => {
        const text = String(value ?? "");
        return text.trim() ? [{ row: start + offset, text }] : [];
      });
      return { ...selection, prompts };
    },
  };
}

export async function openPublicPromptSheet(link: string, config: PromptSheetConfig) {
  if (config.tab) throw new Error("For a link-accessible Sheet, clear SOURCE_TAB and copy the URL of the tab you want to benchmark.");
  const { id, gid } = parseSheetLink(link);
  const url = new URL(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv`);
  if (gid !== null) url.searchParams.set("gid", String(gid));

  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
    throw new Error("Could not download the Sheet as CSV. Use a link that works without signing in, or set GOOGLE_CREDENTIALS_FILE for a private Sheet.");
  }
  const rows = Dataset.parseCsv((await response.text()).replace(/^\uFEFF/, ""));
  return promptSource("the linked Sheet tab", rows[config.headerRow - 1] ?? [], config,
    (index, start, last) => rows.slice(start - 1, last).map((row) => row[index]));
}

export async function openPromptSheet(api: sheets_v4.Sheets, link: string, config: PromptSheetConfig) {
  const { id, gid } = parseSheetLink(link);
  const document = await api.spreadsheets.get({
    spreadsheetId: id,
    fields: "sheets(properties(sheetId,title,sheetType,hidden,gridProperties(rowCount)))",
  });
  const tabs = (document.data.sheets ?? []).flatMap(({ properties }) =>
    properties?.sheetType === "GRID" ? [properties] : [],
  );
  const tab = config.tab ? tabs.find(({ title }) => title === config.tab)
    : gid === null ? tabs.find(({ hidden }) => !hidden)
    : tabs.find(({ sheetId }) => sheetId === gid);
  const title = tab?.title;
  const maxRow = tab?.gridProperties?.rowCount;
  if (!title || !maxRow) throw new Error("Could not find the source tab in the spreadsheet.");
  if (config.headerRow > maxRow) throw new Error(`Header row exceeds the ${maxRow} rows in ${title}.`);

  const range = `${quotedTab(title)}!${config.headerRow}:${config.headerRow}`;
  const header = await api.spreadsheets.values.get({ spreadsheetId: id, range });
  return promptSource(title, header.data.values?.[0] ?? [], config, async (index, start, last) => {
    const column = columnLetter(index);
    const range = `${quotedTab(title)}!${column}${start}:${column}${last}`;
    const data = await api.spreadsheets.values.get({ spreadsheetId: id, range });
    return (data.data.values ?? []).map(([value]) => value);
  }, maxRow);
}
