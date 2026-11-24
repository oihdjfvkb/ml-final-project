"""Python keyword table and validation for the three spreadsheet modes."""

from jsonschema import Draft202012Validator

SYSTEM = (
    "你是試算表設定助手，依照輸出規格與使用者描述產生完整 JSON。"
    "quick 是單表，sync 是分表填寫與回收，可選擇定時同步。submit 為舊版分表設定。"
    "submit 與 sync 支援承辦人在管理頁確認後批次寄出分表邀請，沿用 workflow.invitation，沒有額外設定鍵。"
    "分表模式分別使用 workflow.allowAssigneeSubmit 與 workflow.allowOwnerSubmit 表達已確認的送出權限。"
    "預設由承辦人送出。只變更使用者指定的權限，兩項都可停用。"
    "沿用使用者提到的欄名，為欄位建立英文 ID。沒有提供資料列時，rows 使用空陣列。"
    "欄位預設可直接輸入。只有使用者要求或確認採用下拉選單和選項時，才在 columns 設定 options。"
    "欄名與範例資料都不等於下拉選項。integer 是整數上下界陣列。"
    "筆數、平均和剩餘名額可用 groupBy 依一個欄位分組。filters 的等值條件須全部符合。"
    "若篩選正式送出狀態，比對「已送出」或「未送出」文字。選填功能只有使用者要求時才加入。"
)


def object_spec(properties, required=(), **rules):
    return {"type": "object", "properties": properties, "required": list(required),
            "additionalProperties": False, **rules}


def array_spec(items, **limits):
    return {"type": "array", "items": items, **limits}


def when_value(key, value, rules):
    return {"if": {"properties": {key: {"const": value}}, "required": [key]}, "then": rules}


TEXT = {"type": "string"}
COLUMN_ID = {"type": "string", "pattern": "^[a-z][a-z0-9_]*$"}
SCALAR = {"type": ["string", "number", "boolean", "null"]}
COLUMN_IDS = array_spec(COLUMN_ID, uniqueItems=True)
FILTER = object_spec({"column": COLUMN_ID, "equals": SCALAR}, ("column", "equals"))
STATISTIC = object_spec({
    "label": TEXT,
    "type": {"enum": ["count", "average", "remaining", "capacity"]},
    "column": COLUMN_ID,
    "groupBy": COLUMN_ID,
    "filters": array_spec(FILTER, maxItems=8),
    "capacity": {"type": "integer", "minimum": 0},
}, ("label", "type", "filters"), allOf=[
    when_value("type", "average", {"required": ["column"]}),
    when_value("type", "remaining", {"required": ["capacity"]}),
    when_value("type", "capacity", {
        "required": ["capacity"],
        "properties": {"filters": {"maxItems": 0}},
        "not": {"anyOf": [{"required": ["groupBy"]}, {"required": ["column"]}]},
    }),
])
INVITATION_OVERRIDE = object_spec({
    "recipient": {"type": "string", "minLength": 1},
    "subject": {"type": "string", "minLength": 1, "maxLength": 120},
    "body": {"type": "string", "minLength": 1, "maxLength": 3500},
}, ("recipient",), anyOf=[{"required": ["subject"]}, {"required": ["body"]}])
INVITATION_OVERRIDES = array_spec(INVITATION_OVERRIDE, maxItems=12)
INVITATION = object_spec({
    "subject": TEXT, "body": TEXT, "itemColumns": {**COLUMN_IDS, "minItems": 1},
    "recipientOverrides": INVITATION_OVERRIDES,
}, ("subject", "body"))
ACCESS_WINDOW_TIME = {"type": "string",
                      "description": "格式 YYYY-MM-DDTHH:mm±HH:mm，不含秒，例如 2026-12-04T17:00+08:00。",
                      "pattern": r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[+-](?:[01]\d|2[0-3]):[0-5]\d$"}
ACCESS_WINDOW_SCHEMA = object_spec({
    action: object_spec({"start": ACCESS_WINDOW_TIME, "end": ACCESS_WINDOW_TIME})
    for action in ("edit", "submit")
})
WORKFLOW = object_spec({
    "assigneeColumn": COLUMN_ID,
    "keys": {**COLUMN_IDS, "minItems": 1},
    "editColumns": {**COLUMN_IDS, "minItems": 1},
    "required": COLUMN_IDS,
    "statusColumn": COLUMN_ID,
    "categoryColumn": COLUMN_ID,
    "submissionActor": {"type": "string", "enum": ["owner", "assignee"]},
    "allowAssigneeSubmit": {"type": "boolean"},
    "allowOwnerSubmit": {"type": "boolean"},
    "minutes": {"enum": [5, 10, 15, 30]},
    "accessWindows": ACCESS_WINDOW_SCHEMA,
    "invitation": INVITATION,
}, ("assigneeColumn", "keys", "editColumns", "required", "statusColumn"))
COLUMN = object_spec({
    "id": COLUMN_ID,
    "label": {**TEXT, "minLength": 1},
    "options": array_spec({**TEXT, "minLength": 1}, minItems=1, maxItems=50, uniqueItems=True),
    "integer": array_spec({"type": "integer"}, minItems=2, maxItems=2),
    "dropdownRows": {"type": "string", "enum": ["data", "sheet"]},
}, ("id", "label"), **{
    "not": {"required": ["options", "integer"]},
    "dependentRequired": {"dropdownRows": ["options"]},
})
KEYWORD_TABLE = object_spec({
    "mode": {"enum": ["quick", "submit", "sync"]},
    "title": {**TEXT, "minLength": 1},
    "columns": array_spec(COLUMN, minItems=1, maxItems=40),
    "rows": array_spec(array_spec(SCALAR), maxItems=300),
    "statistics": array_spec(STATISTIC, maxItems=30),
    "workflow": WORKFLOW,
}, ("mode", "title", "columns", "rows"), allOf=[
    when_value("mode", "quick", {"not": {"required": ["workflow"]}}),
    when_value("mode", "submit", {"required": ["workflow"], "properties": {
        "workflow": {"not": {"required": ["minutes"]}},
    }}),
    when_value("mode", "sync", {"required": ["workflow"]}),
])


def submission_permissions(workflow):
    return (
        workflow.get("allowAssigneeSubmit", workflow.get("submissionActor") == "assignee"),
        workflow.get("allowOwnerSubmit", True),
    )


def validate_keywords(config):
    """Reject unknown keys, invalid values, and references to undeclared columns."""
    errors = list(Draft202012Validator(KEYWORD_TABLE).iter_errors(config))
    if errors:
        details = []
        for error in errors:
            path = error.json_path
            if error.validator == "required":
                missing = [key for key in error.validator_value if key not in error.instance]
                details.extend(f"{path}.{key} 是必填欄位" for key in missing)
            elif error.validator == "not" and "required" in error.validator_value:
                names = [f"{path}.{key}" for key in error.validator_value["required"]]
                details.append(f"{'、'.join(names)} 不得同時出現或不得用於目前模式")
            else:
                details.append(f"{path}：{error.message}")
        raise ValueError("\n".join(dict.fromkeys(details)))
    ids = {column["id"] for column in config["columns"]}
    labels = {column["label"] for column in config["columns"]}
    if len(ids) != len(config["columns"]) or len(labels) != len(config["columns"]):
        raise ValueError("欄位 ID 和名稱不得重複")
    if any(len(row) != len(ids) for row in config["rows"]):
        raise ValueError("資料列的值數量與欄位數不符")

    def check_reference(path, values):
        unknown = set(values) - ids
        if unknown:
            raise ValueError(f"{path} 引用了不存在的欄位 {sorted(unknown)}")

    flow = config.get("workflow", {})
    for key in ("assigneeColumn", "statusColumn", "categoryColumn"):
        if key in flow:
            check_reference(f"workflow.{key}", [flow[key]])
    for key in ("keys", "editColumns", "required"):
        check_reference(f"workflow.{key}", flow.get(key, []))
    if set(flow.get("required", [])) - set(flow.get("editColumns", [])):
        raise ValueError("workflow.required 必須屬於 editColumns")
    check_reference("invitation.itemColumns", flow.get("invitation", {}).get("itemColumns", []))
    for index, stat in enumerate(config.get("statistics", [])):
        for key in ("column", "groupBy"):
            if key in stat:
                check_reference(f"statistics[{index}].{key}", [stat[key]])
        for filter_index, item in enumerate(stat["filters"]):
            check_reference(f"statistics[{index}].filters[{filter_index}].column", [item["column"]])
