-- 과목 시험 범위 요약
-- 여러 회차의 강의노트를 묶어 시험 대비 요약을 만듭니다. 워커(Railway)가 상태를 바꾸며 작성합니다.
--   idle → condensing(회차별 압축, 노트가 길 때만) → writing(최종 요약) → done
create table if not exists public.course_reviews (
  id           uuid primary key default gen_random_uuid(),
  course_id    uuid not null references public.courses(id) on delete cascade,
  title        text not null,
  lecture_ids  uuid[] not null,
  status       text not null default 'idle'
               check (status in ('idle', 'condensing', 'writing', 'done')),
  error        text,
  digests      jsonb,              -- 회차별 압축본 (중간 결과, 재시작 시 이어서 사용)
  content      text,               -- 최종 요약 (Markdown)
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists course_reviews_course_idx on public.course_reviews (course_id, created_at desc);

drop trigger if exists course_reviews_touch on public.course_reviews;
create trigger course_reviews_touch before update on public.course_reviews
  for each row execute function public.touch_updated_at();

-- 서버(service role)만 접근합니다.
alter table public.course_reviews enable row level security;
