import unittest
from unittest.mock import patch

from app import llm, pipeline, supa

COURSE = "11111111-1111-1111-1111-111111111111"
REVIEW = "22222222-2222-2222-2222-222222222222"


class FakeDb:
    def __init__(self, notes):
        self.review = {
            "id": REVIEW, "course_id": COURSE, "title": "중간고사 범위", "status": "idle",
            "lecture_ids": [n["id"] for n in notes], "digests": None, "content": None, "error": None,
        }
        self.lectures = notes

    async def select_one(self, table, params):
        if table == "course_reviews":
            return dict(self.review)
        if table == "courses":
            return {"name": "열역학"}
        raise AssertionError(table)

    async def select(self, table, params):
        assert table == "lectures"
        assert params["course_id"] == f"eq.{COURSE}"
        return [dict(l) for l in self.lectures]

    async def update(self, table, filters, patch):
        assert table == "course_reviews"
        self.review.update(patch)


class ReviewTests(unittest.IsolatedAsyncioTestCase):
    async def run_review(self, notes, budget=None):
        db = FakeDb(notes)
        calls = []

        async def chat(messages, **kwargs):
            calls.append(messages)
            return "## 한눈에 보기\n- 요약" if "시험 범위]" in messages[-1]["content"] else "- 압축본"

        patches = [
            patch.object(supa, "select_one", db.select_one),
            patch.object(supa, "select", db.select),
            patch.object(supa, "update", db.update),
            patch.object(llm, "chat", chat),
        ]
        if budget is not None:
            patches.append(patch.object(pipeline, "REVIEW_DIRECT_BUDGET", budget))

        async def no_preflight(items, one, concurrency):
            return [await one(i) for i in items]

        patches.append(patch.object(llm, "run_batch", no_preflight))
        for p in patches:
            p.start()
        try:
            await pipeline.prepare_review(REVIEW, False)
            await pipeline.run_review(REVIEW)
        finally:
            for p in patches:
                p.stop()
        return db.review, calls

    async def test_short_notes_go_straight_to_the_summary(self):
        notes = [
            {"id": "a", "session_no": 1, "title": "1법칙", "note": "# 1회차\n- 에너지 보존"},
            {"id": "b", "session_no": 2, "title": "2법칙", "note": "# 2회차\n- 엔트로피"},
        ]
        review, calls = await self.run_review(notes)
        self.assertEqual(review["status"], "done")
        self.assertEqual(len(calls), 1)
        self.assertIn("1회차 · 1법칙", calls[0][-1]["content"])
        self.assertIn("에너지 보존", calls[0][-1]["content"])
        self.assertTrue(review["content"].startswith("# 중간고사 범위\n\n> 시험 범위: 1회차 · 1법칙, 2회차 · 2법칙"))

    async def test_long_notes_are_condensed_per_lecture_first(self):
        notes = [
            {"id": "a", "session_no": 1, "title": "1법칙", "note": "가" * 50},
            {"id": "b", "session_no": 2, "title": "2법칙", "note": "나" * 50},
        ]
        review, calls = await self.run_review(notes, budget=60)
        self.assertEqual(review["status"], "done")
        self.assertEqual(len(calls), 3)
        self.assertEqual(review["digests"], {"a": "- 압축본", "b": "- 압축본"})
        self.assertNotIn("가" * 50, calls[-1][-1]["content"])

    async def test_lectures_without_notes_are_an_error(self):
        db_notes = [{"id": "a", "session_no": 1, "title": "1법칙", "note": "  "}]
        with self.assertRaises(pipeline.JobError):
            await self.run_review(db_notes)


if __name__ == "__main__":
    unittest.main()
