"""為既有設定規格補充用途，供模型理解欄位。"""

from copy import deepcopy


def describe_keywords(schema):
    schema = deepcopy(schema)
    schema['description'] = 'Google 試算表設定。只使用目前模式支援的欄位。'
    properties = schema['properties']
    descriptions = {
        'mode': '運作模式：quick 建立單表；submit 分表送出後鎖定並回寫；sync 定時回寫。',
        'title': '試算表名稱。',
        'columns': '試算表欄位，順序決定欄位排列。',
        'rows': '初始資料列，依 columns 順序排列；未提供資料時使用空陣列。',
        'statistics': '需要產生的統計項目。',
        'workflow': '分表、送出及回寫設定；quick 不使用此項。',
    }
    for key, description in descriptions.items():
        properties[key]['description'] = description
    column = properties['columns']['items']['properties']
    for key, description in {
        'id': '欄位英文識別碼，供統計和工作流程引用。',
        'label': '表格顯示的欄位名稱。',
        'options': '使用者明確要求的下拉選項；一般自由輸入欄位省略。',
        'dropdownRows': '只適用於有 options 的欄位。data 只套已有資料列，沒有資料列時不套；sheet 套目前整欄（不含標題）。未指定時單表預設 sheet，分表模式預設 data。',
        'integer': '限制輸入整數的最小值與最大值，例如 [0, 100]。',
    }.items():
        if key in column:
            column[key]['description'] = description
    statistic = properties['statistics']['items']['properties']
    for key, description in {
        'label': '顯示的統計名稱。',
        'type': 'count 計算資料筆數；average 計算欄位平均；remaining 計算剩餘名額；capacity 獨立顯示固定總名額。',
        'column': 'average 要計算平均的來源欄位 ID。',
        'groupBy': '依指定欄位 ID 分組統計，沒有分組需求時省略。',
        'filters': '篩選條件；多個條件需同時成立，無篩選條件用空陣列。',
        'capacity': 'remaining 和 capacity 使用的總名額，必須是非負整數。capacity 類型不分組，filters 為空。',
    }.items():
        statistic[key]['description'] = description
    filters = statistic['filters']['items']['properties']
    filters['column']['description'] = '要篩選的欄位 ID。'
    filters['equals']['description'] = '該欄位必須等於的值。'
    workflow = properties['workflow']['properties']
    for key, description in {
        'assigneeColumn': '分表負責人電子郵件所在的欄位 ID。',
        'keys': '識別並配對資料列的欄位 ID，必要時使用多個欄位。',
        'editColumns': '分表中允許填寫或編輯的欄位 ID。',
        'required': '送出前必須填寫的欄位 ID，須屬於 editColumns。',
        'statusColumn': '由系統記錄送出狀態的欄位 ID。',
        'categoryColumn': '依類別分組時使用的欄位 ID。',
        'submissionActor': 'owner 為總表承辦人代送（預設）；assignee 為填寫者從分表提出整份送出，由背景程式處理。',
        'minutes': 'sync 定時回寫的間隔分鐘數。',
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


def keyword_guide(schema):
    lines = []

    def visit(node, path):
        if 'description' in node:
            lines.append(f'{path}：{node["description"]}')
        for name, child in node.get('properties', {}).items():
            visit(child, f'{path}.{name}' if path else name)
        if isinstance(node.get('items'), dict):
            visit(node['items'], f'{path}[]')

    visit(schema, '')
    return '\n'.join(lines)
