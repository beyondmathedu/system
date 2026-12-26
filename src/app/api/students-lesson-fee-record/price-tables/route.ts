import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import { getViewerContext } from "@/lib/authz";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { SCHEDULE_CACHE_EXPIRE_PROFILE, SCHEDULE_CACHE_TAG_FEE_RECORD } from "@/lib/scheduleCacheTags";
import { replaceStudentFeePriceTables } from "@/lib/studentFeeTierSettings";
import { coerceFeePriceTables, type FeePriceTable } from "@/lib/studentFeePriceTables";

export const dynamic = "force-dynamic";

/** Persist the per-academic-year tuition price tables. */
export async function POST(request: Request) {
  const viewer = await getViewerContext();
  if (!viewer.userId) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (viewer.role !== "admin") {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const raw = body as { tables?: unknown };
  if (!Array.isArray(raw.tables)) {
    return NextResponse.json({ ok: false, error: "Invalid tables" }, { status: 400 });
  }

  const tables: FeePriceTable[] = coerceFeePriceTables(
    raw.tables as Array<Record<string, unknown>>,
  );
  if (!tables.length) {
    return NextResponse.json({ ok: false, error: "No valid price tables" }, { status: 400 });
  }

  const admin = getSupabaseAdmin();
  const result = await replaceStudentFeePriceTables(admin, tables);
  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error ?? "Save failed",
        tableMissing: Boolean(result.tableMissing),
      },
      { status: result.tableMissing ? 503 : 500 },
    );
  }

  revalidateTag(SCHEDULE_CACHE_TAG_FEE_RECORD, SCHEDULE_CACHE_EXPIRE_PROFILE);

  return NextResponse.json({ ok: true, count: tables.length });
}
