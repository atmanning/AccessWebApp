/**
 * Google Sheets addresses: the ones people copy from the address bar or the Share dialog
 * (https://docs.google.com/spreadsheets/d/<id>/edit#gid=<gid>) and "Publish to the web" links
 * (https://docs.google.com/spreadsheets/d/e/<key>/pubhtml?gid=<gid>).
 */
export interface SheetRef {
  /** The spreadsheet's id, or a published key (when `published`). */
  id: string;
  /** The tab (worksheet); unset = the first. */
  gid?: string;
  published: boolean;
}

const ID = /^[A-Za-z0-9_-]{10,200}$/;

/** Reads a Google Sheets address; null when it isn't one. */
export function parseSheetUrl(text: string): SheetRef | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "docs.google.com") return null;
  const m = u.pathname.match(/^\/spreadsheets(?:\/u\/\d+)?\/d\/(e\/)?([^/]+)/);
  if (!m || !ID.test(m[2])) return null;
  const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
  const gid = u.searchParams.get("gid") ?? hash.get("gid") ?? undefined;
  return { id: m[2], gid: gid && /^\d{1,12}$/.test(gid) ? gid : undefined, published: !!m[1] };
}

/** Where a sheet's data can be read as CSV (only works when it's shared with anyone with the link, or published). */
export function sheetCsvUrl(ref: SheetRef): string {
  const gid = ref.gid ? `&gid=${ref.gid}` : "";
  return ref.published
    ? `https://docs.google.com/spreadsheets/d/e/${ref.id}/pub?output=csv${gid}`
    : `https://docs.google.com/spreadsheets/d/${ref.id}/export?format=csv${gid}`;
}

/** A tidy address to keep with a link (the sheet and tab, nothing else from what was pasted). */
export function sheetUrlOf(ref: SheetRef): string {
  const gid = ref.gid ? `#gid=${ref.gid}` : "";
  return ref.published ? `https://docs.google.com/spreadsheets/d/e/${ref.id}/pubhtml${ref.gid ? `?gid=${ref.gid}` : ""}` : `https://docs.google.com/spreadsheets/d/${ref.id}/edit${gid}`;
}

export interface SheetCsv {
  csv: string;
  /** The file name Google gives the download, e.g. "Class list - Sheet1"; for a default table name. */
  title: string | null;
}
