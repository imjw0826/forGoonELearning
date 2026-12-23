"use client";

import { BookOpenCheck, ChevronDown, MoreHorizontal, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/client/api";
import type { CourseReview, LectureSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAccess } from "./AccessProvider";
import { useConfirm } from "./ConfirmProvider";
import { NoteView } from "./NoteView";

const BUSY = new Set(["condensing", "writing"]);

function rangeTitle(lectures: LectureSummary[]) {
  if (lectures.length === 0) return "시험 범위 요약";
  const nos = lectures.map((l) => l.session_no).sort((a, b) => a - b);
  const first = nos[0];
  const last = nos[nos.length - 1];
  return first === last ? `${first}회차 요약` : `${first}~${last}회차 시험 범위 요약`;
}

function StatusLabel({ review }: { review: CourseReview }) {
  if (review.error && review.status !== "done") return <Badge variant="destructive">멈춤</Badge>;
  if (review.status === "condensing")
    return (
      <Badge variant="brand" dot pulse>
        회차별 정리
      </Badge>
    );
  if (review.status === "writing" || review.status === "idle")
    return (
      <Badge variant="brand" dot pulse>
        요약 작성
      </Badge>
    );
  return null;
}

/** 과목 페이지 아래: 여러 회차의 강의노트를 묶은 시험 범위 요약 */
export function CourseReviews({ courseId, courseName, lectures }: { courseId: string; courseName: string; lectures: LectureSummary[] }) {
  const { guard } = useAccess();
  const confirm = useConfirm();
  const [reviews, setReviews] = useState<CourseReview[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const withNotes = useMemo(() => lectures.filter((l) => l.summary_status === "done"), [lectures]);

  const load = useCallback(async () => {
    try {
      const res = await api<{ reviews: CourseReview[] }>(`/api/courses/${courseId}/reviews`);
      setReviews(res.reviews);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [courseId]);

  useEffect(() => {
    void load();
  }, [load]);

  // 작성 중인 요약이 있으면 4초마다 새로 읽는다.
  const busy = reviews?.some((r) => BUSY.has(r.status) && !r.error) ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [busy, load]);

  const retry = async (review: CourseReview, restart: boolean) => {
    try {
      const res = await api<{ review: CourseReview }>(`/api/reviews/${review.id}`, { body: { restart } });
      setReviews((rs) => rs?.map((r) => (r.id === review.id ? res.review : r)) ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      void load();
    }
  };

  const remove = async (review: CourseReview) => {
    const ok = await confirm({
      title: `‘${review.title}’을 삭제할까요?`,
      description: "이 요약만 지워지고 강의노트는 그대로 남아요.",
      confirmLabel: "요약 삭제",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api(`/api/reviews/${review.id}`, { method: "DELETE" });
      setReviews((rs) => rs?.filter((r) => r.id !== review.id) ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  if (withNotes.length === 0 && (reviews?.length ?? 0) === 0) return null;

  return (
    <section className="mt-10 animate-enter" aria-labelledby="reviews-title">
      <div className="mb-3 flex items-center gap-2">
        <h2 id="reviews-title" className="text-base font-semibold tracking-[-0.015em]">
          시험 범위 요약
        </h2>
        {reviews && reviews.length > 0 && <span className="text-xs text-muted-foreground tabular">{reviews.length}</span>}
        <div className="ml-auto">
          <Button size="sm" variant="outline" disabled={withNotes.length === 0} onClick={() => guard(() => setCreating(true))}>
            <Plus /> 새 요약
          </Button>
        </div>
      </div>

      {loadError ? (
        <p className="text-sm text-destructive">{loadError}</p>
      ) : reviews && reviews.length === 0 ? (
        <div className="rounded-xl border border-dashed px-6 py-8 text-center">
          <p className="text-sm font-medium">회차 몇 개를 골라 시험 대비 요약을 만들어 보세요</p>
          <p className="mt-1 text-sm text-muted-foreground">
            핵심 개념, 공식, 헷갈리기 쉬운 비교, 예상 문제와 회차별 요약을 한 문서로 정리해요.
          </p>
        </div>
      ) : (
        reviews && (
          <Card className="overflow-hidden">
            <ul className="divide-y">
              {reviews.map((r) => {
                const open = openId === r.id;
                return (
                  <li key={r.id}>
                    <div className="flex items-center gap-3 px-3 py-3 sm:px-5">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        onClick={() => r.status === "done" && setOpenId(open ? null : r.id)}
                        aria-expanded={r.status === "done" ? open : undefined}
                        disabled={r.status !== "done"}
                      >
                        <BookOpenCheck className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium tracking-[-0.012em]">{r.title}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground tabular">
                            {r.lecture_ids.length}개 회차 ·{" "}
                            {new Date(r.created_at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" })}
                          </span>
                        </span>
                        <StatusLabel review={r} />
                        {r.status === "done" && (
                          <ChevronDown
                            className={cn(
                              "size-4 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-[var(--ease-out)]",
                              open && "rotate-180",
                            )}
                          />
                        )}
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`${r.title} 메뉴`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {r.error && r.status !== "done" && (
                            <DropdownMenuItem onSelect={() => guard(() => void retry(r, false))}>
                              <RotateCcw /> 이어서 작성
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => guard(() => void retry(r, true))}>
                            <RotateCcw /> 처음부터 다시
                          </DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" onSelect={() => guard(() => void remove(r))}>
                            <Trash2 /> 삭제
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {r.error && r.status !== "done" && (
                      <p className="px-3 pb-3 text-xs text-destructive sm:px-5 sm:pl-12">{r.error}</p>
                    )}
                    {open && r.content && (
                      <div className="border-t bg-muted/20 px-3 py-5 sm:px-8">
                        <NoteView note={r.content} filename={`${courseName} ${r.title}`} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )
      )}

      <CreateReviewDialog
        open={creating}
        onOpenChange={setCreating}
        courseId={courseId}
        lectures={withNotes}
        onCreated={(review) => {
          setReviews((rs) => [review, ...(rs ?? [])]);
          setCreating(false);
        }}
      />
    </section>
  );
}

function CreateReviewDialog({
  open,
  onOpenChange,
  courseId,
  lectures,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  courseId: string;
  lectures: LectureSummary[];
  onCreated: (review: CourseReview) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prevOpen, setPrevOpen] = useState(open);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setSelected(new Set(lectures.map((l) => l.id)));
      setTitle(rangeTitle(lectures));
      setTitleEdited(false);
    }
  }

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    if (!titleEdited) setTitle(rangeTitle(lectures.filter((l) => next.has(l.id))));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selected.size === 0 || !title.trim()) return;
    setSaving(true);
    try {
      const res = await api<{ review: CourseReview }>(`/api/courses/${courseId}/reviews`, {
        body: { lectureIds: [...selected], title: title.trim() },
      });
      onCreated(res.review);
      toast.success("요약을 만들기 시작했어요", { description: "회차가 많으면 몇 분 걸려요. 이 페이지를 떠나도 계속 만들어져요." });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit}>
          <DialogTitle>시험 범위 요약 만들기</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">강의노트가 있는 회차만 고를 수 있어요.</p>

          <div className="mt-4 flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">회차 {selected.size}/{lectures.length}</span>
            <div className="flex gap-1">
              <Button type="button" size="sm" variant="ghost" onClick={() => (setSelected(new Set(lectures.map((l) => l.id))), !titleEdited && setTitle(rangeTitle(lectures)))}>
                전체
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => (setSelected(new Set()), !titleEdited && setTitle(rangeTitle([])))}>
                해제
              </Button>
            </div>
          </div>
          <ul className="mt-1 max-h-64 divide-y overflow-y-auto rounded-lg border">
            {lectures.map((l) => (
              <li key={l.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm transition-colors duration-150 hover:bg-muted/50">
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={selected.has(l.id)}
                    onChange={() => toggle(l.id)}
                  />
                  <span className="w-12 shrink-0 text-muted-foreground tabular">{l.session_no}회차</span>
                  <span className="min-w-0 flex-1 truncate">{l.title}</span>
                </label>
              </li>
            ))}
          </ul>

          <label className="mt-4 block text-xs font-medium text-muted-foreground" htmlFor="review-title">
            제목
          </label>
          <Input
            id="review-title"
            value={title}
            maxLength={80}
            onChange={(e) => (setTitle(e.target.value), setTitleEdited(true))}
            className="mt-1.5"
          />

          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              취소
            </Button>
            <Button type="submit" disabled={saving || selected.size === 0 || !title.trim()}>
              {saving ? "시작하는 중…" : "요약 만들기"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
