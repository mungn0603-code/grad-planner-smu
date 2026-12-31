"""앞서 모은 학사 자료를 챗봇 검색용 문서로 바꾼다(이슈 #105, ADR 0035).

  python etl/smu-cheonan/convert_guide.py <가이드_학사자료 폴더>
교육과정은 앱 데이터(data/smu-cheonan/gen), 교과목 해설·SM-CDR·교양·포트폴리오·학과 안내는 로컬 '가이드_학사자료'에서, 학과 공지는 학과 홈페이지에서 새로 받는다.
PDF에 글자가 없으면 Tesseract(별도 설치, 한국어 데이터 TESSDATA_PREFIX)로 읽는다.
결과: data/smu-cheonan/rules-docs/11_교육과정 ~ 15_학과공지, index-guide.json (collect_rules.py의 index.json과 따로 둔다)
"""
import io, json, re, shutil, sys, urllib.parse, zipfile
from pathlib import Path

import openpyxl
from bs4 import BeautifulSoup

sys.path.insert(0, str(Path(__file__).parent))
from collect_rules import FILES, OUT, get, hwp_text, is_roster, pdf_text, save, to_text  # noqa: E402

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


RE_GE_ROW = re.compile(r'^(\S+?교양\S*) (?:(\S+) )?([A-Z]{4}\d{4})\.? (.+?) (\d+|상이) (\S+) (\d) (1,2|1|2)$')


def ge_lines(text: str, names: dict) -> str:
    """교양 표 PDF 글자를 과목마다 뜻이 드러나는 한 줄로 바꾼다. 과목 줄이 아닌 것은 표 머리글이라 뺀다."""
    out = []
    for line in text.splitlines():
        if m := RE_GE_ROW.match(line.strip()):
            kind, area, code, name, _, dept, cr, terms = m.groups()
            name = re.sub(r'^(?:(?:●|e|b|HUSSe|한양대e) )+', '', name)
            if re.search(r'[^\w\s가-힣Ⅰ-Ⅻ,.:&·/()\-+!?~\'"]|[\u0080-\u024f]', name):  # PDF 글꼴이 깨진 과목만 앱 데이터 이름을 쓴다
                if code not in names:
                    continue
                name = names[code]
            term = '1·2학기' if terms == '1,2' else f'{terms}학기'
            out.append(f'- {name} ({code}): {cr}학점, {term} 개설, {" ".join(filter(None, [kind, area]))}, 주관 {dept}')
    return '\n'.join(out)


def general_ed(g: Path, index: list):
    d = json.loads((GEN / 'ge.json').read_text(encoding='utf-8'))
    names = {x['c']: x['n'] for rows in d['editions'].values() for x in rows}
    for year, rows in d['editions'].items():
        body = table('영역 | 이수구분 | 학수번호 | 과목명 | 학점', sorted((x.get('a'), x['t'], x['c'], x['n'], x['cr']) for x in rows))
        save('13_교양', f'ge-{year}', f'천안캠퍼스 교양 교과목({year})', 'https://www.smu.ac.kr/kor/life/curriculum_2026.do', body, index, campus='천안')
    for p in sorted((g / '05_교양교과목').glob('천안_2026_*.pdf')):
        raw = pdf_text(p.read_bytes())
        save('13_교양', p.stem, p.stem.replace('_', ' '), 'https://www.smu.ac.kr/kor/life/curriculum_2026.do', ge_lines(raw, names) or raw, index,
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


# 학과 공지: 학과 홈페이지 게시판을 검색어로 찾아 졸업·논문·내규·포트폴리오 글만 받는다(가이드_학사자료 collect_meta.py와 같은 기준)
NOTICE_KW = ['졸업', '논문', '내규', '포트폴리오']
NOTICE_TITLE = re.compile(r'내규|졸업\s*논문|졸업\s*작품|졸업\s*인증|졸업\s*시험|졸업\s*요건|포트폴리오|논문\s*대체|졸업\s*심사|졸업\s*프로젝트|졸업\s*전시|졸업\s*공연')
# 특정 학생에게만 해당하는 글(지도교수 배정, 심사·발표 결과)은 받지 않는다(사용자 결정 2026-12-31, ADR 0056). '지도교수 신청 안내'는 전체 안내라 받는다
SKIP_NOTICE = re.compile(r'지도\s*교수님?\s*(안내|배정|선정|발표|확정)|(심사|발표)\s*결과')
NOTICE_BOARD = {'정보보안공학과': 'https://dis.smu.ac.kr/dis/admission/notice.do'}  # 다른 학과는 <사이트>/community/notice.do


def attach_text(data: bytes, path: Path) -> str:
    """확장자 대신 파일 앞부분으로 종류를 가린다. 서버가 파일 대신 오류 페이지를 주면 빈 글자."""
    if data[:4] == b'%PDF':
        return pdf_text(data)
    if data[:4] == b'\xd0\xcf\x11\xe0':  # HWP(OLE)
        return hwp_text(path)
    if data[:2] == b'PK' and path.suffix == '.hwpx':  # HWPX: zip 안 Contents/section*.xml, 문단(hp:p)마다 한 줄
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            xml = '\n'.join(z.read(n).decode('utf-8', 'replace') for n in sorted(z.namelist()) if re.match(r'Contents/section\d+\.xml', n))
        text = BeautifulSoup(xml.replace('</hp:p>', '</hp:p>\n'), 'html.parser').get_text()
        return '\n'.join(l.strip() for l in text.splitlines() if l.strip())
    return ''


def notices(reg: dict, index: list):
    # 학과 게시판은 옛 글을 목록·검색에서 숨기기도 한다(글 주소는 그대로 열림, 2026-12-01 확인). 지난번에 받은 글 번호도 다시 확인한다
    prev = OUT / 'index-guide.json'
    known = [x['url'] for x in json.loads(prev.read_text(encoding='utf-8')) if x['category'] == '15_학과공지'] if prev.exists() else []
    seen = set()
    for dept, r in reg.items():
        board = NOTICE_BOARD.get(dept) or (r.get('site') or '').replace('/index.do', '/community/notice.do')
        if not board or board in seen:  # 홈페이지 없는 학과, 같은 사이트를 쓰는 학과(디지털콘텐츠·AI미디어콘텐츠)
            continue
        seen.add(board)
        found = set()
        for k in NOTICE_KW:
            try:
                node = BeautifulSoup(get(f'{board}?article.offset=0&articleLimit=50&srSearchVal={urllib.parse.quote(k)}'), 'html.parser')
            except Exception as e:
                print(f'  {dept} 게시판 못 읽음: {e}')
                break
            for a in node.select('a[href*="mode=view"]'):
                no = re.search(r'articleNo=(\d+)', a['href'])
                if no and NOTICE_TITLE.search(a.get_text(' ', strip=True)):
                    found.add(no.group(1))
        found |= {re.search(r'articleNo=(\d+)', u).group(1) for u in known if u.startswith(board + '?')}
        for no in sorted(found, key=int):
            url = f'{board}?mode=view&articleNo={no}'
            s = BeautifulSoup(get(url), 'html.parser')
            head, body = s.select_one('.board-view-title-wrap'), s.select_one('.board-view-content-wrap')
            if not (head and body):
                continue
            if SKIP_NOTICE.search(head.get_text(' ', strip=True)):  # 예전에 받은 글 번호로 다시 와도 여기서 걸린다
                continue
            posted = re.search(r'작성일\s*(\d{4}-\d{2}-\d{2})', head.get_text(' '))
            for etc in head.select('.board-etc-wrap'):
                etc.decompose()
            text = [to_text(body)]
            for i, a in enumerate(s.select('a[href*="mode=download"]'), 1):
                name = a.get_text(' ', strip=True)
                ext = re.search(r'\.(pdf|hwpx?)\b', name, re.I)
                if not ext:
                    continue
                data = get(urllib.parse.urljoin(url, a['href']))
                f = FILES / 'notice' / f'{dept}-{no}-{i}.{ext.group(1).lower()}'
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(data)
                t = attach_text(data, f)
                if is_roster(name, t):
                    print(f'  학생 명단 뺌: {dept} {no} 첨부{i}')
                elif t:
                    text.append(f'## 첨부: {name}\n{t}')
                else:
                    print(f'  첨부 글자 없음: {dept} {no} {name}')
            save('15_학과공지', f'{dept}-{no}', head.get_text(' ', strip=True), url, '\n\n'.join(text), index,
                 campus='천안', dept=dept, posted=posted.group(1) if posted else None)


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
    notices(reg, index)
    (OUT / 'index-guide.json').write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8', newline='\n')
    print(f'문서 {len(index)}개')


if __name__ == '__main__':
    main()
