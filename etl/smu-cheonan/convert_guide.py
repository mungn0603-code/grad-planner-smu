"""앞서 모은 학사 자료를 챗봇 검색용 문서로 바꾼다(이슈 #105, ADR 0035).

  python etl/smu-cheonan/convert_guide.py <가이드_학사자료 폴더>
교육과정은 앱 데이터(data/smu-cheonan/gen), 나머지(교과목 해설·SM-CDR·교양·포트폴리오·학과 안내·학과 공지)는 로컬 '가이드_학사자료'에서 읽는다.
결과: data/smu-cheonan/rules-docs/11_교육과정 ~ 15_학과공지, index-guide.json (collect_rules.py의 index.json과 따로 둔다)
"""
import json, re, shutil, sys
from pathlib import Path

import openpyxl
from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).parent))
from collect_rules import OUT, hwp_text, pdf_text, save, to_text  # noqa: E402

GEN = Path(__file__).resolve().parents[2] / 'data' / 'smu-cheonan' / 'gen'
CATS = ['11_교육과정', '12_SM-CDR', '13_교양', '14_학과안내', '15_학과공지']
COLLECTED = '2026-10-10'  # 가이드_학사자료 천안 전체 수집일


def table(head: str, rows) -> str:
    return head + '\n' + '\n'.join(' | '.join('' if v is None else str(v) for v in r) for r in rows)


def curriculum(g: Path, reg: dict, index: list):
    for f in sorted(GEN.glob('*.json')):
        d = json.loads(f.read_text(encoding='utf-8'))
        if d['id'] == 'ge':
            continue
        r = reg.get(d['name'], {})
        for year, rows in sorted(d['editions'].items()):
            rows = sorted(rows, key=lambda x: (x.get('y', 0), x.get('s', 0), x['c']))
            body = table('학년 | 학기 | 이수구분 | 학수번호 | 과목명 | 학점', [(x.get('y'), x.get('s'), x['t'], x['c'], x['n'], x['cr']) for x in rows])
            save('11_교육과정', f'{d["id"]}-{year}', f'{d["name"]} 교육과정({year}학년도 입학)', r.get('site') or '', body, index,
                 campus='천안', dept=d['name'], years=year)
    for dept, r in reg.items():  # 2026 교과목 해설
        p = g / '01_교육과정_이수순서' / dept / 'curriculum_2022-2026.json'
        if not p.exists():
            continue
        c = json.loads(p.read_text(encoding='utf-8'))
        names = {x['code']: x['name'] for rows in c['curriculum'].values() for x in rows}
        body = '\n\n'.join(f'## {names.get(k, k)} ({k})\n{v}' for k, v in c['desc2026'].items() if v)
        if body:
            save('11_교육과정', f'desc-{r["srSust"] or dept}', f'{dept} 교과목 해설(2026)', c.get('_meta', {}).get('source') or r.get('site') or '', body, index,
                 campus='천안', dept=dept, fetched=COLLECTED)


def sm_cdr(g: Path, index: list):
    wb = openpyxl.load_workbook(g / 'DB' / 'SM-CDR_DB.xlsx', read_only=True)
    sheet = {ws.title: list(ws.iter_rows(min_row=2, values_only=True)) for ws in wb.worksheets}
    crit = '\n'.join(f'- {r[2]}: {r[3]}{r[4]} ({r[5]})' for r in sheet['기준'] if r[0])
    latest = {}
    for r in sheet['CDR']:  # 학과마다 가장 큰 판만(앱과 같은 규칙, 2026-10-12)
        latest[r[0]] = max(latest.get(r[0], ''), str(r[3]))
    for dept, ver in latest.items():
        parts = [f'## 이수 기준\n{crit}']
        for r in (x for x in sheet['CDR'] if x[0] == dept and str(x[3]) == ver):
            cdr = r[2]
            same = lambda s: [x for x in sheet[s] if x[0] == dept and x[1] == cdr and str(x[-1]) == ver]
            parts.append('\n'.join([
                f'## {cdr}', f'교육목표: {r[4]}', f'진출분야: {r[5]}', f'세부직업: {r[6]}', f'관련자격증: {r[8]}', f'필요직무능력: {r[9]}',
                table('모듈유형 | 모듈명 | 학수번호 | 과목명 | 학년 | 학기 | 학점 | 이수구분', [(x[2], x[3], x[5], x[6], x[7], x[8], x[9], x[10]) for x in same('전공과목')]),
                table('교양 과목명 | 학수번호 | 학점 | 영역', [(x[3], x[4], x[5], x[6]) for x in same('교양')]),
                table('비교과 프로그램 | 상태', [(x[3], x[4]) for x in same('비교과') if x[4] != '폐지'])]))
        save('12_SM-CDR', f'cdr-{dept}', f'{dept} SM-CDR({ver}판)', 'https://www.smu.ac.kr/_custom/smu/_app/cdr.do', '\n\n'.join(parts), index,
             campus='천안', dept=dept, fetched=COLLECTED)


def general_ed(g: Path, index: list):
    d = json.loads((GEN / 'ge.json').read_text(encoding='utf-8'))
    for year, rows in d['editions'].items():
        body = table('영역 | 이수구분 | 학수번호 | 과목명 | 학점', sorted((x.get('a'), x['t'], x['c'], x['n'], x['cr']) for x in rows))
        save('13_교양', f'ge-{year}', f'천안캠퍼스 교양 교과목({year})', 'https://www.smu.ac.kr/kor/life/curriculum_2026.do', body, index, campus='천안')
    for p in sorted((g / '05_교양교과목').glob('천안_2026_*.pdf')):
        save('13_교양', p.stem, p.stem.replace('_', ' '), 'https://www.smu.ac.kr/kor/life/curriculum_2026.do', pdf_text(p.read_bytes()), index,
             campus='천안', years='2026', fetched=COLLECTED)


def portfolio(g: Path, index: list):
    d = json.loads((g / 'DB' / 'portfolio_cheonan_2025.json').read_text(encoding='utf-8'))
    for dept, v in d['depts'].items():
        body = '\n'.join([f'통과 기준: {d["_meta"]["pass"]}점 이상', '공통 항목:', *(f'- {k}: {p}점' for k, p in v['common'].items()),
                          '선택 항목:', *(f'- {x["item"]}: {x["pt"]}점' for x in v.get('select', []))])
        save('05_졸업', f'portfolio-{dept}', f'{dept} 포트폴리오 졸업인증 기준', 'https://www.smu.ac.kr/kor/life/thesis.do', body, index,
             campus='천안', dept=dept, years='2025~', fetched=COLLECTED)


def dept_info(g: Path, index: list):
    base = g / '04_학과정보_연락처'
    for p in sorted(base.glob('*/*.md')):
        if p.parent.name.startswith('_'):
            continue
        body = re.sub(r'\s*\[미확인[^\]]*\]', '', p.read_text(encoding='utf-8')).strip()
        body = re.sub(r'^# .*\n+', '', body)
        save('14_학과안내', f'{p.parent.name}-{p.stem}', f'{p.parent.name} {p.stem.replace("_", " ")}', '', body, index,
             campus='천안', dept=p.parent.name, fetched=COLLECTED)
    body = re.sub(r'\s*\[미확인[^\]]*\]', '', (base / '학과사무실_연락처_천안.md').read_text(encoding='utf-8'))
    save('14_학과안내', 'office-contacts', '천안캠퍼스 학과 사무실 연락처', '', re.sub(r'^# .*\n+', '', body).strip(), index,
         campus='천안', fetched=COLLECTED)


def notices(g: Path, index: list):
    site = g / '99_원본HTML' / '천안확장_2026-10-10' / '01_학과사이트'
    for page in sorted(site.glob('*/notice/[0-9]*.html')):
        dept, no = page.parts[-3], page.stem
        s = BeautifulSoup(page.read_bytes(), 'html.parser')
        head, body = s.select_one('.board-view-title-wrap'), s.select_one('.board-view-content-wrap')
        if not (head and body):
            continue
        date = re.search(r'작성일\s*(\d{4}-\d{2}-\d{2})', head.get_text(' '))
        for etc in head.select('.board-etc-wrap'):
            etc.decompose()
        board = (s.select_one('link[rel=canonical]') or {}).get('href', '')
        text = [to_text(body)]
        for f in sorted(page.parent.glob(f'{no}_*')):  # 첨부
            try:
                t = pdf_text(f.read_bytes()) if f.suffix == '.pdf' else hwp_text(f) if f.suffix == '.hwp' else ''
            except Exception as e:  # 깨졌거나 읽을 수 없는 첨부는 건너뛴다(본문은 남김)
                print(f'  첨부 못 읽음: {f.name} ({type(e).__name__})')
                continue
            if t:
                text.append(f'## 첨부: {f.name[len(no) + 1:]}\n{t}')
        save('15_학과공지', f'{dept}-{no}', head.get_text(' ', strip=True), f'{board}?mode=view&articleNo={no}' if board else '', '\n\n'.join(text), index,
             campus='천안', dept=dept, fetched=COLLECTED, posted=date.group(1) if date else None)


def main():
    g = Path(sys.argv[1])
    reg = {r['dept']: r for r in json.loads((g / 'DB' / 'dept_registry.json').read_text(encoding='utf-8'))['depts']}
    for c in CATS:
        shutil.rmtree(OUT / c, ignore_errors=True)
    for p in (OUT / '05_졸업').glob('portfolio-*.md'):
        p.unlink()
    index = []
    curriculum(g, reg, index)
    sm_cdr(g, index)
    general_ed(g, index)
    portfolio(g, index)
    dept_info(g, index)
    notices(g, index)
    (OUT / 'index-guide.json').write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8', newline='\n')
    print(f'문서 {len(index)}개')


if __name__ == '__main__':
    main()
