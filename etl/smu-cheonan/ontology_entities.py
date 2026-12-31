"""온톨로지에 과목·학기·공지 순서를 더한다 (ADR 0058).

- 과목(course)  : 교과목 해설·교양 문서 -[teaches]-> 과목. meta.chunks에 그 과목이 나오는 조각 번호를 둔다.
- 학기(term)    : 학과 공지 -[held_in]-> 학기
- 공지 순서      : 같은 학과·같은 종류의 새 공지 -[newer_than]-> 바로 앞 공지
과목 이름은 norm()으로 맞춘다. server/chatbot/gate.ts의 normCourse()와 같은 규칙이어야 한다.
"""
import re
from collections import defaultdict

RE_TERM = re.compile(r'(?<!\d)(20\d\d)\s*(?:학년도|년도|학년|년)?\s*[-,]?\s*제?\s*([12])\s*학기|(?<!\d)(20\d\d)-([12])(?!\d)')
RE_COURSE_HEAD = re.compile(r'^## (.+?)(?:\s*\([A-Z]{4}\d{4}\))?\s*$', re.M)
RE_GE_ROW = re.compile(r'^- (.+?) \([A-Z]{4}\d{4}\): ', re.M)
# 앞에서부터 먼저 맞는 것이 공지 종류다
NOTICE_KINDS = [('외국어인증', r'외국어|공인어학'), ('졸업시험', r'졸업\s*시험|졸업고사'), ('계획서', r'계획서'),
                ('졸업작품', r'작품|전시'), ('졸업논문', r'논문|포트폴리오')]
ROMAN = {'Ⅰ': '1', 'Ⅱ': '2', 'Ⅲ': '3', 'Ⅳ': '4'}
ASCII_ROMAN = {'I': '1', 'II': '2', 'III': '3', 'IV': '4'}


def norm(s: str) -> str:
    s = re.sub(r'\([^)]*\)', '', s)
    s = re.sub('[ⅠⅡⅢⅣ]', lambda m: ROMAN[m[0]], s)
    s = re.sub(r'(?<=[가-힣])(IV|I{1,3})(?![A-Za-z])', lambda m: ASCII_ROMAN[m[0]], s)
    return re.sub(r'[^0-9a-z가-힣]', '', s.lower())


def terms_in(s: str) -> set[str]:
    return {f'{m[1] or m[3]}-{m[2] or m[4]}' for m in RE_TERM.finditer(s)}


def notice_term(d: dict) -> str | None:
    """제목의 학기. 제목에 없으면 본문 앞부분에 학기가 하나만 나올 때 그 학기."""
    for text in (d['title'], d['body'][:400]):
        found = terms_in(text)
        if found:
            return found.pop() if len(found) == 1 else None
    return None


def notice_kind(title: str) -> str | None:
    return next((k for k, pat in NOTICE_KINDS if re.search(pat, title)), None)


def add_entities(docs: list[dict], chunks: list[tuple[str, str]], keys: list[str], graph: dict) -> None:
    nodes, edges = graph['nodes'], graph['edges']

    def link(doc: str, rel: str, nid: str, ntype: str, label: str, meta: dict):
        nodes.setdefault(nid, {'type': ntype, 'label': label, 'meta': {}})
        edges.append({'src': f'doc:{doc}', 'rel': rel, 'dst': nid, 'meta': meta})

    # 과목. 공지에 자주 나오는 말(졸업논문, 캡스톤디자인 등)은 과목 이름으로 보지 않는다.
    # 교양 과목은 공지 본문의 수강 안내에 이름이 자주 나오므로 제목만 본다
    notices = [d for d in docs if d['folder'] == '15_학과공지']
    notice_text = [norm(d['title'] + d['body']) for d in notices]
    notice_title = [norm(d['title']) for d in notices]
    ge = {norm(n) for d in docs if d['folder'] == '13_교양' for n in RE_GE_ROW.findall(d['body'])}
    texts = defaultdict(list)
    for (doc, text), key in zip(chunks, keys):
        texts[doc].append((int(key.rsplit('#', 1)[1]), text))
    common = {}
    for d in docs:
        if '/desc-' in d['doc']:
            names = RE_COURSE_HEAD.findall(d['body'])
        elif d['folder'] == '13_교양':
            names = RE_GE_ROW.findall(d['body']) or [r.split(' | ')[3] for r in d['body'].splitlines() if r.count(' | ') == 4][1:]
        else:
            continue
        for name in dict.fromkeys(names):
            n = norm(name)
            if len(n) < 3:
                continue
            if n not in common:
                common[n] = sum(n in t for t in (notice_title if n in ge else notice_text)) >= 3
            at = [i for i, t in texts[d['doc']] if name in t]
            if at and not common[n]:
                link(d['doc'], 'teaches', f'course:{n}', 'course', name, {'chunks': at})

    # 학기와 공지 순서
    series = defaultdict(list)
    for d in notices:
        term = notice_term(d)
        if not term:
            continue
        link(d['doc'], 'held_in', f'term:{term}', 'term', term, {})
        if kind := notice_kind(d['title']):
            series[(d['dept'], kind)].append((term, d['posted'], d['doc']))
    for (_, kind), group in series.items():
        latest = {}
        for term, _, doc in sorted(group):
            latest.setdefault(term, []).append(doc)
        order = sorted(latest)
        for old, new in zip(order, order[1:]):
            for o in latest[old]:
                edges.append({'src': f'doc:{latest[new][-1]}', 'rel': 'newer_than', 'dst': f'doc:{o}', 'meta': {'kind': kind}})

    for n in nodes.values():
        graph['stats']['nodes_by_type'][n['type']] = 0
    for n in nodes.values():
        graph['stats']['nodes_by_type'][n['type']] += 1
    by_rel = defaultdict(int)
    for e in edges:
        by_rel[e['rel']] += 1
    graph['stats'].update(nodes_total=len(nodes), edges_total=len(edges), edges_by_rel=dict(by_rel))
