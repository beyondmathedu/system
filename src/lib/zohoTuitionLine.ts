/** Zoho 學費行判斷：課程行（F.1–F.6 / P.1–P.6 / Math Course）＋「學費」字眼行。 */

const STATIONERY_PATTERNS: RegExp[] = [
  /文具/,
  /stationery/i,
  /notebook/i,
  /exercise\s*book/i,
  /text\s*book/i,
  /教材/,
  /課本/,
  /練習簿/,
];

/** 明顯係文具／教材嘅行，永遠唔當學費。 */
export function isStationeryLineItem(text: string): boolean {
  return STATIONERY_PATTERNS.some((re) => re.test(text));
}

/** 有學費字眼（補交學費、學費、tuition…），但冇 F./P. 年級碼。 */
export function hasTuitionWording(text: string): boolean {
  return /學費/.test(text) || /tuition/i.test(text);
}

/** Zoho Item & Description 合併文字（小寫）。 */
function zohoTuitionLineText(li: Record<string, unknown>): string {
  return [li.item_name, li.name, li.description, li.item_description, li.desc]
    .map((x) => String(x ?? "").trim())
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/**
 * 學費行？
 * - 課程行：`Math Course` 或 `F.1`–`F.6` / `P.1`–`P.6`（含 Item & Description）。
 * - 補交學費行：`學費` / `tuition` 字眼（Zoho 補繳／補交收據常用呢個 item 名）。
 * - 文具／教材行排除。
 *
 * 順序重要：課程行嘅 Item & Description 可能寫住教材/課本（例如
 * "F.5 Math Course" + "Jun Textbook"），所以要先睇年級碼／Math Course，
 * 最後先至用文具字眼判斷，否則會把正常學費行當文具剔走。
 */
export function isTuitionLineItem(li: Record<string, unknown>): boolean {
  const text = zohoTuitionLineText(li);
  if (text.includes("math course")) return true;
  if (/\bf\.?\s*[1-6]\b/.test(text) || /\bp\.?\s*[1-6]\b/.test(text)) return true;
  if (isStationeryLineItem(text)) return false;
  return hasTuitionWording(text);
}

/**
 * 「補交學費」類 top-up 行：冇 F./P. 年級碼、淨係學費字眼。
 * 呢啲行嘅 quantity 通常係「一筆補交」，唔係堂數，唔可以當堂數用。
 */
export function isTopUpTuitionLineItem(li: Record<string, unknown>): boolean {
  const text = zohoTuitionLineText(li);
  if (text.includes("math course")) return false;
  if (/\bf\.?\s*[1-6]\b/.test(text) || /\bp\.?\s*[1-6]\b/.test(text)) return false;
  if (isStationeryLineItem(text)) return false;
  return hasTuitionWording(text);
}

/** 收據備註入面所有「N月M堂」組合。 */
export function parseMonthLessonPairs(notes: string): Array<{ month: number; lessons: number }> {
  const out: Array<{ month: number; lessons: number }> = [];
  const re = /([1-9]|1[0-2])\s*月\s*(\d+(?:\.\d+)?)\s*堂/g;
  const blob = String(notes ?? "");
  let m: RegExpExecArray | null;
  while ((m = re.exec(blob)) !== null) {
    out.push({ month: Number(m[1]), lessons: Number(m[2]) });
  }
  return out;
}

/**
 * 補交學費（top-up）行嘅堂數。
 * Zoho 呢類行嘅 quantity 通常係「一筆補交」（=1），唔係堂數，
 * 所以要由收據備註嘅「N月M堂」推返實際堂數。
 *
 * - 有對應月份嘅「N月M堂」→ 用 M。
 * - 備註只有一組「N月M堂」→ 用 M（補交款淨係對住該月）。
 * - 推唔到 → null（唔當堂數，避免顯示錯堂數）。
 */
export function resolveTopUpLessonCount(params: {
  receiptNotes?: string;
  month: number;
  fallbackQty?: number;
}): number | null {
  const pairs = parseMonthLessonPairs(params.receiptNotes ?? "");
  const sameMonth = pairs.find((p) => p.month === params.month);
  if (sameMonth) return sameMonth.lessons;
  if (pairs.length === 1) return pairs[0].lessons;
  const qty = Number(params.fallbackQty ?? 0);
  if (Number.isFinite(qty) && qty > 1) return qty;
  return null;
}
