# 附錄 F：JW = 精簡行式輸出（WSL）+ 短文法規格。與 JE 同樣情境無關，不針對任何情境調整。
# 輸出經 wsl.loads 展開為既有 JSON config，再用產品原 schema 驗證（validate_config）。
HEAD = ("Output the complete sheet config from the user's original words and the confirmed plan, in WSL (line format below), nothing else. "
"Keep column names, data and the agreed column order; column IDs are English lowercase snake_case. "
"When no data rows are given output no row lines; leave a value empty if not provided in a row. Do not invent data or options, and do not adopt unconfirmed suggestions. "
"Free-input columns omit opt and int. Set opt only when the dropdown and its options are explicitly confirmed; never infer them from initial data. Use dd only when a dropdown-range change is confirmed. "
"If a single sheet confirmed a separate input area, add block lines, keeping column order and required fields. Leave req empty unless explicitly required. "
"Reuse approved statistics names, types, grouping, filters, average/sum sources and capacity. In col=, by=, where= use column IDs; keep filter values verbatim. "
"An unconditional whole-table count uses the non-blank values of the first column; if no order is agreed, put a column that always has a value first. "
"Conditional display: the first argument of if must be a column ID of another derived boolean column computed with lt/gt/gte/lte/eq/ne. "
"For 'show A if below X else B', first add a helper column before it (e.g. col is_low|Low|=lt(stock,5)), then use =if(is_low,\"A\",\"B\") in the target column. "
"A computed column (with =op) has no opt, int or date and no values in row lines. "
"Keep all user-facing text (titles, labels, option values, cell values) in the user's language. "
"On validation feedback fix the named problem and output the complete WSL again.")
SPEC = """WSL: one command per line, fields separated by |, escape | as \\|, semicolon as \\;, backslash as \\\\, and newline as \\n.
mode quick|submit|sync
title <spreadsheet name>
col <id>|<label>[|flags]  flags: =op(args)[!onError]  opt=a;b;c  int=min,max  date  dd=<range>  tf=<json>
  op: add subtract multiply divide percent eq ne gt gte lt lte if(cond,then,else) abs round(v,digits) min max and or not
  args: column id, "text", number, true/false
row <v1>|<v2>|...   values of NON-computed columns only, in column order; empty = no value
stat <label>|count|sum|average|difference|remaining|capacity [|col=<id>][|by=<id>][|min=<id>|sub=<id>][|cap=<n>][|where=<id>:<value>]...
statplace top   (optional: statistics above details)
sort <id> asc|desc wait=<id>,<id>   (optional auto-sort)
block <label>|fields=<id>,<id>|req=<id>,..   (1-3 input blocks, single sheet only)
Example:
mode quick
title Stock
col item|Item
col stock|Stock|int=0,999
col is_low|Low|=lt(stock,5)
col note|Note|=if(is_low,"Restock","OK")
row Pen|3
stat Items|count|col=item"""
SPLIT = ("wf assignee=<id>|keys=<id>,..|edit=<id>,..|req=<id>,..|status=<id>[|category=<id>]|assigneeSubmit=true|false|ownerSubmit=true|false[|minutes=5|10|15|30]\n"
"inv subject=<text>|body=<text>[|items=<id>,..]\n"
"invfor to=<mailbox>|subject=<text>|body=<text>   (one per mailbox)\n"
"Rows with the same mailbox belong to one sub-sheet; the pairing key must be unique in the master sheet and may combine existing columns. "
"The assigned mailbox, pairing key, category and submit status are not editable; submit status uses the text \"未送出\" / \"已送出\" with no dropdown. "
"Keep the approved values of the two submit permissions; when not specified, default: filler off, handler on. "
"The invitation email keeps the approved subject, body, line breaks, variables and per-person copy; shared copy must not hard-code personal data. "
"Enabling sync, per-email or batch sending, return for correction and lock adjustments are all done by the handler; do not add extra setting keys.")
