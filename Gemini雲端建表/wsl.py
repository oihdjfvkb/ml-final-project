# -*- coding: utf-8 -*-
"""WSL: 織格 config 的精簡行式語法。dumps(config)->text, loads(text)->config。"""
import json, re

ID = re.compile(r'^[a-z][a-z0-9_]*$')
NUM = re.compile(r'^-?\d+(\.\d+)?$')


# ---------- 純量 ----------
def esc(s):
    return s.replace('\\', '\\\\').replace('|', '\\|').replace(';', '\\;').replace('\n', '\\n')


def split_unesc(line, sep):
    out, cur, i = [], [], 0
    while i < len(line):
        ch = line[i]
        if ch == '\\' and i + 1 < len(line):
            cur.append(ch + line[i + 1]); i += 2; continue
        if ch == sep:
            out.append(''.join(cur)); cur = []
        else:
            cur.append(ch)
        i += 1
    out.append(''.join(cur))
    return out


def unesc(s):
    out, i = [], 0
    while i < len(s):
        if s[i] == '\\' and i + 1 < len(s):
            n = s[i + 1]
            out.append('\n' if n == 'n' else n); i += 2
        else:
            out.append(s[i]); i += 1
    return ''.join(out)


def enc_val(v):
    """cell/literal: null→空, 數字/布林→原樣, 字串→純文字；會被誤判者加雙引號"""
    if v is None:
        return ''
    if v is True:
        return 'true'
    if v is False:
        return 'false'
    if isinstance(v, (int, float)):
        return json.dumps(v)
    s = esc(v)
    if s == '' or s in ('true', 'false') or NUM.match(s) or s != s.strip() or s.startswith('"'):
        return '"' + s.replace('"', '\\"') + '"'
    return s


def dec_val(t):
    if t == '':
        return None
    if t == 'true':
        return True
    if t == 'false':
        return False
    if NUM.match(t):
        return float(t) if '.' in t else int(t)
    if len(t) >= 2 and t[0] == '"' and t[-1] == '"':
        return unesc(t[1:-1].replace('\\"', '"'))
    return unesc(t)


# ---------- 運算式 ----------
def enc_arg(a):
    if 'column' in a:
        return a['column']
    v = a['value']
    if isinstance(v, str):
        return '"' + esc(v).replace('"', '\\"') + '"'
    return json.dumps(v)


def parse_args(s):
    args, i, n = [], 0, len(s)
    while i < n:
        if s[i] == '"':
            j, buf = i + 1, []
            while j < n and s[j] != '"':
                if s[j] == '\\':
                    j += 1
                    if j >= n: raise ValueError('運算參數的跳脫字元不完整')
                    buf.append('\n' if s[j] == 'n' else s[j]); j += 1
                    continue
                buf.append(s[j]); j += 1
            if j >= n: raise ValueError('運算參數的引號未關閉')
            args.append({'value': ''.join(buf)}); i = j + 1
        else:
            j = s.find(',', i)
            j = n if j < 0 else j
            tok = s[i:j].strip()
            if tok in ('true', 'false'):
                args.append({'value': tok == 'true'})
            elif NUM.match(tok):
                args.append({'value': float(tok) if '.' in tok else int(tok)})
            else:
                args.append({'column': tok})
            i = j
        if i < n and s[i] == ',':
            i += 1
    return args


# ---------- dumps ----------
def dumps(c):
    # 把支援的設定轉為精簡文字，供檢查或比較使用。
    workflow = c.get('workflow') or {}
    if 'submissionActor' in workflow:
        raise ValueError('不支援舊版 submissionActor 設定，請重新建立設定')
    if 'accessWindows' in workflow:
        raise ValueError('WSL 不能輸出 accessWindows，請使用完整設定')
    L = ['mode ' + c['mode'], 'title ' + c['title']]
    cols = c['columns']
    for col in cols:
        parts = [col['id'], esc(col['label'])]
        if 'calculation' in col:
            k = col['calculation']
            e = '=' + k['op'] + '(' + ','.join(enc_arg(a) for a in k['args']) + ')'
            if 'onError' in k:
                e += '!' + k['onError']
            parts.append(e)
        if 'options' in col:
            parts.append('opt=' + ';'.join(esc(o) for o in col['options']))
        if 'integer' in col:
            parts.append('int=%d,%d' % tuple(col['integer']))
        if col.get('date'):
            parts.append('date')
        if 'dropdownRows' in col:
            parts.append('dd=' + col['dropdownRows'])
        if 'timeFrom' in col:
            parts.append('tf=' + json.dumps(col['timeFrom'], ensure_ascii=False, separators=(',', ':')))
        L.append('col ' + '|'.join(parts))
    inp = [i for i, col in enumerate(cols) if 'calculation' not in col]
    for r in c['rows']:
        L.append('row ' + '|'.join(enc_val(r[i]) for i in inp))
    for s in c.get('statistics', []):
        parts = [esc(s['label']), s['type']]
        if 'column' in s: parts.append('col=' + s['column'])
        if 'groupBy' in s: parts.append('by=' + s['groupBy'])
        if 'minuend' in s: parts.append('min=' + s['minuend'])
        if 'subtrahend' in s: parts.append('sub=' + s['subtrahend'])
        if 'capacity' in s: parts.append('cap=%d' % s['capacity'])
        for f in s.get('filters', []):
            parts.append('where=' + f['column'] + ':' + enc_val(f['equals']))
        L.append('stat ' + '|'.join(parts))
    if 'statisticsPlacement' in c:
        L.append('statplace ' + c['statisticsPlacement'])
    if 'autoSort' in c:
        a = c['autoSort']
        L.append('sort %s %s wait=%s' % (a['column'], 'asc' if a['ascending'] else 'desc', ','.join(a['waitFor'])))
    for b in c.get('inputBlocks', []):
        L.append('block ' + '|'.join([esc(b['label']), 'fields=' + ','.join(b['fields']), 'req=' + ','.join(b['required'])]))
    w = c.get('workflow')
    if w:
        parts = ['assignee=' + w['assigneeColumn'], 'keys=' + ','.join(w['keys']),
                 'edit=' + ','.join(w['editColumns']), 'req=' + ','.join(w['required']),
                 'status=' + w['statusColumn']]
        if 'categoryColumn' in w: parts.append('category=' + w['categoryColumn'])
        parts.append('assigneeSubmit=' + json.dumps(w['allowAssigneeSubmit']))
        parts.append('ownerSubmit=' + json.dumps(w['allowOwnerSubmit']))
        if 'minutes' in w: parts.append('minutes=%d' % w['minutes'])
        L.append('wf ' + '|'.join(parts))
        inv = w.get('invitation')
        if inv:
            p = ['subject=' + esc(inv['subject']), 'body=' + esc(inv['body'])]
            if 'itemColumns' in inv: p.append('items=' + ','.join(inv['itemColumns']))
            L.append('inv ' + '|'.join(p))
            for o in inv.get('recipientOverrides', []):
                p = ['to=' + esc(o['recipient'])]
                if 'subject' in o: p.append('subject=' + esc(o['subject']))
                if 'body' in o: p.append('body=' + esc(o['body']))
                L.append('invfor ' + '|'.join(p))
    return '\n'.join(L)


# ---------- loads ----------
def _loads(text):
    text = text.strip()
    if text.startswith('```'):
        text = re.sub(r'^```\w*\n|\n```$', '', text)
    c = {'columns': [], 'rows': []}
    stats, blocks, wf, inv, ov = [], [], None, None, []
    for raw in text.split('\n'):
        raw = raw.rstrip('\r')
        if not raw.strip():
            continue
        cmd, _, rest = raw.partition(' ')
        if cmd == 'mode': c['mode'] = rest.strip()
        elif cmd == 'title': c['title'] = rest
        elif cmd == 'statplace': c['statisticsPlacement'] = rest.strip()
        elif cmd == 'col':
            f = split_unesc(rest, '|')
            col = {'id': f[0], 'label': unesc(f[1])}
            for p in f[2:]:
                if p.startswith('='):
                    m = re.match(r'^=(\w+)\((.*)\)(?:!(\w+))?$', p, re.S)
                    k = {'op': m.group(1), 'args': parse_args(m.group(2))}
                    if m.group(3): k['onError'] = m.group(3)
                    col['calculation'] = k
                elif p.startswith('opt='): col['options'] = [unesc(x) for x in split_unesc(p[4:], ';')]
                elif p.startswith('int='): col['integer'] = [int(x) for x in p[4:].split(',')]
                elif p == 'date': col['date'] = True
                elif p.startswith('dd='): col['dropdownRows'] = p[3:]
                elif p.startswith('tf='): col['timeFrom'] = json.loads(p[3:])
                else: raise ValueError('未知欄位旗標: ' + p)
            c['columns'].append(col)
        elif cmd == 'row':
            c['rows'].append([dec_val(x) for x in split_unesc(rest, '|')])
        elif cmd == 'stat':
            f = split_unesc(rest, '|')
            s = {'label': unesc(f[0]), 'type': f[1], 'filters': []}
            for p in f[2:]:
                k, _, v = p.partition('=')
                if k == 'col': s['column'] = v
                elif k == 'by': s['groupBy'] = v
                elif k == 'min': s['minuend'] = v
                elif k == 'sub': s['subtrahend'] = v
                elif k == 'cap': s['capacity'] = int(v)
                elif k == 'where':
                    col, _, val = v.partition(':')
                    s['filters'].append({'column': col, 'equals': dec_val(val)})
                else: raise ValueError('未知統計旗標: ' + p)
            stats.append(s)
        elif cmd == 'sort':
            m = re.match(r'^(\S+) (asc|desc) wait=(.*)$', rest)
            c['autoSort'] = {'column': m.group(1), 'ascending': m.group(2) == 'asc',
                             'waitFor': [x for x in m.group(3).split(',') if x]}
        elif cmd == 'block':
            f = split_unesc(rest, '|')
            d = {'label': unesc(f[0]), 'action': 'append'}
            for p in f[1:]:
                k, _, v = p.partition('=')
                if k not in ('fields', 'req'): raise ValueError('未知 block 旗標: ' + k)
                d['fields' if k == 'fields' else 'required'] = [x for x in v.split(',') if x]
            d.setdefault('required', [])
            blocks.append(d)
        elif cmd == 'wf':
            wf = {}
            for p in split_unesc(rest, '|'):
                k, _, v = p.partition('=')
                if k == 'assignee': wf['assigneeColumn'] = v
                elif k == 'keys': wf['keys'] = v.split(',')
                elif k == 'edit': wf['editColumns'] = v.split(',')
                elif k == 'req': wf['required'] = [x for x in v.split(',') if x]
                elif k == 'status': wf['statusColumn'] = v
                elif k == 'category': wf['categoryColumn'] = v
                elif k in ('assigneeSubmit', 'ownerSubmit'):
                    if v not in ('true', 'false'): raise ValueError(k + ' 須為 true 或 false')
                    wf['allowAssigneeSubmit' if k == 'assigneeSubmit' else 'allowOwnerSubmit'] = v == 'true'
                elif k == 'minutes': wf['minutes'] = int(v)
                else: raise ValueError('未知 wf 旗標: ' + p)
        elif cmd == 'inv':
            inv = {}
            for p in split_unesc(rest, '|'):
                k, _, v = p.partition('=')
                if k == 'subject': inv['subject'] = unesc(v)
                elif k == 'body': inv['body'] = unesc(v)
                elif k == 'items': inv['itemColumns'] = v.split(',')
                else: raise ValueError('未知 inv 旗標: ' + k)
        elif cmd == 'invfor':
            o = {}
            for p in split_unesc(rest, '|'):
                k, _, v = p.partition('=')
                if k not in ('to', 'subject', 'body'): raise ValueError('未知 invfor 旗標: ' + k)
                o[{'to': 'recipient'}.get(k, k)] = unesc(v)
            ov.append(o)
        else:
            raise ValueError('未知指令: ' + cmd)
    # 補回運算欄的 null 格（rows 只列輸入欄）
    inp = [i for i, col in enumerate(c['columns']) if 'calculation' not in col]
    n = len(c['columns'])
    full = []
    for r in c['rows']:
        if len(r) != len(inp):
            raise ValueError('rows 欄數 %d ≠ 輸入欄數 %d' % (len(r), len(inp)))
        row = [None] * n
        for k, i in enumerate(inp):
            row[i] = r[k]
        full.append(row)
    c['rows'] = full
    if stats: c['statistics'] = stats
    if blocks: c['inputBlocks'] = blocks
    if wf is not None:
        if inv is not None:
            if ov: inv['recipientOverrides'] = ov
            wf['invitation'] = inv
        c['workflow'] = wf
    return c


def loads(text):
    """將 WSL 展開為設定，格式不完整時回報可重試的錯誤。"""
    try:
        return _loads(text)
    except (IndexError, AttributeError, KeyError, TypeError) as error:
        raise ValueError('WSL 格式不完整：' + str(error)) from error
