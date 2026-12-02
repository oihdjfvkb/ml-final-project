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
    "依規格描述組合欄位、統計及版面以滿足需求；同一來源可以用於多個衍生結果。"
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
STATISTIC_DESCRIPTIONS = {
    "count": "計算資料列筆數；沒有條件及分組時，計算第一欄非空白筆數。",
    "average": "指定 column 計算數值平均，無可算數值時顯示尚無資料。",
    "sum": "指定 column 加總數值，可含小數，空白及文字不計，沒有符合的數值時為 0。",
    "difference": "用 minuend 和 subtrahend 引用前面兩個未分組統計的名稱並相減，可得負數。",
    "remaining": "用 capacity 減符合條件的筆數，最少為 0。",
    "capacity": "單獨顯示固定總名額 capacity，不可分組或篩選。",
}
STATISTICS_DESCRIPTION = (
    "count、average、sum 和 remaining 可用 groupBy 依一欄分組，"
    "分組值取自下拉選項與初始資料，建表後不自動新增組別。"
    "filters 可同時比對不同欄位的等值條件，全部符合才納入。"
    "尚無不重複計數或逐列累積統計。"
)
SINGLE_TABLE_FEATURES = {
    "timeFrom": "欄位可用 timeFrom 組合時分。hour 必填欄位 ID，minute 可選欄位 ID；period 可選時段欄位 ID，搭配 periodOffsets 將使用者確認的時段對應 0 或 12 小時。沒有時段時採 24 小時制。有時段時輸入 1~12 時並以 12 取餘數再加偏移。輸出 hh:mm 文字，來源空白或無效時不產生結果。兩種模式皆可組合；分表計算欄不可列入手動編輯、配對鍵、負責人、類別或狀態欄。",
    "date": "有效日期驗證，格式 yyyy-mm-dd；初始日期值須留空，建表後填寫。日期選擇介面依裝置與操作方式而異。",
    "autoSort": "依欄位整列自動排序；指定 column、ascending（true 升冪、false 降冪）與 waitFor（排序前須填完的其他欄位，可空）。使用者編輯後可能短暫延遲，日期排序須使用有效日期。",
    "inputBlocks": "單表可在資料分頁明細上方放 1～3 個輸入區塊。每個區塊指定 label、fields（依輸入順序列欄位 ID）、required（fields 中的必填 ID，無則空陣列）、action=append（勾選送出後新增一筆明細）。可組合下拉、整數、日期、時間計算與統計；時間計算輸出不要放進 fields。",
    "statisticsPlacement": "設為 top，將統計放在「資料」分頁上方、明細放在下方。省略時使用獨立統計分頁。",
}
STATISTIC = object_spec({
    "label": TEXT,
    "type": {"enum": list(STATISTIC_DESCRIPTIONS)},
    "minuend": TEXT,
    "subtrahend": TEXT,
    "column": COLUMN_ID,
    "groupBy": COLUMN_ID,
    "filters": array_spec(FILTER, maxItems=8),
    "capacity": {"type": "integer", "minimum": 0},
}, ("label", "type", "filters"), allOf=[
    when_value("type", "average", {"required": ["column"]}),
    when_value("type", "sum", {"required": ["column"]}),
    when_value("type", "difference", {
        "required": ["minuend", "subtrahend"],
        "properties": {"filters": {"maxItems": 0}},
        "not": {"anyOf": [{"required": ["groupBy"]}, {"required": ["column"]}, {"required": ["capacity"]}]},
    }),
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
    "allowAssigneeSubmit": {"type": "boolean"},
    "allowOwnerSubmit": {"type": "boolean"},
    "minutes": {"enum": [5, 10, 15, 30]},
    "accessWindows": ACCESS_WINDOW_SCHEMA,
    "invitation": INVITATION,
}, ("assigneeColumn", "keys", "editColumns", "required", "statusColumn", "allowAssigneeSubmit", "allowOwnerSubmit"))
CALCULATION = object_spec({
    "op": {"enum": ["add", "subtract", "multiply", "divide", "percent", "eq", "ne", "gt", "gte", "lt", "lte", "if", "abs", "round", "min", "max", "and", "or", "not"]},
    "args": array_spec({"oneOf": [object_spec({"column": COLUMN_ID}, ("column",)), object_spec({"value": {"type": ["string", "number", "boolean"]}}, ("value",))]}, minItems=1, maxItems=8),
    "onError": {"enum": ["blank", "zero"]},
}, ("op", "args"))
COLUMN = object_spec({
    "calculation": CALCULATION,
    "id": COLUMN_ID,
    "label": {**TEXT, "minLength": 1},
    "options": array_spec({**TEXT, "minLength": 1}, minItems=1, maxItems=50, uniqueItems=True),
    "integer": array_spec({"type": "integer"}, minItems=2, maxItems=2),
    "date": {"type": "boolean", "const": True},
    "timeFrom": object_spec({
        "hour": COLUMN_ID, "minute": COLUMN_ID, "period": COLUMN_ID,
        "periodOffsets": {"type": "object", "minProperties": 1, "additionalProperties": {"enum": [0, 12]}},
    }, ("hour",), dependentRequired={"period": ["periodOffsets"], "periodOffsets": ["period"]}),
    "dropdownRows": {"type": "string", "enum": ["data", "sheet"]},
}, ("id", "label"), **{
    "not": {"anyOf": [{"required": ["options", "integer"]}, {"required": ["date", "options"]}, {"required": ["date", "integer"]}]},
    "dependentRequired": {"dropdownRows": ["options"]},
})
KEYWORD_TABLE = object_spec({
    "mode": {"enum": ["quick", "submit", "sync"]},
    "title": {**TEXT, "minLength": 1},
    "columns": array_spec(COLUMN, minItems=1, maxItems=40),
    "rows": array_spec(array_spec(SCALAR), maxItems=300),
    "statistics": array_spec(STATISTIC, maxItems=30),
    "statisticsPlacement": {"type": "string", "const": "top"},
    "autoSort": object_spec({"column": COLUMN_ID, "ascending": {"type": "boolean"}, "waitFor": COLUMN_IDS}, ("column", "ascending", "waitFor")),
    "inputBlocks": array_spec(object_spec({
        "label": {**TEXT, "minLength": 1, "maxLength": 80},
        "fields": {**COLUMN_IDS, "minItems": 1},
        "required": COLUMN_IDS,
        "action": {"const": "append"},
    }, ("label", "fields", "required", "action")), minItems=1, maxItems=3),
    "workflow": WORKFLOW,
}, ("mode", "title", "columns", "rows"), allOf=[
    when_value("mode", "quick", {"not": {"required": ["workflow"]}}),
    when_value("mode", "submit", {"required": ["workflow"], "properties": {
        "workflow": {"not": {"required": ["minutes"]}},
    }}),
    when_value("mode", "sync", {"required": ["workflow"]}),
])


def submission_permissions(workflow):
    if any(type(workflow.get(key)) is not bool for key in ("allowAssigneeSubmit", "allowOwnerSubmit")):
        raise ValueError("分表設定格式已不支援，請重新建立任務並確認送出權限。")
    return (
        workflow["allowAssigneeSubmit"],
        workflow["allowOwnerSubmit"],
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
    if "statisticsPlacement" in config and config["mode"] != "quick":
        raise ValueError("同頁上方統計僅支援單表")
    if 'autoSort' in config:
        sort = config['autoSort']
        if config['mode'] != 'quick' or sort['column'] not in ids or set(sort['waitFor']) - ids:
            raise ValueError('自動排序僅支援單表，並須引用存在的欄位')
    labels = {column["label"] for column in config["columns"]}
    if len(ids) != len(config["columns"]) or len(labels) != len(config["columns"]):
        raise ValueError("欄位 ID 和名稱不得重複")
    if any(len(row) != len(ids) for row in config["rows"]):
        raise ValueError("資料列的值數量與欄位數不符")
    for index, column in enumerate(config['columns']):
        if 'calculation' in column:
            calc = column['calculation']; args = calc['args']; op = calc['op']
            expected = 3 if op == 'if' else 1 if op in ('abs', 'not') else 2
            if (len(args) != expected and op not in ('min', 'max', 'and', 'or')) or (op in ('min', 'max', 'and', 'or') and len(args) < 2):
                raise ValueError('運算參數數量不符')
            prior = {c['id'] for c in config['columns'][:index]}
            if any(a.get('column') not in prior for a in args if 'column' in a):
                raise ValueError('運算只能引用前面已定義的欄位，避免循環或不存在的來源')
            if any(k in column for k in ('timeFrom', 'date', 'options', 'integer')) or any(row[index] not in (None, '') for row in config['rows']):
                raise ValueError('運算欄不可混用驗證，初始值請留空')
        if 'timeFrom' in column:
            source = column['timeFrom']
            references = [source[key] for key in ('hour', 'minute', 'period') if key in source]
            by_id = {item['id']: item for item in config['columns']}
            if (any(key not in ids or key == column['id'] or 'timeFrom' in by_id[key] or 'calculation' in by_id[key] for key in references)
                    or any(key in column for key in ('date', 'options', 'integer'))):
                raise ValueError('組合時間須引用原始輸入欄且不可混用其他驗證')
            if any(row[index] is not None and row[index] != '' for row in config['rows']):
                raise ValueError('組合時間欄由公式計算，初始值請留空')
        if column.get('date'):
            if config['mode'] != 'quick':
                raise ValueError('日期欄驗證目前僅支援單表')
            if any(row[index] is not None and row[index] != '' for row in config['rows']):
                raise ValueError('日期欄目前請在建表後填寫')

    def check_reference(path, values):
        unknown = set(values) - ids
        if unknown:
            raise ValueError(f"{path} 引用了不存在的欄位 {sorted(unknown)}")

    if "inputBlocks" in config:
        if config["mode"] != "quick":
            raise ValueError("輸入區塊目前僅支援單表")
        calculated = {column["id"] for column in config["columns"] if "timeFrom" in column or "calculation" in column}
        for block in config["inputBlocks"]:
            if not block["label"].strip() or set(block["fields"]) - (ids - calculated):
                raise ValueError("輸入區塊須有名稱，且只能引用原始欄位")
            if set(block["required"]) - set(block["fields"]):
                raise ValueError("必填欄位須在輸入區塊內")

    flow = config.get("workflow", {})
    computed = {column["id"] for column in config["columns"] if "timeFrom" in column or "calculation" in column}
    if computed.intersection([flow.get("assigneeColumn"), flow.get("statusColumn"), flow.get("categoryColumn"), *flow.get("keys", []), *flow.get("editColumns", [])]):
        raise ValueError("組合時間欄不能用於分配、配對、類別、狀態或手動填寫")
    for key in ("assigneeColumn", "statusColumn", "categoryColumn"):
        if key in flow:
            check_reference(f"workflow.{key}", [flow[key]])
    for key in ("keys", "editColumns", "required"):
        check_reference(f"workflow.{key}", flow.get(key, []))
    if set(flow.get("required", [])) - set(flow.get("editColumns", [])):
        raise ValueError("workflow.required 必須屬於 editColumns")
    check_reference("invitation.itemColumns", flow.get("invitation", {}).get("itemColumns", []))
    prior_statistics = {}
    for index, stat in enumerate(config.get("statistics", [])):
        if stat["label"] in prior_statistics:
            raise ValueError("統計名稱不可重複")
        if stat["type"] == "difference":
            for key in ("minuend", "subtrahend"):
                source = prior_statistics.get(stat[key])
                if source is None or "groupBy" in source:
                    raise ValueError("相減來源須為前面未分組的統計名稱")
        prior_statistics[stat["label"]] = stat
        for key in ("column", "groupBy"):
            if key in stat:
                check_reference(f"statistics[{index}].{key}", [stat[key]])
        for filter_index, item in enumerate(stat["filters"]):
            check_reference(f"statistics[{index}].filters[{filter_index}].column", [item["column"]])
