"""題庫腳本測試共用的假題目與假重解模型（只供測試使用）。"""

import json

from generate_questions import DIFFICULTIES, MIN_PER_DIFFICULTY


# 預設題文刻意不是純算式：「1 + 1 = ?」配答案「A」會被算式驗算判為錯題。
def _make_question(answer="A", text="下列何者正確？"):
    return {"type": "計算", "q": text, "a": answer, "opts": ["A", "B", "C", "D"]}


def _prompt_items(prompt):
    """取出重解 prompt 內的題目清單。"""
    return json.loads(prompt.split("題目：\n", 1)[1].split("\n", 1)[0])


def _make_solver(*rounds):
    """假的重解模型：預設每題回答「A」；rounds[n] 可覆寫第 n 輪特定題文的 answers。

    answers 給 None 表示漏答該題。
    """
    prompts = []

    def ask(prompt):
        overrides = rounds[len(prompts)] if len(prompts) < len(rounds) else {}
        prompts.append(prompt)
        replies = [
            {"id": item["id"], "steps": "", "answers": overrides.get(item["q"], ["A"])}
            for item in _prompt_items(prompt)
        ]
        return [reply for reply in replies if reply["answers"] is not None]

    ask.prompts = prompts
    return ask


def _make_valid_data():
    data = {}
    for diff in DIFFICULTIES:
        data[diff] = [
            _make_question(text=f"{diff} 範例題 {i}？")
            for i in range(MIN_PER_DIFFICULTY)
        ]
    return data
