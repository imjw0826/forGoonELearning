/** Drops the query and hash (e.g. `?q=` search text) and masks course and lecture ids in a tracked URL. */
export function redactTrackedUrl(url: string): string {
  const { origin, pathname } = new URL(url);
  const path = pathname
    .replace(/^\/courses\/[^/]+/, "/courses/[courseId]")
    .replace(/\/lectures\/(?!new(?:\/|$))[^/]+/, "/lectures/[lectureId]");
  return origin + path;
}
