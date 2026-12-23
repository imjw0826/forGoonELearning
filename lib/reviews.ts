import "server-only";
import { db } from "./supabase";
import { startReviewJob } from "./worker";

export const REVIEW_COLUMNS = "id, course_id, title, lecture_ids, status, error, content, created_at, updated_at";

/** Starts the worker job; if the worker can't be reached the error is saved on the review so the UI can show it. */
export async function startWorkerJobSafely(reviewId: string, restart: boolean) {
  try {
    return await startReviewJob(reviewId, restart);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db().from("course_reviews").update({ error: message.slice(0, 500) }).eq("id", reviewId);
    throw err;
  }
}
