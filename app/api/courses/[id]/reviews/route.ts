import { NextResponse } from "next/server";
import { HttpError, requireUnlocked } from "@/lib/access";
import { handle, readJson } from "@/lib/http";
import { db, must } from "@/lib/supabase";
import type { CourseReview } from "@/lib/types";
import { REVIEW_COLUMNS, startWorkerJobSafely } from "@/lib/reviews";

type Ctx = { params: Promise<{ id: string }> };

export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const reviews = must(
    await db().from("course_reviews").select(REVIEW_COLUMNS).eq("course_id", id).order("created_at", { ascending: false }),
  ) as CourseReview[];
  return NextResponse.json({ reviews });
});

/** { lectureIds, title } — 강의노트가 있는 회차만 받아 요약을 만들기 시작한다. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  await requireUnlocked();
  const { id } = await ctx.params;
  const { lectureIds, title } = await readJson<{ lectureIds?: unknown; title?: unknown }>(req);
  if (!Array.isArray(lectureIds) || lectureIds.length === 0 || lectureIds.some((x) => typeof x !== "string")) {
    throw new HttpError(400, "요약할 회차를 하나 이상 골라주세요.");
  }
  if (lectureIds.length > 40) throw new HttpError(400, "한 번에 40개 회차까지 고를 수 있어요.");
  const name = typeof title === "string" ? title.trim().slice(0, 80) : "";
  if (!name) throw new HttpError(400, "요약 제목을 입력해주세요.");

  const lectures = must(
    await db().from("lectures").select("id, summary_status").eq("course_id", id).in("id", lectureIds as string[]),
  ) as { id: string; summary_status: string }[];
  const ready = lectures.filter((l) => l.summary_status === "done").map((l) => l.id);
  if (ready.length === 0) throw new HttpError(400, "강의노트가 완성된 회차가 없어요. 먼저 강의노트를 만들어주세요.");

  const review = must(
    await db().from("course_reviews").insert({ course_id: id, title: name, lecture_ids: ready }).select(REVIEW_COLUMNS).single(),
  ) as CourseReview;
  await startWorkerJobSafely(review.id, false);
  return NextResponse.json({ review: await refreshed(review.id) }, { status: 201 });
});

async function refreshed(id: string) {
  return must(await db().from("course_reviews").select(REVIEW_COLUMNS).eq("id", id).single()) as CourseReview;
}
