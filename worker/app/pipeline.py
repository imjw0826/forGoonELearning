"""
Long-running jobs, driven by the state stored on each lecture row so they survive restarts.

  추출: idle → transcribing (fal Whisper queue) → correcting (DeepSeek per chunk) → done
  요약: idle → planning (outline) → writing (DeepSeek per section) → done
"""
from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
from typing import Any

from . import config, fal, llm, supa, pdf_ocr
from .chunking import build_chunks
from .prompts import correction_messages, digest_messages, plan_messages, review_messages, section_messages

log = logging.getLogger("yoyaku.pipeline")

WHISPER_TIMEOUT_SEC = 3 * 60 * 60


class JobError(RuntimeError):
    pass


# ------------------------------------------------------------------ helpers


async def get_lecture(lecture_id: str) -> dict[str, Any]:
    row = await supa.select_one("lectures", {"select": "*", "id": f"eq.{lecture_id}"})
    if not row:
        raise JobError("강의를 찾을 수 없습니다.")
    return row


async def update_lecture(lecture_id: str, patch: dict[str, Any]) -> None:
    await supa.update("lectures", {"id": f"eq.{lecture_id}"}, patch)


async def materials_text(lecture_id: str) -> str:
    rows = await supa.select(
        "materials", {"select": "id,lecture_id,filename,storage_path,extracted_text", "lecture_id": f"eq.{lecture_id}", "order": "created_at"}
    )
    texts = []
    for row in rows:
        text = await pdf_ocr.material_text(row)
        if text.strip():
            texts.append(f"【{row['filename']}】\n{text}")
    return "\n\n".join(texts)


def lecture_title(lecture: dict[str, Any]) -> str:
    return f"{lecture['session_no']}회차 {lecture['title']}"


# ------------------------------------------------------------------ 추출


async def ordered_segments(lecture_id: str) -> list[dict[str, Any]]:
    """All audio segments of a lecture in playback order, each with its start offset in the lecture."""
    files = await supa.select("lecture_media", {"select": "id,idx", "lecture_id": f"eq.{lecture_id}", "status": "eq.ready"})
    order = {f["id"]: f["idx"] for f in files}
    segments = await supa.select("audio_segments", {"select": "*", "lecture_id": f"eq.{lecture_id}"})
    segments = [s for s in segments if s["media_id"] in order]
    segments.sort(key=lambda s: (order[s["media_id"]], s["seg_idx"]))
    offset = 0.0
    for seg in segments:
        seg["offset_sec"] = offset
        offset += float(seg.get("duration_sec") or 0)
    return segments


def _shift(value: Any, offset: float) -> float | None:
    return None if value is None else float(value) + offset


async def start_extract(lecture_id: str) -> None:
    """Submits one Whisper job per audio segment and resets transcript state."""
    segments = await ordered_segments(lecture_id)
    if not segments:
        raise JobError("오디오가 아직 업로드되지 않았습니다.")
    jobs = []
    for seg in segments:
        url = await supa.signed_url(config.AUDIO_BUCKET, seg["storage_path"], 60 * 60 * 24)
        jobs.append((seg, await fal.submit(url)))
    for seg, job in jobs:
        await supa.update(
            "audio_segments",
            {"media_id": f"eq.{seg['media_id']}", "seg_idx": f"eq.{seg['seg_idx']}"},
            {"fal_status_url": job["status_url"], "fal_response_url": job["response_url"]},
        )
    await supa.delete("transcript_chunks", {"lecture_id": f"eq.{lecture_id}"})
    await update_lecture(
        lecture_id,
        {
            "extract_status": "transcribing",
            "extract_error": None,
            "fal_request_id": None,
            "fal_status_url": None,
            "fal_response_url": None,
            "raw_transcript": None,
            "transcript": None,
        },
    )


async def _transcribe(lecture: dict[str, Any]) -> None:
    lecture_id = lecture["id"]
    segments = await ordered_segments(lecture_id)
    if not segments or any(not s.get("fal_status_url") for s in segments):
        await update_lecture(lecture_id, {"extract_status": "idle", "extract_error": "음성 인식 작업 정보가 없습니다. 다시 추출해주세요."})
        raise JobError("missing whisper jobs")

    started = time.monotonic()
    waiting = list(segments)
    while waiting:
        still = []
        for seg in waiting:
            if await fal.status(seg["fal_status_url"]) != "COMPLETED":
                still.append(seg)
        waiting = still
        if not waiting:
            break
        if time.monotonic() - started > WHISPER_TIMEOUT_SEC:
            await update_lecture(lecture_id, {"extract_status": "idle", "extract_error": "Whisper 작업이 너무 오래 걸려 중단했습니다."})
            raise JobError("Whisper timeout")
        await asyncio.sleep(5)

    chunks: list[dict[str, Any]] = []
    langs: list[str] = []
    for seg in segments:
        try:
            output = await fal.result(seg["fal_response_url"])
        except fal.WhisperFailed as e:
            await update_lecture(lecture_id, {"extract_status": "idle", "extract_error": str(e)})
            raise
        langs += output.get("inferred_languages") or []
        for c in build_chunks(output):
            chunks.append(
                {**c, "start_sec": _shift(c["start_sec"], seg["offset_sec"]), "end_sec": _shift(c["end_sec"], seg["offset_sec"])}
            )

    if not chunks:
        await update_lecture(lecture_id, {"extract_status": "idle", "extract_error": "음성에서 인식된 텍스트가 없습니다."})
        raise JobError("empty transcript")

    await supa.delete("transcript_chunks", {"lecture_id": f"eq.{lecture_id}"})
    await supa.insert("transcript_chunks", [{"lecture_id": lecture_id, "idx": i, **c} for i, c in enumerate(chunks)])
    total = segments[-1]["offset_sec"] + float(segments[-1].get("duration_sec") or 0)
    await update_lecture(
        lecture_id,
        {
            "extract_status": "correcting",
            "raw_transcript": "\n\n".join(c["raw_text"] for c in chunks),
            "language": langs[0] if langs else (config.WHISPER_LANGUAGE or None),
            "duration_sec": total or None,
        },
    )


async def _correct(lecture: dict[str, Any]) -> None:
    lecture_id = lecture["id"]
    chunks = await supa.select(
        "transcript_chunks", {"select": "idx,raw_text,corrected_text", "lecture_id": f"eq.{lecture_id}", "order": "idx"}
    )
    raw_by_idx = {c["idx"]: c["raw_text"] for c in chunks}
    pending = [c for c in chunks if c.get("corrected_text") is None]
    materials = await materials_text(lecture_id)
    title = lecture_title(lecture)

    async def one(c: dict[str, Any]) -> None:
        corrected = await llm.chat(
            correction_messages(title, materials, (raw_by_idx.get(c["idx"] - 1) or "")[-300:], c["raw_text"]),
            temperature=0.2,
        )
        await supa.update(
            "transcript_chunks",
            {"lecture_id": f"eq.{lecture_id}", "idx": f"eq.{c['idx']}"},
            {"corrected_text": corrected},
        )

    try:
        results = await llm.run_batch(pending, one, config.CORRECT_CONCURRENCY)
    except llm.DeepSeekAuthenticationError as exc:
        await update_lecture(lecture_id, {"extract_error": str(exc)})
        raise
    errors = [r for r in results if isinstance(r, BaseException)]
    if errors:
        msg = f"대본 교정 중 오류 ({len(errors)}개 구간): {errors[0]}"
        await update_lecture(lecture_id, {"extract_error": msg})
        raise JobError(msg)

    rows = await supa.select(
        "transcript_chunks", {"select": "raw_text,corrected_text", "lecture_id": f"eq.{lecture_id}", "order": "idx"}
    )
    await update_lecture(
        lecture_id,
        {
            "extract_status": "done",
            "extract_error": None,
            "transcript": "\n\n".join(r["corrected_text"] or r["raw_text"] for r in rows),
        },
    )


async def prepare_extract(lecture_id: str, restart: bool) -> None:
    """Runs synchronously inside the request so the UI sees the new status right away."""
    lecture = await get_lecture(lecture_id)
    if restart or lecture["extract_status"] in ("idle", "done"):
        await start_extract(lecture_id)
    elif lecture.get("extract_error"):
        await update_lecture(lecture_id, {"extract_error": None})


async def run_extract(lecture_id: str) -> None:
    lecture = await get_lecture(lecture_id)
    if lecture["extract_status"] == "transcribing":
        await _transcribe(lecture)
        lecture = await get_lecture(lecture_id)
    if lecture["extract_status"] == "correcting":
        await _correct(lecture)


# ------------------------------------------------------------------ 요약


def _parse_json(text: str) -> Any:
    cleaned = re.sub(r"^```(?:json)?\s*|```\s*$", "", text.strip(), flags=re.I)
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        m = re.search(r"\{[\s\S]*\}", cleaned)
        return json.loads(m.group(0)) if m else None


def normalize_plan(raw: Any, chunk_count: int) -> list[dict[str, Any]]:
    items = (raw or {}).get("sections") or [] if isinstance(raw, dict) else []
    starts: list[tuple[int, str]] = []
    seen: set[int] = set()
    for s in items:
        try:
            start = int(s.get("start_chunk"))
        except (TypeError, ValueError):
            continue
        title = str(s.get("title") or "").strip()
        if title and 0 <= start < chunk_count and start not in seen:
            seen.add(start)
            starts.append((start, title))
    starts.sort()

    if not starts:
        return [
            {"title": f"파트 {k + 1}", "start_chunk": i, "end_chunk": min(chunk_count, i + 3) - 1}
            for k, i in enumerate(range(0, chunk_count, 3))
        ]
    starts[0] = (0, starts[0][1])

    sections: list[dict[str, Any]] = []
    for i, (start, title) in enumerate(starts):
        end = (starts[i + 1][0] if i + 1 < len(starts) else chunk_count) - 1
        size = config.MAX_CHUNKS_PER_SECTION
        parts = math.ceil((end - start + 1) / size)
        for p in range(parts):
            a = start + p * size
            sections.append(
                {
                    "title": f"{title} ({p + 1})" if parts > 1 else title,
                    "start_chunk": a,
                    "end_chunk": min(end, a + size - 1),
                }
            )
    return sections


def tidy_section(content: str) -> str:
    content = re.sub(r"^```(?:markdown|md)?\s*\n", "", content.strip(), flags=re.I)
    content = re.sub(r"\n```\s*$", "", content)
    return re.sub(r"^#{1,2}\s+", "### ", content, flags=re.M).strip()


def slugify(text: str) -> str:
    """Must match lib/format.ts slugify (used by the note renderer for heading ids)."""
    s = re.sub(r"[`*_~\[\]()#]", "", text.lower()).strip()
    s = re.sub(r"\s+", "-", s)
    s = "".join(ch for ch in s if ch.isalnum() or ch in "-.")
    return "h-" + s


def _plain(text: str) -> str:
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    return re.sub(r"[*_`~]", "", text).strip()


def assemble_note(lecture: dict[str, Any], sections: list[dict[str, Any]]) -> str:
    toc: list[str] = []
    body: list[str] = []
    for i, s in enumerate(sections):
        heading = f"{i + 1}. {s['title']}"
        toc.append(f"- [{heading}](#{slugify(heading)})")
        content = tidy_section(s.get("content") or "")
        for m in re.finditer(r"^###\s+(.+)$", content, flags=re.M):
            sub = _plain(m.group(1))
            toc.append(f"  - [{sub}](#{slugify(sub)})")
        body.append(f"## {heading}\n\n{content}")
    sep = "\n\n---\n\n"
    return f"# {lecture['session_no']}회차 · {lecture['title']}\n\n## 목차\n\n" + "\n".join(toc) + sep + sep.join(body) + "\n"


async def _plan(lecture: dict[str, Any]) -> None:
    lecture_id = lecture["id"]
    chunks = await supa.select(
        "transcript_chunks",
        {"select": "idx,start_sec,raw_text,corrected_text", "lecture_id": f"eq.{lecture_id}", "order": "idx"},
    )
    if not chunks:
        await update_lecture(lecture_id, {"summary_status": "idle", "summary_error": "대본이 없습니다. 먼저 추출을 실행해주세요."})
        raise JobError("no transcript")
    materials = await materials_text(lecture_id)
    try:
        reply = await llm.chat(
            plan_messages(
                lecture_title(lecture),
                materials,
                [{"idx": c["idx"], "start_sec": c["start_sec"], "text": c["corrected_text"] or c["raw_text"]} for c in chunks],
            ),
            json=True,
            temperature=0.2,
            max_tokens=4000,
        )
        plan = normalize_plan(_parse_json(reply), len(chunks))
    except Exception as e:
        msg = f"목차 생성 중 오류: {e}"
        await update_lecture(lecture_id, {"summary_error": msg})
        raise JobError(msg) from e

    await supa.delete("note_sections", {"lecture_id": f"eq.{lecture_id}"})
    await supa.insert("note_sections", [{"lecture_id": lecture_id, "idx": i, **s} for i, s in enumerate(plan)])
    await update_lecture(lecture_id, {"summary_status": "writing", "summary_error": None})


async def _write(lecture: dict[str, Any]) -> None:
    lecture_id = lecture["id"]
    sections = await supa.select("note_sections", {"select": "*", "lecture_id": f"eq.{lecture_id}", "order": "idx"})
    chunks = await supa.select(
        "transcript_chunks", {"select": "idx,raw_text,corrected_text", "lecture_id": f"eq.{lecture_id}", "order": "idx"}
    )
    materials = await materials_text(lecture_id)
    outline = [s["title"] for s in sections]
    title = lecture_title(lecture)

    async def one(s: dict[str, Any]) -> None:
        transcript = "\n\n".join(
            c["corrected_text"] or c["raw_text"] for c in chunks if s["start_chunk"] <= c["idx"] <= s["end_chunk"]
        )
        content = await llm.chat(
            section_messages(title, materials, outline, s["idx"] + 1, s["title"], transcript), temperature=0.3
        )
        s["content"] = tidy_section(content)
        await supa.update(
            "note_sections", {"lecture_id": f"eq.{lecture_id}", "idx": f"eq.{s['idx']}"}, {"content": s["content"]}
        )

    try:
        results = await llm.run_batch([s for s in sections if s.get("content") is None], one, config.SECTION_CONCURRENCY)
    except llm.DeepSeekAuthenticationError as exc:
        await update_lecture(lecture_id, {"summary_error": str(exc)})
        raise
    errors = [r for r in results if isinstance(r, BaseException)]
    if errors:
        msg = f"강의노트 작성 중 오류 ({len(errors)}개 섹션): {errors[0]}"
        await update_lecture(lecture_id, {"summary_error": msg})
        raise JobError(msg)

    await update_lecture(
        lecture_id, {"summary_status": "done", "summary_error": None, "note": assemble_note(lecture, sections)}
    )


async def prepare_summarize(lecture_id: str, restart: bool) -> None:
    lecture = await get_lecture(lecture_id)
    if lecture["extract_status"] != "done":
        raise JobError("먼저 추출(대본 생성)을 완료해주세요.")
    if restart or lecture["summary_status"] in ("idle", "done"):
        await supa.delete("note_sections", {"lecture_id": f"eq.{lecture_id}"})
        await update_lecture(lecture_id, {"summary_status": "planning", "summary_error": None, "note": None})
    elif lecture.get("summary_error"):
        await update_lecture(lecture_id, {"summary_error": None})


async def run_summarize(lecture_id: str) -> None:
    lecture = await get_lecture(lecture_id)
    if lecture["summary_status"] == "planning":
        await _plan(lecture)
        lecture = await get_lecture(lecture_id)
    if lecture["summary_status"] == "writing":
        await _write(lecture)


# ------------------------------------------------------------------ 시험 범위 요약 (과목 단위)

# 노트를 그대로 합쳐 넣을 수 있는 최대 길이. 넘으면 회차별로 먼저 압축한다.
REVIEW_DIRECT_BUDGET = 90_000


async def get_review(review_id: str) -> dict[str, Any]:
    row = await supa.select_one("course_reviews", {"select": "*", "id": f"eq.{review_id}"})
    if not row:
        raise JobError("요약을 찾을 수 없습니다.")
    return row


async def update_review(review_id: str, patch: dict[str, Any]) -> None:
    await supa.update("course_reviews", {"id": f"eq.{review_id}"}, patch)


async def _review_sources(review: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    course = await supa.select_one("courses", {"select": "name", "id": f"eq.{review['course_id']}"})
    ids = ",".join(review["lecture_ids"])
    lectures = await supa.select(
        "lectures",
        {"select": "id,session_no,title,note", "id": f"in.({ids})", "course_id": f"eq.{review['course_id']}", "order": "session_no"},
    )
    lectures = [l for l in lectures if (l.get("note") or "").strip()]
    if not lectures:
        raise JobError("강의노트가 있는 회차가 없습니다.")
    return (course or {}).get("name", ""), lectures


def review_label(lecture: dict[str, Any]) -> str:
    return f"{lecture['session_no']}회차 · {lecture['title']}"


async def prepare_review(review_id: str, restart: bool) -> None:
    review = await get_review(review_id)
    if restart or review["status"] in ("idle", "done"):
        await update_review(review_id, {"status": "condensing", "error": None, "digests": None, "content": None})
    elif review.get("error"):
        await update_review(review_id, {"error": None})


async def run_review(review_id: str) -> None:
    review = await get_review(review_id)
    course_name, lectures = await _review_sources(review)
    total = sum(len(l["note"]) for l in lectures)

    try:
        if review["status"] == "condensing":
            digests: dict[str, str] = dict(review.get("digests") or {})
            if total > REVIEW_DIRECT_BUDGET:
                todo = [l for l in lectures if l["id"] not in digests]

                async def one(lecture: dict[str, Any]) -> None:
                    digests[lecture["id"]] = (
                        await llm.chat(digest_messages(course_name, review_label(lecture), lecture["note"]), temperature=0.2)
                    ).strip()
                    await update_review(review_id, {"digests": digests})

                results = await llm.run_batch(todo, one, config.SECTION_CONCURRENCY)
                errors = [r for r in results if isinstance(r, BaseException)]
                if errors:
                    raise JobError(f"회차별 압축 중 오류 ({len(errors)}개 회차): {errors[0]}")
            await update_review(review_id, {"status": "writing", "digests": digests or None})
            review = await get_review(review_id)

        if review["status"] == "writing":
            digests = dict(review.get("digests") or {})
            parts = [(review_label(l), digests.get(l["id"]) or l["note"]) for l in lectures]
            content = await llm.chat(
                review_messages(course_name, review["title"], parts), temperature=0.3, max_tokens=8192
            )
            heading = f"# {review['title']}\n\n> 시험 범위: {', '.join(label for label, _ in parts)}\n\n"
            await update_review(
                review_id, {"status": "done", "error": None, "content": heading + tidy_section(content).strip() + "\n"}
            )
    except Exception as exc:
        await update_review(review_id, {"error": str(exc)[:500]})
        raise
