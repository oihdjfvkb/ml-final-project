"""為既有設定規格補充用途，供模型理解欄位。"""

from copy import deepcopy
from keywords import SINGLE_TABLE_FEATURES, STATISTIC_DESCRIPTIONS, STATISTICS_DESCRIPTION


def describe_keywords(schema):
    schema = deepcopy(schema)
    schema['description'] = 'Google 試算表設定。只使用目前模式支援的欄位。'
    properties = schema['properties']
    descriptions = {
        'mode': '運作模式：quick 單表建置；sync 分表填寫與回收；submit 為舊版分表設定。',
        'title': '試算表名稱。',
        'columns': '試算表欄位，順序決定欄位排列。',
        'rows': '初始資料列，依 columns 順序排列；未提供資料時使用空陣列。',
        'statistics': STATISTICS_DESCRIPTION,
        'statisticsPlacement': SINGLE_TABLE_FEATURES['statisticsPlacement'],
        'inputBlocks': SINGLE_TABLE_FEATURES['inputBlocks'],
        'autoSort': SINGLE_TABLE_FEATURES['autoSort'],
        'workflow': '分表、送出及回寫設定；quick 不使用此項。',
    }
    for key, description in descriptions.items():
        properties[key]['description'] = description
    column = properties['columns']['items']['properties']
    for key, description in {
        'id': '欄位英文識別碼，供統計和工作流程引用。',
        'label': '表格顯示的欄位名稱。',
        'options': '使用者明確要求或核准的下拉選項；一般自由輸入欄位省略。',
        'dropdownRows': '只適用於有 options 的欄位。data 只套已有資料列，沒有資料列時不套；sheet 套目前整欄（不含標題）。未指定時單表預設 sheet，分表模式預設 data。',
        'date': SINGLE_TABLE_FEATURES['date'] + '設 true 啟用，不可與 options、integer 併用。',
        'timeFrom': SINGLE_TABLE_FEATURES['timeFrom'],
        'calculation': '同列通用運算：op 支援 add/subtract/multiply/divide/percent（比值顯示百分比）、eq/ne/gt/gte/lt/lte、if（三參數條件/成立/不成立）、abs、round（數值/小數位）、min/max、and/or/not。args 每項為 column 欄位 ID 或 value 常數，只能引用前面欄位，可串接衍生欄。來源空白時留空；錯誤預設留空，onError=zero 可改為零。兩模式可用，運算欄不可手動填寫或用作分配配對欄。',
        'integer': '限制輸入整數的最小值與最大值，例如 [0, 100]。',
    }.items():
        if key in column:
            column[key]['description'] = description
    statistic = properties['statistics']['items']['properties']
    for key, description in {
        'label': '顯示的統計名稱。',
        'type': '\n'.join(f'{name}：{description}' for name, description in STATISTIC_DESCRIPTIONS.items()),
        'column': 'average 或 sum 要計算的來源欄位 ID。',
        'minuend': 'difference 的被減數：前面未分組的統計名稱。',
        'subtrahend': 'difference 的減數：前面未分組的統計名稱。',
        'groupBy': '依指定欄位 ID 分組，使用該欄下拉選項與初始資料中的非空白值。沒有分組需求時省略。',
        'filters': '等值篩選條件，可與分組合用。多個條件需同時成立，無篩選條件用空陣列。',
        'capacity': 'remaining 和 capacity 使用的總名額，必須是非負整數。capacity 類型不分組，filters 為空。',
    }.items():
        statistic[key]['description'] = description
    filters = statistic['filters']['items']['properties']
    filters['column']['description'] = '要篩選的欄位 ID。'
    filters['equals']['description'] = '該欄位必須等於的值。分表送出狀態是「已送出」或「未送出」文字。'
    workflow = properties['workflow']['properties']
    for key, description in {
        'assigneeColumn': '分表負責人電子郵件所在的欄位 ID。',
        'keys': '識別並配對資料列的欄位 ID，必要時使用多個欄位。',
        'editColumns': '分表中允許填寫或編輯的欄位 ID。',
        'required': '送出前必須填寫的欄位 ID，須屬於 editColumns。',
        'statusColumn': '由系統記錄送出狀態的欄位 ID。',
        'categoryColumn': '依類別分組時使用的欄位 ID。',
        'submissionActor': '相容舊設定。新任務改用 allowAssigneeSubmit 與 allowOwnerSubmit。',
        'allowAssigneeSubmit': '填寫者能否從分表自行送出。未指定時預設 false，舊設定 submissionActor 為 assignee 時預設 true。',
        'allowOwnerSubmit': '承辦人能否從總表送出並回寫。未指定時預設 true。停用時不變更填寫者自行送出的設定。',
        'minutes': '僅在選用定時同步時填寫，可選 5、10、15 或 30 分鐘，由承辦人從總表「管理」啟用。',
        'invitation': '建表前已核准的分表邀請主旨及共用內文。submit 與 sync 的逐封及批次寄送均使用此設定。承辦人在管理頁核對預覽後確認寄出。',
    }.items():
        workflow[key]['description'] = description
    invitation = workflow['invitation']['properties']
    for key, description in {
        'subject': '邀請信主旨範本。寄送時程式會加上表格名稱，不需在文案中重複加入；不附內部任務識別碼。可用 {{收件人信箱}}、{{表格名稱}}、{{欄位:欄名}}。欄名須完全符合固定資料欄的 label。',
        'body': '邀請信內文範本。可用主旨的變數、{{分表連結}} 和 {{清單:欄名｜欄名}}。清單依各收件人的分配資料逐列顯示，欄名須符合固定資料欄的 label。',
        'itemColumns': '信末附上的負責項目欄位 ID。信件內文含清單變數時不另附此清單。',
        'recipientOverrides': '建表前已核准的個別邀請信。依分表收件人信箱套用，只提供要替換的主旨或內文。',
    }.items():
        invitation[key]['description'] = description
    for key, description in {
        'recipient': '對應分表名單中的收件人信箱，一個信箱只可有一筆個別文案。',
        'subject': '此收件人的完整主旨文案。寄送時同樣會加上表格名稱，不附內部任務識別碼。省略時沿用共用主旨。',
        'body': '此收件人的完整內文。省略時沿用共用內文。',
    }.items():
        invitation['recipientOverrides']['items']['properties'][key]['description'] = description
    return schema
