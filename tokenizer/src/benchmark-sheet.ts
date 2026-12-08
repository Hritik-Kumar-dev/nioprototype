import type { sheets_v4 } from "@googleapis/sheets";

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

function parseRow(cell: string, column: string, maxRow: number) {
  const match = cell.trim().toUpperCase().match(/^\$?([A-Z]+)?\$?([1-9]\d*)$/);
  const row = Number(match?.[2]);
  if (!match || (match[1] && match[1] !== column) || row > maxRow) {
    throw new Error(`Enter a row number from 1 to ${maxRow} or a cell in column ${column}.`);
  }
  return row;
}

export async function openPromptSheet(api: sheets_v4.Sheets, link: string, config: {
  tab?: string;
  header: string;
  headerRow: number;
}) {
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
  const columns = (header.data.values?.[0] ?? []).flatMap((value, index) =>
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

      const range = `${quotedTab(title)}!${column}${start}:${column}${last}`;
      const data = await api.spreadsheets.values.get({ spreadsheetId: id, range });
      const prompts = (data.data.values ?? []).flatMap(([value], index) => {
        const text = String(value ?? "");
        const row = start + index;
        return text.trim() ? [{ row, text }] : [];
      });
      return { ...selection, prompts };
    },
  };
}
