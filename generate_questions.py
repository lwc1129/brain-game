#!/usr/bin/env python3
"""使用 Gemini API 自動擴充 brain-game 的每週題庫。

由 GitHub Actions 每週排程觸發。流程：
1. 從環境變數讀取 GEMINI_API_KEY（不 hardcode）。
2. 呼叫 Gemini API，要求回傳嚴格 JSON 格式的新題目。
3. 解析並「逐題」驗證新題：排除無效題、保留合法題（partial acceptance）。
4. 答案把關（question_gate.py）：能用程式算的先驗算，其餘讓模型不看答案重解，
   丟棄不一致、無解、多個答案的題目；再獨立重解一次當抽查，
   錯誤率超過 MAX_AUDIT_ERROR_RATE 或呼叫失敗就整批不寫檔。
5. 與既有 questions.json 合併後，以實際新增題數對照 MIN_VALID_NEW_QUESTIONS；
   低於門檻則失敗且不寫檔（全 duplicate／quota 剔除後不足也算失敗）。
6. 合併後完整題庫仍須通過嚴格整批驗證；通過才寫入 questions.json。
7. （保留）題庫以去重／上限合併成長，搭配前端近期出題排除降低重複。

題庫 schema（前端由 js/logic.js 的 isValidQuestionBank 驗證）：
{
  "hard":       [{"type": str, "q": str, "a": str, "opts": [str, ...]}, ...],
  "medium":     [...],
  "easy":       [...],
  "super_easy": [...]
}
規則：每個難度至少 MIN_PER_DIFFICULTY 題；每題 a 必須出現在 opts 中。
"""

import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone

from question_gate import check_weekday_answer, fold_text, resolve_questions

# 題庫的四個難度層級，順序與 js/logic.js 的 DIFFICULTIES 一致。
# merge_question_banks 依此順序做跨難度去重：同一題文出現在多個難度時，
# 保留在「較難」的那一個（排在前面者優先）。
DIFFICULTIES = ["hard", "medium", "easy", "super_easy"]

# 題庫允許的題型白名單。插入 prompt 前必須先比對此清單（見 build_prompt），
# 與 js/logic.js 的 QUESTION_TYPES 對齊（即時出題另用較少的 LIVE_QUESTION_TYPES）。
ALLOWED_TYPES = ["計算", "邏輯", "數列", "推理", "語言", "記憶", "常識"]

# 題目與選項長度上限，與前端 js/logic.js 的 MAX_QUESTION_LEN / MAX_OPTION_LEN 對齊。
# 長度一律用 js_length 計算，才會與 JS 的 .length 一致。
# 前端 isValidQuestionBank 會以同樣規則驗證整份題庫；這裡先逐題濾掉，
# 避免單一壞題讓整份 questions.json 被前端拒收。
MAX_QUESTION_LEN = 200
MAX_OPTION_LEN = 80

# 每個難度的最低題目數。對齊前端 js/logic.js 的 pickQuestions()：
# 每次抽 3 題，故每個難度至少需 3 題才能保證遊戲正常運作。
MIN_PER_DIFFICULTY = 3

# 新生成題目經逐題過濾後的最低有效題數（全難度合計）。
# 低於此門檻視為生成品質不足，workflow 必須失敗且不得更新 questions.json。
# 設為「每難度最低題數 × 難度數」，允許偶發單題壞格式，但仍要求足夠有效新題。
MIN_VALID_NEW_QUESTIONS = MIN_PER_DIFFICULTY * len(DIFFICULTIES)

# 抽查錯誤率上限，超過就整批不入庫（Linus 2026-12-25 核准，Issue #119）。
# 一批約 32～40 題，所以實際上抽查出 1 題有問題就會整批退回。
MAX_AUDIT_ERROR_RATE = 0.02

# 合併後每個難度的題數上限，超過時淘汰最舊的題目。
MAX_PER_DIFFICULTY = 300

# 單一題型在單一難度中的題數上限（佔比 35%），避免題庫被單一題型
# （歷史上是「計算」）淹沒。merge_question_banks 只用它擋「新」題，
# 既有題目永遠不會因配額被剔除。
TYPE_CAP = int(MAX_PER_DIFFICULTY * 0.35)

# 每題必要欄位。
REQUIRED_QUESTION_FIELDS = ["type", "q", "a", "opts"]

OUTPUT_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "questions.json")

MODEL_NAME = "gemini-3.5-flash-lite"


def build_prompt(type_counts=None):
    """組出要求 Gemini 回傳嚴格 JSON 題庫的 prompt。

    type_counts 為 compute_type_counts 的輸出（{difficulty: {type: count}}），
    提供時會在 prompt 中點名目前數量最少的題型，引導模型補足缺口。
    只有 ALLOWED_TYPES 白名單內的題型會被插值進 prompt，
    題庫中出現的其他字串一律不進入 prompt。
    """
    schema_example = {
        "hard": [
            {
                "type": "邏輯",
                "q": "範例題目敘述？",
                "a": "正確答案",
                "opts": ["正確答案", "干擾選項1", "干擾選項2", "干擾選項3"],
            }
        ],
        "medium": [],
        "easy": [],
        "super_easy": [],
    }

    priority_part = ""
    if type_counts:
        totals = {}
        for diff in DIFFICULTIES:
            per_type = type_counts.get(diff) or {}
            for qtype, n in per_type.items():
                if qtype in ALLOWED_TYPES and isinstance(n, int):
                    totals[qtype] = totals.get(qtype, 0) + n
        counts_text = "、".join(f"{t} {totals.get(t, 0)} 題" for t in ALLOWED_TYPES)
        rarest = sorted(ALLOWED_TYPES, key=lambda t: totals.get(t, 0))[:3]
        priority_part = (
            f"目前題庫各題型題數：{counts_text}。\n"
            f"請優先產生數量最少的題型：{'、'.join(rarest)}。\n\n"
        )

    # Difficulty contract from Issue #37 rubric (Issue #46 calibration).
    # Dimensions: S steps, WM working memory, R reasoning, C calculation,
    # P pattern, D distraction, INT instant-answer override.
    difficulty_contract = (
        "5. 難度必須依下列認知負荷契約分級（Issue #37 rubric），不可只靠題材冷門度：\n"
        "   維度：S 解題步驟(0直接辨識/1單步/2兩步/3≥三步)；"
        "WM 工作記憶(0≤2項/1=3-4/2=5-6/3≥7)；"
        "R 推理鏈(0無/1單一推論/2兩段/3多段或反證)；"
        "C 計算(0無/1個位加減/2兩位加減進位或九九/3多步混合乘除百分比)；"
        "P 模式(0無/1連續整數或明顯等差/2需推導間距/3非等差)；"
        "D 干擾(0無/1選項近似/2題幹含無關資訊/3兩者)。\n"
        "   INT 覆寫：若屬直覺秒答（無步驟、無推理、純常識回憶），"
        "無論題材多冷僻都只能放 super_easy，禁止因冷門把常識放進 medium/hard。\n"
        "   - super_easy：S≤1、WM≤4、R=0、C≤1、P≤1；多屬直覺可答。"
        "正例：個位加法「2+5=?」；4 項順序回憶；「兔子最愛吃什麼？」。"
        "反例：兩步日期推理；需推導間距的等差數列。\n"
        "   - easy：S=1-2、WM≤5、R≤1、C≤2、P≤1。"
        "正例：兩位數加減進位；5 項順序回憶；明顯等差-2 數列；odd-one-out 分類。"
        "反例：直覺常識秒答（應降為 super_easy）；6 項回憶或需推導間距（應升 medium）。\n"
        "   - medium：最低認知負荷——至少兩步處理，或 WM≈6，或中等模式推導"
        "（S=2-3、WM=6、R=1-2、C=2-3、P=2 之一級以上）。"
        "正例：兩位數×個位含進位；6 項順序回憶；「前天是星期二，大後天是星期幾？」；"
        "需先算公差的數列。"
        "反例：純常識體溫／吉祥話；整十簡單乘法無負荷；連續整數數列。\n"
        "   - hard：必須符合 S≥3 或 R≥2 或 C=3 或 P=3 或 WM≥7 至少一項。"
        "正例：≥7 項回憶；多步混合運算；非等差／遞迴數列；需反證的條件邏輯。"
        "反例：單步分類；僅表面用難詞的常識題；只有兩步日期卻無其他高負荷。\n"
    )

    return (
        "你是一位繁體中文的認知訓練題庫設計師，服務對象為銀髮族。\n"
        "請產生一份適合每日腦力挑戰的題庫，主題可包含："
        f"{'、'.join(ALLOWED_TYPES)}。\n\n"
        + priority_part
        + "嚴格要求（務必遵守）：\n"
        f"1. 回傳「純 JSON」，不要有任何說明文字或 markdown 標記。\n"
        f"2. 最外層為物件，必須包含這四個 key：{', '.join(DIFFICULTIES)}。\n"
        "   - hard：困難；medium：中等；easy：簡單；super_easy：超簡單。\n"
        f"3. 每個難度至少 {MIN_PER_DIFFICULTY + 5} 題（題數越多越好，請盡量產生 8~10 題）。\n"
        "4. 每一題為物件，必須包含欄位：\n"
        "   - type：題目類型（字串，如「計算」「邏輯」「常識」）\n"
        "   - q：題目敘述（字串，繁體中文，結尾用全形問號）\n"
        "   - a：正確答案（字串）\n"
        "   - opts：4 個選項的陣列（字串陣列），互不相同，且 a 必須是 opts 其中之一\n"
        + difficulty_contract
        + "6. 全部使用繁體中文。\n"
        "7. 每一題都必須只看題文就能作答，不可以引用題文以外的內容（例如「剛才的清單」）；"
        "需要記憶的內容必須寫在同一題的題文內。\n\n"
        "回傳格式範例（僅示意結構，內容請自行產生）：\n"
        + json.dumps(schema_example, ensure_ascii=False, indent=2)
        + "\n\n只回傳純JSON物件，不要有任何其他文字或markdown。"
    )


def parse_response_text(text):
    """將 Gemini 回傳文字解析為 dict。

    會容忍被 ```json ... ``` 或 ``` ... ``` 包覆的情況。
    無法解析為合法 JSON 時 raise ValueError。
    """
    if text is None:
        raise ValueError("Gemini 回傳內容為空（None）")

    cleaned = text.strip()
    if not cleaned:
        raise ValueError("Gemini 回傳內容為空字串")

    # 去除 markdown code fence。
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        # 移除第一行的 ``` 或 ```json
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        # 移除結尾的 ```
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()

    try:
        return json.loads(cleaned)
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError(f"無法解析 Gemini 回傳為合法 JSON：{exc}") from exc


# ── 純算式題驗算（與前端 js/logic.js 的 checkArithmeticAnswer 規則一致）────────
# 題目只由數字與運算符號組成、並以「= ？」結尾時，自行解析計算（不使用 eval）並比對答案。
# 注意用 [0-9] 而非 \d：Python 的 \d 會匹配全形等 Unicode 數字，JS 不會。
_ARITH_QUESTION = re.compile(r"^([0-9\s.+\-−＋－×xX*÷/()（）]+)[=＝]\s*[？?]\s*$")
_ARITH_NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?")
_ARITH_ANSWER = re.compile(r"^-?[0-9]+(?:\.[0-9]+)?")
_OP_ALIASES = {"−": "-", "＋": "+", "－": "-", "×": "*", "x": "*", "X": "*", "÷": "/", "（": "(", "）": ")"}


def _tokenize_arithmetic(expr):
    tokens = []
    i = 0
    while i < len(expr):
        if expr[i].isspace():
            i += 1
            continue
        m = _ARITH_NUMBER.match(expr, i)
        if m:
            tokens.append(float(m.group()))
            i = m.end()
            continue
        op = _OP_ALIASES.get(expr[i], expr[i])
        if op not in "+-*/()":
            return None
        tokens.append(op)
        i += 1
    return tokens


def evaluate_arithmetic(expr):
    """解析並計算算式。語法錯誤回傳 None；除以 0 回傳 float('inf')。"""
    tokens = _tokenize_arithmetic(expr)
    if not tokens:
        return None
    pos = 0

    def peek():
        return tokens[pos] if pos < len(tokens) else None

    def take():
        nonlocal pos
        if pos >= len(tokens):
            raise ValueError("unexpected end")
        t = tokens[pos]
        pos += 1
        return t

    def factor():
        t = take()
        if isinstance(t, float):
            return t
        if t == "-":
            return -factor()
        if t == "(":
            v = total()
            if take() != ")":
                raise ValueError("unbalanced")
            return v
        raise ValueError("unexpected token")

    def product():
        v = factor()
        while peek() in ("*", "/"):
            if take() == "*":
                v *= factor()
            else:
                d = factor()
                v = float("inf") if d == 0 else v / d
        return v

    def total():
        v = product()
        while peek() in ("+", "-"):
            v = v + product() if take() == "+" else v - product()
        return v

    try:
        v = total()
    except ValueError:
        return None
    return v if pos == len(tokens) else None


def check_arithmetic_answer(q):
    """純算式題回傳答案是否正確（True / False）；非純算式題或無法解析回傳 None（不適用）。

    答案取開頭數字比對，允許附單位（如「68元」）與千分位逗號。
    """
    m = _ARITH_QUESTION.match(q.get("q", "") if isinstance(q, dict) else "")
    if not m:
        return None
    expected = evaluate_arithmetic(m.group(1))
    if expected is None:
        return None
    if expected in (float("inf"), float("-inf")):
        return False
    ans = _ARITH_ANSWER.match(str(q.get("a", "")).replace(",", "").strip())
    if not ans:
        return False
    return abs(float(ans.group()) - expected) < 1e-9


# 題文自足性檢查：規則需與 js/logic.js 的 refersToUnseenContent 一致。
# 題文指涉「先前看過的內容」卻沒有在題文內附上（冒號，或「請記住…」），玩家無從作答。
UNSEEN_REF = re.compile(r"剛才|剛剛|上述|上面的|前面(提到|說)|先前")
INLINE_CONTENT = re.compile(r"[：:]|記住|請記")


def refers_to_unseen_content(q):
    """題文是否指涉題文以外、玩家沒看過的內容。"""
    text = q.get("q") if isinstance(q, dict) else None
    if not isinstance(text, str):
        return False
    return bool(UNSEEN_REF.search(text)) and not INLINE_CONTENT.search(text)


def js_length(text):
    """字串長度，算法與 JS 的 String.length 相同（UTF-16 code unit；emoji 等補充平面字元算 2）。

    surrogatepass：模型輸出可能含落單的 surrogate，不可因此丟例外而讓整批題目失敗。
    """
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def describe_question_defect(q):
    """回傳單題缺陷原因字串；合法則回傳 None。

    規則與 validate_questions 的單題檢查一致，供逐題過濾與 merge 共用。
    """
    if not isinstance(q, dict):
        return "不是物件（dict）"

    for field in REQUIRED_QUESTION_FIELDS:
        if field not in q:
            return f"缺少必要欄位：{field}"

    if not isinstance(q["type"], str) or not q["type"].strip():
        return "type 必須是非空字串"
    if not isinstance(q["q"], str) or not q["q"].strip():
        return "q 必須是非空字串"
    if not isinstance(q["a"], str) or not q["a"].strip():
        return "a 必須是非空字串"
    if q["type"] not in ALLOWED_TYPES:
        return f"type 不在題型白名單：{q['type']}"
    if js_length(q["q"]) > MAX_QUESTION_LEN:
        return f"q 超過長度上限 {MAX_QUESTION_LEN} 字"
    if js_length(q["a"]) > MAX_OPTION_LEN:
        return f"a 超過長度上限 {MAX_OPTION_LEN} 字"

    opts = q["opts"]
    if not isinstance(opts, list) or len(opts) != 4:
        return "opts 必須是 4 個選項的陣列"
    if not all(isinstance(o, str) for o in opts):
        return "opts 必須全部為字串"
    if not all(o.strip() for o in opts):
        return "opts 不可有空白選項"
    if any(js_length(o) > MAX_OPTION_LEN for o in opts):
        return f"opts 有選項超過長度上限 {MAX_OPTION_LEN} 字"
    if len(set(opts)) != 4:
        return "opts 有重複選項，4 個選項必須互不相同"
    if q["a"] not in opts:
        return "正確答案 a 不在 opts 選項中"
    if refers_to_unseen_content(q):
        return f"題文引用了題文以外的內容：{q['q']}"
    if check_arithmetic_answer(q) is False:
        return f"純算式題答案錯誤：{q['q']} 的答案不是 {q['a']}"
    return None


def _format_question_validation_error(diff, idx, defect):
    """將 describe_question_defect 結果格式化為既有 validate_questions 錯誤訊息。"""
    if defect == "不是物件（dict）":
        return f"難度 {diff} 第 {idx} 題不是物件（dict）"
    if defect.startswith("缺少必要欄位："):
        field = defect.split("：", 1)[1]
        return f"難度 {diff} 第 {idx} 題缺少必要欄位：{field}"
    if defect in (
        "type 必須是非空字串",
        "q 必須是非空字串",
        "a 必須是非空字串",
        "opts 必須全部為字串",
    ):
        return f"難度 {diff} 第 {idx} 題的 {defect}"
    if defect == "opts 必須是 4 個選項的陣列":
        return f"難度 {diff} 第 {idx} 題的 opts 必須是 4 個選項的陣列"
    if defect == "opts 有重複選項，4 個選項必須互不相同":
        return f"難度 {diff} 第 {idx} 題的 opts 有重複選項，4 個選項必須互不相同"
    if defect == "正確答案 a 不在 opts 選項中":
        return f"難度 {diff} 第 {idx} 題的正確答案 a 不在 opts 選項中"
    return f"難度 {diff} 第 {idx} 題：{defect}"


def validate_questions(data):
    """驗證題庫結構是否符合 QB schema。

    通過回傳 True；任何不符合處 raise ValueError。
    """
    if not isinstance(data, dict):
        raise ValueError("題庫最外層必須是物件（dict）")

    for diff in DIFFICULTIES:
        if diff not in data:
            raise ValueError(f"題庫缺少必要難度欄位：{diff}")

        questions = data[diff]
        if not isinstance(questions, list):
            raise ValueError(f"難度 {diff} 的值必須是陣列（list）")

        if len(questions) < MIN_PER_DIFFICULTY:
            raise ValueError(
                f"難度 {diff} 題目數不足：需要至少 {MIN_PER_DIFFICULTY} 題，"
                f"實際 {len(questions)} 題"
            )

        for idx, q in enumerate(questions):
            defect = describe_question_defect(q)
            if defect:
                raise ValueError(_format_question_validation_error(diff, idx, defect))

    return True


def log_structured(level, msg, ctx):
    """輸出結構化 JSON log（對齊 CLAUDE.md Logging 格式）。"""
    print(
        json.dumps(
            {
                "level": level,
                "ts": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "msg": msg,
                "ctx": ctx,
            },
            ensure_ascii=False,
        ),
        file=sys.stderr,
    )


def filter_valid_generated_questions(data):
    """逐題驗證新生成題庫，排除無效題並回傳 (filtered, exclusions)。

    不強制每個難度達 MIN_PER_DIFFICULTY（那是 merge 後整批 validation 的責任）。
    exclusions 每筆為 {"difficulty", "index", "reason"}。
    最外層非 dict、或缺必要難度 key 時 raise ValueError
    （整份回應結構崩壞／schema 缺欄，無法部分接受；present 空陣列可接受）。
    """
    if not isinstance(data, dict):
        raise ValueError("題庫最外層必須是物件（dict）")

    filtered = {}
    exclusions = []
    for diff in DIFFICULTIES:
        # absent key ≠ present []：缺 key 視為 top-level schema 錯誤，直接拒絕。
        if diff not in data:
            raise ValueError(f"題庫缺少必要難度欄位：{diff}")
        raw = data[diff]
        if not isinstance(raw, list):
            exclusions.append(
                {
                    "difficulty": diff,
                    "index": -1,
                    "reason": f"難度 {diff} 的值必須是陣列（list）",
                }
            )
            filtered[diff] = []
            continue

        kept = []
        for idx, q in enumerate(raw):
            defect = describe_question_defect(q)
            if defect:
                exclusions.append(
                    {
                        "difficulty": diff,
                        "index": idx,
                        "reason": _format_question_validation_error(diff, idx, defect),
                    }
                )
                continue
            kept.append(q)
        filtered[diff] = kept
    return filtered, exclusions


def count_newly_added(existing, merged):
    """計算 merge 後實際新增題數（survived dedupe／quota／跨難度去重）。"""
    before = set()
    for diff in DIFFICULTIES:
        qs = existing.get(diff) if isinstance(existing.get(diff), list) else []
        for q in qs:
            if isinstance(q, dict) and isinstance(q.get("q"), str):
                key = normalize_question_text(q["q"])
                if key:
                    before.add(key)

    added = 0
    for diff in DIFFICULTIES:
        qs = merged.get(diff) if isinstance(merged.get(diff), list) else []
        for q in qs:
            if isinstance(q, dict) and isinstance(q.get("q"), str):
                key = normalize_question_text(q["q"])
                if key and key not in before:
                    before.add(key)
                    added += 1
    return added


def _check_by_program(q):
    """能用程式驗算的題目回傳 True / False；不適用回傳 None。

    逐一驗算每個選項：前端以字串完全相同計分，所以「星期日」與「星期天」、
    「68」與「68元」並列時等於有兩個正確答案，也算不通過。
    選項只差在空白或全半形（「A」與「Ａ」）時，任何題目都不通過。
    """
    if len({fold_text(o) for o in q["opts"]}) < len(q["opts"]):
        return False
    for check in (check_arithmetic_answer, check_weekday_answer):
        if check(q) is not None:
            return [o for o in q["opts"] if check({**q, "a": o})] == [q["a"]]
    return None


def verify_generated_answers(accepted, ask):
    """驗證新題答案，回傳只含通過題目的 {difficulty: [question, ...]}。

    抽查錯誤率超過 MAX_AUDIT_ERROR_RATE 時 raise ValueError；
    ask 的例外往外傳，未驗證的題目因此不會寫入題庫。
    """
    pending = [(diff, q, _check_by_program(q)) for diff in DIFFICULTIES for q in accepted[diff]]
    dropped = [(diff, q, "程式驗算不通過") for diff, q, ok in pending if ok is False]
    kept = [(diff, q, ok) for diff, q, ok in pending if ok is not False]

    def solve_round(entries, seed):
        """重解一輪；程式已驗算正確的題目不必再問模型。回傳 (通過, 不通過)。"""
        unsure = [q for _, q, ok in entries if ok is None]
        reasons = iter(resolve_questions(unsure, ask, seed))
        passed, failed = [], []
        for diff, q, ok in entries:
            reason = next(reasons) if ok is None else None
            if reason:
                failed.append((diff, q, reason))
            else:
                passed.append((diff, q, ok))
        return passed, failed

    kept, failed = solve_round(kept, seed=1)
    dropped += failed
    audited_count = len(kept)
    kept, audit_failed = solve_round(kept, seed=2)
    dropped += audit_failed

    ctx = {
        "generated_count": len(pending),
        "verified_count": len(kept),
        "dropped_count": len(dropped),
        "audited_count": audited_count,
        "audit_failed_count": len(audit_failed),
        "reasons": [
            {"difficulty": diff, "q": q["q"], "a": q["a"], "reason": reason}
            for diff, q, reason in dropped
        ],
    }
    if len(audit_failed) > audited_count * MAX_AUDIT_ERROR_RATE:
        log_structured("error", "新題抽查錯誤率超過上限，整批不入庫", ctx)
        raise ValueError(
            f"新題抽查錯誤率超過上限 {MAX_AUDIT_ERROR_RATE:.0%}："
            f"{audited_count} 題中有 {len(audit_failed)} 題不通過"
        )
    log_structured("warn" if dropped else "info", "新題答案把關完成", ctx)

    verified = {diff: [] for diff in DIFFICULTIES}
    for diff, q, _ in kept:
        verified[diff].append(q)
    return verified


def process_generated_questions(existing, new_data, ask):
    """部分接受新題 → 答案把關 → merge → 以實際新增數做門檻檢查 → 嚴格整批驗證。

    ask(prompt) 用來重解題目並回傳已解析的 JSON；刻意必填，避免漏接把關。
    回傳 (merged, accepted_count)；accepted_count 為 merge 後實際新增題數。
    實際新增低於 MIN_VALID_NEW_QUESTIONS、或 merge 後整批不合法時 raise ValueError。
    被排除題目會以結構化 warn log 記錄數量與原因；門檻失敗會 emit error log。
    """
    accepted, exclusions = filter_valid_generated_questions(new_data)
    schema_valid_count = sum(len(accepted[d]) for d in DIFFICULTIES)

    if exclusions:
        log_structured(
            "warn",
            "排除無效的新生成題目",
            {
                "excluded_count": len(exclusions),
                "accepted_count": schema_valid_count,
                "reasons": [
                    {
                        "difficulty": e["difficulty"],
                        "index": e["index"],
                        "reason": e["reason"],
                    }
                    for e in exclusions
                ],
            },
        )

    merged = merge_question_banks(existing, verify_generated_answers(accepted, ask))
    accepted_count = count_newly_added(existing, merged)

    if accepted_count < MIN_VALID_NEW_QUESTIONS:
        log_structured(
            "error",
            "有效新題數低於最低有效題數門檻",
            {
                "accepted_count": accepted_count,
                "required_count": MIN_VALID_NEW_QUESTIONS,
                "excluded_count": len(exclusions),
                "schema_valid_count": schema_valid_count,
            },
        )
        raise ValueError(
            f"有效新題數低於最低有效題數門檻：需要至少 {MIN_VALID_NEW_QUESTIONS} 題，"
            f"實際 {accepted_count} 題（已排除 {len(exclusions)} 題）"
        )

    validate_questions(merged)
    return merged, accepted_count


# NFKC 折疊後仍殘留的 CJK 標點 → ASCII 對映。NFKC 已處理全形英數與
# ？＝！～（）：；，等 fullwidth forms；這裡補上頓號、句號、引號、破折號等
# 不屬於 fullwidth forms 的標點，讓標點變體改寫的同一題能互相碰撞。
_PUNCT_TRANS = str.maketrans({
    "、": ",",
    "。": ".",
    "「": '"',
    "」": '"',
    "『": '"',
    "』": '"',
    "−": "-",
    "–": "-",
    "—": "-",
    "‧": ".",
    "・": ".",
})


def normalize_question_text(text):
    """題目文字的去重 key：去空白 → NFKC 折疊全半形 → 統一 CJK 標點。

    讓「1＋1＝？」與「1+1=?」、「甲、乙」與「甲，乙」視為同一題。
    """
    collapsed = "".join(str(text).split())
    folded = unicodedata.normalize("NFKC", collapsed)
    return folded.translate(_PUNCT_TRANS)


def compute_type_counts(bank):
    """統計題庫各難度、各題型的題數：{difficulty: {type: count}}。

    容忍缺難度、非 list、非 dict 題目等髒資料（一律略過），
    供 merge 配額判斷、rebalance 與 build_prompt 共用。
    """
    counts = {}
    for diff in DIFFICULTIES:
        qs = bank.get(diff) if isinstance(bank.get(diff), list) else []
        per_type = {}
        for q in qs:
            qtype = q.get("type") if isinstance(q, dict) else None
            if isinstance(qtype, str) and qtype.strip():
                per_type[qtype] = per_type.get(qtype, 0) + 1
        counts[diff] = per_type
    return counts


def load_existing_bank(path):
    """讀取既有題庫。檔案不存在時回傳空題庫；讀取或解析失敗時中止以防覆寫資料。"""
    if not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"無法讀取既有題庫，為避免覆寫資料已中止：{exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("既有題庫結構不符，為避免覆寫資料已中止")
    return data


def _is_mergeable_question(q):
    """merge 用的單題健全性檢查（與 validate_questions 的單題規則一致）。"""
    return describe_question_defect(q) is None


def merge_question_banks(existing, new):
    """合併既有題庫與新題庫。

    規則：
    - 以 normalize_question_text(q) 為 key「跨難度」去重：同一題文只保留
      在較難的難度（依 DIFFICULTIES 順序，先處理者優先）；同難度內
      既有題目優先保留。
    - 新題附加在既有題目之後；新題的題型在該難度已達 TYPE_CAP 時跳過
      （既有題目不受配額影響）。
    - 每難度超過 MAX_PER_DIFFICULTY 時，淘汰最舊（最前面）的題目。
    """
    merged = {}
    seen = set()  # 跨難度共用的去重集合
    for diff in DIFFICULTIES:
        old_qs = existing.get(diff) if isinstance(existing.get(diff), list) else []
        new_qs = new.get(diff) if isinstance(new.get(diff), list) else []
        combined = []
        type_counts = {}
        for q, is_new in [(q, False) for q in old_qs] + [(q, True) for q in new_qs]:
            if not _is_mergeable_question(q):
                continue
            key = normalize_question_text(q["q"])
            if not key or key in seen:
                continue
            qtype = q["type"]
            if is_new and type_counts.get(qtype, 0) >= TYPE_CAP:
                continue
            seen.add(key)
            type_counts[qtype] = type_counts.get(qtype, 0) + 1
            combined.append(q)
        merged[diff] = combined[-MAX_PER_DIFFICULTY:]
    return merged


# 這裡刻意不設 thinking 與輸出 token 上限，與即時出題路徑（api/questions.js）的差異是有意的。
def call_gemini(api_key, prompt):
    """以指定 prompt 呼叫 Gemini API，回傳文字內容。

    週題庫與難度評估（eval/run_generation.py）共用，評估量到的才是正式設定。

    使用官方支援的 google-genai（`google.genai`）SDK。
    依規格使用回傳路徑 response.candidates[0].content.parts[0].text，
    與舊 SDK 的解析契約保持一致；不依賴 response.text 捷徑。
    """
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)
    response = client.models.generate_content(
        model=MODEL_NAME,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
        ),
    )

    try:
        return response.candidates[0].content.parts[0].text
    except (AttributeError, IndexError, KeyError, TypeError) as exc:
        # TypeError：新 SDK 在 candidates 為 None 時下標會觸發（舊 SDK 多為空列表）。
        raise ValueError(f"無法從 Gemini 回應取得內容：{exc}") from exc


def main():
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        log_structured("error", "未設定環境變數 GEMINI_API_KEY", {})
        sys.exit(1)

    try:
        existing = load_existing_bank(OUTPUT_PATH)

        def ask(prompt):
            return parse_response_text(call_gemini(api_key, prompt))

        new_data = ask(build_prompt(compute_type_counts(existing)))
        # 逐題部分接受：無效題排除並記錄；低於門檻或 merge 後不合法則失敗，不寫檔。
        merged, accepted_count = process_generated_questions(existing, new_data, ask)
    except Exception as exc:  # noqa: BLE001 - 任何失敗都需明確中止
        log_structured(
            "error",
            "題庫產生失敗，不更新 questions.json",
            {"errorName": type(exc).__name__, "error": str(exc)},
        )
        sys.exit(1)

    try:
        with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
            f.write("\n")
    except OSError as exc:
        log_structured(
            "error",
            "寫入 questions.json 失敗",
            {"errorName": type(exc).__name__, "error": str(exc)},
        )
        sys.exit(1)

    total = sum(len(merged[d]) for d in DIFFICULTIES)
    print(
        f"已成功更新 questions.json：本次接受有效新題 {accepted_count} 題，"
        f"合併後共 {total} 題。"
    )


if __name__ == "__main__":
    main()
