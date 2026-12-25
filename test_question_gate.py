"""新題答案把關的單元測試（Issue #119）。不發真實網路請求。

執行：python -m unittest test_question_gate -v
"""

import io
import json
import random
import unittest
from pathlib import Path
from unittest.mock import patch

from generate_questions import DIFFICULTIES, process_generated_questions
from question_fixtures import _make_question, _make_solver, _make_valid_data, _prompt_items
from question_gate import build_solve_prompt, check_weekday_answer


class TestAnswerGate(unittest.TestCase):
    """Issue #119：新題答案要先驗算或重解，通過才能入庫。"""

    def _new(self, per_difficulty=5):
        return {
            d: [_make_question(text=f"{d} 新題 {i}？") for i in range(per_difficulty)]
            for d in DIFFICULTIES
        }

    def _process(self, new, ask):
        """回傳 (合併後的題文集合, 把關 log)；失敗時把例外放在第一個值。"""
        stderr = io.StringIO()
        with patch("sys.stderr", stderr):
            try:
                merged, _ = process_generated_questions(_make_valid_data(), new, ask)
                result = {q["q"] for d in DIFFICULTIES for q in merged[d]}
            except ValueError as exc:
                result = exc
        logs = [json.loads(line) for line in stderr.getvalue().splitlines()]
        return result, next(x for x in logs if "audited_count" in x["ctx"])

    def test_agreeing_answers_are_accepted(self):
        ask = _make_solver()
        texts, log = self._process(self._new(), ask)
        self.assertIn("hard 新題 0？", texts)
        self.assertEqual(len(ask.prompts), 2)
        self.assertEqual(log["level"], "info")
        self.assertEqual((log["ctx"]["verified_count"], log["ctx"]["dropped_count"]), (20, 0))

    def test_unconfirmed_questions_are_dropped_with_reason(self):
        cases = {
            "hard 新題 0？": (["B"], "重解答案不一致"),
            "hard 新題 1？": ([], "重解判定無解"),
            "medium 新題 0？": (["A", "B"], "重解判定有多個答案"),
            "easy 新題 0？": (None, "沒有可用的重解結果"),
            "easy 新題 1？": ("A", "沒有可用的重解結果"),
        }
        texts, log = self._process(
            self._new(), _make_solver({q: answers for q, (answers, _) in cases.items()})
        )
        self.assertFalse(texts & set(cases))
        self.assertIn("hard 新題 2？", texts)
        self.assertEqual(log["level"], "warn")
        self.assertEqual(log["ctx"]["dropped_count"], len(cases))
        self.assertEqual(
            {x["q"]: x["reason"] for x in log["ctx"]["reasons"]},
            {q: reason for q, (_, reason) in cases.items()},
        )

    def test_duplicate_reply_ids_are_not_trusted(self):
        solver = _make_solver()

        def ask(prompt):
            reply = solver(prompt)
            return reply + [reply[0]] if len(solver.prompts) == 1 else reply

        texts, _ = self._process(self._new(), ask)
        self.assertNotIn("hard 新題 0？", texts)
        self.assertIn("hard 新題 1？", texts)

    def test_audit_error_rate_boundary(self):
        # 上限 2%：50 題錯 1 題剛好 2%，放行但丟掉該題；49 題錯 1 題超過，整批退回。
        audit_miss = {"hard 新題 0？": ["B"]}
        new = self._new(13)
        new["easy"] = new["easy"][:11]
        texts, log = self._process(new, _make_solver({}, audit_miss))
        self.assertEqual(log["ctx"]["audited_count"], 50)
        self.assertNotIn("hard 新題 0？", texts)
        self.assertIn("hard 新題 1？", texts)

        new["easy"] = new["easy"][:10]
        error, log = self._process(new, _make_solver({}, audit_miss))
        self.assertIsInstance(error, ValueError)
        self.assertIn("抽查錯誤率超過上限", str(error))
        self.assertEqual(log["level"], "error")
        self.assertEqual(log["ctx"]["audited_count"], 49)

    def test_program_checked_questions_skip_the_model(self):
        new = self._new()
        days = ["星期五", "星期六", "星期日", "星期四"]
        right = {"type": "推理", "q": "前天是星期二，請問大後天是星期幾？", "a": "星期日", "opts": days}
        wrong = {"type": "推理", "q": "如果前天是星期一，請問大後天是星期幾？", "a": "星期五", "opts": days}
        new["medium"] += [right, wrong]
        ask = _make_solver()
        texts, log = self._process(new, ask)
        self.assertIn(right["q"], texts)
        self.assertNotIn(wrong["q"], texts)
        self.assertEqual(log["ctx"]["reasons"][0]["reason"], "程式驗算不通過")
        for prompt in ask.prompts:
            self.assertNotIn(right["q"], prompt)
            self.assertNotIn(wrong["q"], prompt)

    def test_program_check_rejects_equivalent_correct_options(self):
        # 前端以字串完全相同計分，同義選項並列時選另一個會被誤判為錯。
        new = self._new()
        weekday = {"type": "推理", "q": "今天是星期六，明天是星期幾？", "a": "星期日",
                   "opts": ["星期日", "星期天", "星期一", "星期二"]}
        arithmetic = {"type": "計算", "q": "60 + 8 = ？", "a": "68", "opts": ["68", "68元", "58", "78"]}
        single = {"type": "計算", "q": "60 + 9 = ？", "a": "69", "opts": ["69", "68", "58", "78"]}
        width = {"type": "常識", "q": "哪一個是第一個英文字母？", "a": "A", "opts": ["A", "Ａ", "B", "C"]}
        new["medium"] += [weekday, arithmetic, single, width]
        texts, _ = self._process(new, _make_solver())
        self.assertFalse(texts & {weekday["q"], arithmetic["q"], width["q"]})
        self.assertIn(single["q"], texts)

    def test_prompt_hides_answer_and_shuffles_options(self):
        ask = _make_solver()
        self._process(self._new(), ask)
        first, second = (_prompt_items(p) for p in ask.prompts)
        for item in first:
            self.assertEqual(set(item), {"id", "q", "opts"})
            self.assertEqual(sorted(item["opts"]), ["A", "B", "C", "D"])
        self.assertGreater(len({item["opts"].index("A") for item in first}), 1)
        self.assertNotEqual([i["opts"] for i in first], [i["opts"] for i in second])

    def test_prompt_ends_with_json_only_instruction(self):
        prompt = build_solve_prompt([_make_question()], random.Random(1))
        self.assertIn("只回傳純 JSON", prompt.splitlines()[-1])


class TestWeekdayCheck(unittest.TestCase):
    """星期推算題的程式驗算。"""

    def _check(self, text, answer):
        return check_weekday_answer({"q": text, "a": answer})

    def test_correct_and_wrong_answers(self):
        for text, answer in [
            ("今天是星期三，請問明天是星期幾？", "星期四"),
            ("如果昨天的前天是星期六，請問後天的後天是星期幾？", "星期六"),
            ("今天是星期一，10天後是星期幾？", "星期四"),
            ("今天是星期一，三天前是星期幾？", "星期五"),
            ("若明天是禮拜天，那麼昨天是禮拜幾?", "禮拜五"),
            ("今天是星期六，明天是星期幾？", "星期天"),
        ]:
            with self.subTest(text=text):
                self.assertIs(self._check(text, answer), True)
                self.assertIs(self._check(text, "星期二"), False)

    def test_other_questions_are_not_applicable(self):
        for text in [
            "星期一、星期二、星期三，下一個是星期幾？",
            "今天是星期三，小明每兩天運動一次，請問後天是星期幾？",
            "今天是星期三，請問明天的天氣如何？",
        ]:
            with self.subTest(text=text):
                self.assertIsNone(self._check(text, "星期四"))

    def test_current_bank_has_no_wrong_weekday(self):
        bank = json.loads((Path(__file__).parent / "questions.json").read_text(encoding="utf-8"))
        results = [check_weekday_answer(q) for d in DIFFICULTIES for q in bank[d]]
        self.assertIn(True, results)
        self.assertNotIn(False, results)


if __name__ == "__main__":
    unittest.main()
