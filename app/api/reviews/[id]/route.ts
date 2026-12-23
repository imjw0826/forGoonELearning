import { NextResponse } from "next/server";
import { HttpError, requireUnlocked } from "@/lib/access";
import { handle, readJson } from "@/lib/http";
import { REVIEW_COLUMNS as COLUMNS, startWorkerJobSafely } from "@/lib/reviews";
import { db, must } from "@/lib/supabase";
import type { CourseReview } from "@/lib/types";

type Ctx = { params: Promise<{ id: string }> };

async function load(id: string) {
  const { data, error } = await db().from("course_reviews").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new HttpError(404, "요약을 찾을 수 없습니다.");
  return data as CourseReview;
}

export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  return NextResponse.json({ review: await load(id) });
});

/** { restart: true } 처음부터 다시, 아니면 멈춘 곳부터 이어서 */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  await requireUnlocked();
  const { id } = await ctx.params;
  const { restart } = await readJson<{ restart?: boolean }>(req);
  await load(id);
  await startWorkerJobSafely(id, !!restart);
  return NextResponse.json({ review: await load(id) });
});

export const DELETE = handle(async (_req: Request, ctx: Ctx) => {
  await requireUnlocked();
  const { id } = await ctx.params;
  must(await db().from("course_reviews").delete().eq("id", id));
  return NextResponse.json({ ok: true });
});
