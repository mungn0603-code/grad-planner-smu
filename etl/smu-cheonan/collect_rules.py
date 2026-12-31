"""학교 공통 학사 규정 수집(ADR 0035, 이슈 #106).

www.smu.ac.kr '학사안내' 페이지 본문과 첨부 PDF 글자를 카테고리별 마크다운으로 저장한다.
  python etl/smu-cheonan/collect_rules.py
결과: data/smu-cheonan/rules-docs/<카테고리>/*.md, index.json (학교 홈페이지 학사안내·FAQ + 규정관리시스템 학생 규정 22개)
첨부 원본(PDF·HWP)은 rules-docs/_files/ (git 제외). HWP는 hwp5html(pyhwp)이 깔려 있으면 표를 읽는다.
"""
import hashlib, io, json, re, shutil, subprocess, sys, tempfile, time, urllib.parse, urllib.request
from datetime import date
from pathlib import Path

from bs4 import BeautifulSoup
from pypdf import PdfReader

BASE = 'https://www.smu.ac.kr'
OUT = Path(__file__).resolve().parents[2] / 'data' / 'smu-cheonan' / 'rules-docs'
FILES = OUT / '_files'
FIXES = Path(__file__).parent / 'ocr-fixes'  # 스캔 PDF 손 옮김본
UA = {'User-Agent': 'Mozilla/5.0 (grad-planner rules collector)'}
TODAY = date.today().isoformat()

# 카테고리 폴더 → (경로, 제목)
PAGES = {
    '01_학칙규정': [('policyGuide', '학사제도 안내서')],
    '02_수강': [('sugang', '수강신청 안내'), ('abandonment', '학점포기'), ('seasonal', '계절수업'), ('attendance_guide', '출결 지침 안내')],
    '03_학적': [('leave', '학적변동(휴학)'), ('reinstatement', '복학'), ('readmission', '재입학'), ('dropOff', '자퇴 및 제적'), ('warning', '학사경고')],
    '04_다전공': [('majorChoice', '전공선택'), ('advancedDegree', '심화전공'), ('multiMajor', '다전공(제2전공)'), ('multiMajor2', '다전공(연계/융합전공)'),
               ('multiMajor3', '다전공(자기설계융합전공)'), ('minor', '부전공'), ('microMajor', '마이크로전공')],
    '05_졸업': [('credits', '졸업'), ('requirements', '졸업의 요건'), ('earlygradu', '조기졸업'), ('graduatecertificate', '졸업인증제'), ('thesis', '포트폴리오 졸업인증제')],
    '06_성적': [('evaluation', '성적')],
    '07_장학': [('scholarships', '교내 장학금')],  # scholarships2(천안)는 본문이 같다
}
# onlineGuide는 본문이 스크립트로 그려져 글자가 없어 뺐다(2026-11-30). 학사일정은 화면이 부르는 데이터 주소로 따로 받는다(calendar()).

# 규정관리시스템(rule.smu.ac.kr) 학생 관련 규정 22개. 사용자가 목록에서 고름(2026-11-30, ADR 0035)
RULE = 'https://rule.smu.ac.kr/smulaw/jsp/lkms3/jsp'
REGS = {
    '01_학칙규정': ['학칙', '학사에 관한 규정', '시간제 등록생 운영에 관한 시행세칙'],
    '02_수강': ['국내대학 간 학점교류에 관한 시행세칙', '원격수업 개발 및 운영에 관한 시행세칙', '현장실습학기제 운영 규정'],
    '04_다전공': ['마이크로전공에 관한 시행세칙', '컴퓨터·정보(공)학교육인증에 관한 규정', '지능형로봇학과 운영에 관한 시행세칙',
               '바이오헬스 융합전공 운영에 관한 시행세칙', '공동체혁신 융합전공 운영에 관한 시행세칙'],
    '05_졸업': ['SM-IN 핵심역량 인증에 관한 시행세칙', '비교과교육과정 마일리지 시행세칙'],
    '07_장학': ['장학금 지급 규정', '국가장학금(Ⅰ,Ⅱ유형)제도 운영 규정', '국가지원 근로장학제도 운영에 관한 규정'],
    '10_학생생활': ['학생준칙 시행세칙', '학생상벌 규정', '증명서 발급에 관한 시행세칙', '장애학생 지원에 관한 규정',
                '외국인유학생 및 어학연수생 관리 규정', '학생생활관 규정'],
}
SKIP_ATTACH = re.compile(r'시간표|서울')  # 강의시간표·서울캠퍼스 첨부는 받지 않는다
# 학생과 관계없는 FAQ: 교원자격증 재교부, 강사 계좌등록 (사용자 결정 2026-11-30)
SKIP_FAQ = {'745218', '264773'}
# 입학년도 표시(years): 대부분 '전체'. 학번으로 갈리는 구간만 떼어 따로 저장한다(사용자 결정 2026-11-30, 이슈 #105)
# 학사안내 책자의 (시작 문구, 끝 문구, 입학년도, 제목). 본문 곳곳의 한 줄짜리 학번 예외는 문장에 학번이 적혀 있어 그대로 둔다.
YEAR_SPLITS = [
    ('가) 2023학년도 이후 입학자 졸업이수학점', '나) 2022학년도 입학자 졸업이수학점', '2023~', '2023학년도 이후 입학자 졸업이수학점'),
    ('나) 2022학년도 입학자 졸업이수학점', '나. 복학(재입학)생', '2022', '2022학년도 입학자 졸업이수학점'),
    ('(1) (2023학번 이후 기준)', '(2) (2022학번 이전 기준)', '2023~', '편입생 졸업이수학점·인정학점(2023학번 이후)'),
    ('(2) (2022학번 이전 기준)', '(3) (외국인특별전형)', '~2022', '편입생 졸업이수학점·인정학점(2022학번 이전)'),
]


def get(url: str) -> bytes:
    for attempt in range(3):  # 일시 네트워크 오류(DNS 등)는 쉬었다 다시 시도. HTTP 오류(404 등)는 바로 올린다
        time.sleep(1 + attempt * 10)  # 학교 서버 부담을 줄인다
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError:
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise


def main_content(html: bytes):
    return BeautifulSoup(html, 'html.parser').select_one('#jwxe_main_content')


def to_text(node) -> str:
    for t in node.select('script, style, .tab-control-wrap button'):
        t.decompose()
    for tr in node.select('tr'):  # 표는 한 줄에 한 행
        tr.replace_with(' | '.join(c.get_text(' ', strip=True) for c in tr.select('th, td')) + '\n')
    lines = [l.strip() for l in node.get_text('\n').replace('\r', '').splitlines()]
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip()


def pdf_text(data: bytes) -> str:
    # 글자 인식 오타가 많은 스캔 PDF는 사람이 원본을 보고 옮긴 글을 쓴다(파일 SHA-256 앞 16자). 빈 파일은 넣지 않을 첨부(학생 명단 등)
    fix = FIXES / f'{hashlib.sha256(data).hexdigest()[:16]}.txt'
    if fix.exists():
        return fix.read_text(encoding='utf-8').strip()
    try:
        text = '\n'.join((p.extract_text() or '') for p in PdfReader(io.BytesIO(data)).pages).strip()
    except Exception:
        text = ''
    if len(re.findall('[가-힣]', text)) >= 30:
        return text
    return ocr_pdf(data) or text  # 스캔 이미지거나 글꼴(KSC-EUC)을 못 읽어 한글이 거의 없으면 글자 인식


def ocr_pdf(data: bytes) -> str:
    """쪽을 그림으로 바꿔 Tesseract(별도 설치 도구, 한국어 데이터는 TESSDATA_PREFIX)로 읽는다. 없으면 빈 글자."""
    tess = shutil.which('tesseract') or r'C:\Program Files\Tesseract-OCR\tesseract.exe'
    if not Path(tess).exists() and not shutil.which('tesseract'):
        print('  tesseract 없음, 글자 인식 건너뜀')
        return ''
    import pypdfium2
    out = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, page in enumerate(pypdfium2.PdfDocument(data)):
            png = Path(tmp) / f'{i}.png'
            page.render(scale=300 / 72).to_pil().save(png)  # 300dpi
            # kor 단독·자동 배치(psm 3)가 kor+eng·psm 6보다 한글 오타가 적었다(2026-12-01 공지 PDF로 비교)
            r = subprocess.run([tess, str(png), 'stdout', '-l', 'kor', '--psm', '3'], capture_output=True, check=True)
            lines = r.stdout.decode('utf-8', 'replace').splitlines()
            out.append('\n'.join(l.strip() for l in lines if len(re.findall('[가-힣]', l)) >= 2))  # 장식·화면 캡처에서 나온 깨진 줄은 버린다
    return '\n'.join(out).strip()


def hwp_text(path: Path) -> str:
    """HWP 표를 한 줄에 한 행으로. hwp5txt는 표를 '<표>'로만 내서 hwp5html(pyhwp, 별도 설치 도구)로 푼다."""
    if not shutil.which('hwp5html'):
        print(f'  hwp5html 없음, 건너뜀: {path.name}')
        return ''
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(['hwp5html', '--output', tmp, str(path)], check=True, capture_output=True)
        s = BeautifulSoup((Path(tmp) / 'index.xhtml').read_text(encoding='utf-8'), 'html.parser')
    for tr in s.select('tr'):
        tr.replace_with(' | '.join(c.get_text(' ', strip=True) for c in tr.select('th, td')) + '\n')
    return '\n'.join(l.strip() for l in s.get_text('\n').splitlines() if l.strip())


def is_seoul(text: str) -> bool:
    """서울캠퍼스에만 있는 학과가 나오고 천안 학과가 없으면 서울 표."""
    return bool(re.search(r'국어교육|역사콘텐츠|휴먼지능', text)) and not re.search(r'간호|그린화학', text)


# 학생 정보는 저장하지 않는다(ADR 0056). 학교가 일부를 *로 가린 학번·이름도 명단으로 센다
# 2026******처럼 연도만 남은 것은 안내 문구라 학번으로 보지 않는다
STUDENT_ID = r'(?<![\d*])(?:19[89]|20[0-3])\d{6}(?![\d*])'
MASKED_ID = r'(?<![0-9A-Za-z*])(?!\*+\d+\*+(?![\d*]))(?!20\d\d\*+(?!\d))(?=\d*\*)(?=\**\d+)[\d*]{8,10}(?![0-9A-Za-z*])'
MASKED_NAME = r'(?<![가-힣*])[가-힣]\*{1,3}[가-힣]{0,2}(?![가-힣*])'
SEP = r'[\s|_(),/:\[\]-]{0,4}'
NOT_NAME = r'[가-힣]{0,2}(?:논문|전공|학과|학부|학번|성명|이름)(?![가-힣])'  # 학번 앞에 흔히 오는 일반 낱말
ID_AND_NAME = re.compile(rf'((?<![가-힣])(?!{NOT_NAME})[가-힣]{{2,4}}{SEP})?(?:{STUDENT_ID}|{MASKED_ID})({SEP}[가-힣]{{2,4}}(?![가-힣]))?')
YEAR_AND_NAME = rf'20\d\d\*{{4,6}}{SEP}[가-힣]{{2,4}}(?![가-힣])'  # 한두 번은 제출 예시, 세 번부터 명단
STUDENT = re.compile(f'{STUDENT_ID}|{MASKED_ID}|{MASKED_NAME}|{YEAR_AND_NAME}')
ROSTER_NAME = re.compile(r'명단|배정\s*(표|현황)|지도\s*학생|논문\s*대상자|(심사|발표)\s*결과')


def is_roster(name: str, text: str) -> bool:
    """첨부가 학생 명단인가: 파일 이름이 명단이거나, 학번·가린 이름이 세 번 넘게 나온다."""
    return bool(ROSTER_NAME.search(name)) or len(STUDENT.findall(f'{name}\n{text}')) >= 3


def mask_students(text: str) -> str:
    """학번과 바로 앞뒤 이름을 가린다. 앞 낱말은 이름이 아닐 수도 있지만(2~4글자면 가린다) 놓치는 것보다 낫다."""
    def mask(m):
        before, after = (re.sub('[가-힣]+', '***', s or '') for s in m.groups())
        return before + '*' * 9 + after
    return ID_AND_NAME.sub(mask, text)


def hide_students(text: str) -> str:
    """본문에 섞인 명단 행은 빼고, 남은 학번과 이름은 가린다."""
    if len(STUDENT.findall(text)) >= 3:
        text = '\n'.join(line for line in text.split('\n') if not STUDENT.search(line))
    return mask_students(text)


def save(cat: str, slug: str, title: str, url: str, body: str, index: list, **extra):
    title, body = mask_students(title), hide_students(body)
    d = OUT / cat
    d.mkdir(parents=True, exist_ok=True)
    meta = {'title': title, 'category': cat, 'url': url, 'campus': '공통', 'dept': '전체', 'years': '전체', 'fetched': TODAY, **extra}
    head = '\n'.join(f'{k}: {json.dumps(v, ensure_ascii=False)}' for k, v in meta.items())
    (d / f'{slug}.md').write_text(f'---\n{head}\n---\n\n# {title}\n\n{body}\n', encoding='utf-8', newline='\n')
    index.append({**meta, 'file': f'{cat}/{slug}.md', 'chars': len(body)})
    print(f'{cat}/{slug}.md {len(body)}자')


def attachments(node, page_url: str, cat: str, slug: str, title: str, index: list, limit=None):
    seen, n = set(), 0
    for a in node.select('a[href]'):
        h, name = a['href'], a.get_text(strip=True)
        if not ('fileDownload.do' in h or 'mode=download' in h) or h in seen or SKIP_ATTACH.search(name):
            continue
        seen.add(h)
        url = urllib.parse.urljoin(page_url, h)
        data = get(url)
        FILES.mkdir(parents=True, exist_ok=True)
        n += 1
        ext = 'pdf' if data[:4] == b'%PDF' else 'hwp'
        f = FILES / f'{slug}-{n}.{ext}'
        f.write_bytes(data)
        text = pdf_text(data) if ext == 'pdf' else hwp_text(f)
        if is_seoul(text):  # 졸업이수학점 첨부는 서울·천안 표가 섞여 있다. 서울 표는 혼동을 주므로 뺀다(사용자 결정 2026-11-30)
            print(f'  서울캠퍼스 표 뺌: {name}')
        elif is_roster(name, text):
            print(f'  학생 명단 뺌: {cat}/{slug} 첨부{n}')
        elif text:
            extra = {'attachment_of': page_url}
            if slug == 'credits' or slug == 'cheonan-guidebook':  # 천안 자료만 남긴 첨부
                extra['campus'] = '천안'
            if y := re.search(r'(\d{4})학년도.?입학자', name):  # 졸업이수학점표는 입학년도별 파일
                extra['years'] = y.group(1)
            for i, (start, end, years, label) in enumerate(YEAR_SPLITS, 1):
                if start in text and end in text:
                    a, b = text.index(start), text.index(end)
                    save(cat, f'{slug}-첨부{n}-학번{i}', f'{title} 첨부: {name} ({label})', url, text[a:b].strip(), index, **{**extra, 'years': years})
                    text = text[:a] + text[b:]
            save(cat, f'{slug}-첨부{n}', f'{title} 첨부: {name}', url, text, index, **extra)
        if limit and n >= limit:
            break


def faq(index: list):
    page = f'{BASE}/kor/life/faq.do'
    nos = []
    for off in (0, 10, 20):
        node = main_content(get(f'{page}?mode=list&articleLimit=10&article.offset={off}'))
        found = re.findall(r'articleNo=(\d+)', ' '.join(a['href'] for a in node.select('a[href*="mode=view"]')))
        if not found:
            break
        nos += [x for x in found if x not in nos]
    for no in nos:
        if no in SKIP_FAQ:
            continue
        url = f'{page}?mode=view&articleNo={no}'
        node = main_content(get(url))
        head = node.select_one('.board-view-title-wrap')
        for etc in head.select('.board-etc-wrap'):
            etc.decompose()
        body = node.select_one('.board-view-content-wrap')
        save('09_FAQ', f'faq-{no}', head.get_text(' ', strip=True), url, to_text(body), index)


def calendar(index: list):
    """학사일정: 화면(app.bachelor_calendar.calendar.js)이 부르는 목록 주소. 게시판 85번이 학사일정. 제목·날짜만 쓴다(작성자 정보 제외)."""
    page = f'{BASE}/kor/life/academicCalendar.do'
    year = date.today().year
    events = {}
    for month in (3, 9):  # 한 번에 앞뒤 몇 달씩 오므로 1·2학기 두 번이면 한 해가 덮인다
        req = urllib.request.Request(f'{BASE}/app/common/selectDataList.do', headers=UA, data=urllib.parse.urlencode({
            'sqlId': 'jw.Article.selectCalendarArticle', 'modelNm': 'list',
            'jsonStr': json.dumps({'year': str(year), 'month': str(month), 'bachelorBoardNoList': ['85']})}).encode())
        time.sleep(1)
        for e in json.loads(urllib.request.urlopen(req, timeout=60).read())['list']:
            events[e['articleNo']] = (e['etcChar6'], e['etcChar7'], e['articleTitle'].strip())
    rows = sorted(events.values())
    body = '시작 | 끝 | 내용\n' + '\n'.join(' | '.join(r) for r in rows)
    save('08_학사일정', 'academicCalendar', f'학사일정({year}학년도 전후)', page, body, index)


def reg_text(html: bytes) -> str:
    body = BeautifulSoup(html.decode('cp949', errors='replace'), 'html.parser').select_one('#innerbody')
    for br in body.select('br'):
        br.replace_with('\n')
    for d in body.select('div.jo, div.hang, div.ho, div.mok, div.jotag'):
        d.insert_before('\n')
    t = re.sub(r'[ \t　\xa0]+', ' ', body.get_text(' ').replace('\r', ''))
    t = re.sub(r'\n{2,}', '\n', re.sub(r' *\n *', '\n', t)).strip()
    return re.sub(r'(제\d+조(?:의\d+)?)\n(\([^)\n]*\))\n', r'\1 \2 ', t)  # '제1조 (목적) 본문' 한 줄로


def regulations(index: list):
    for cat, titles in REGS.items():
        for title in titles:
            req = urllib.request.Request(f'{RULE}/getData.jsp', headers=UA, data=urllib.parse.urlencode(
                {'key': 'A', 'sMenu': 'T', 'sMenu2': 'A', 'schText': title, 'start': 0, 'limit': 50}, encoding='cp949').encode())  # 서버가 EUC-KR(cp949)로 읽는다
            time.sleep(1)
            raw = urllib.request.urlopen(req, timeout=60).read().decode('cp949', errors='replace')
            rows = json.loads(raw[raw.index('{"total'):])['result']  # 앞에 세션 안내 스크립트가 붙어 온다
            r = next(x for x in rows if x['title'].strip() == title)
            url = f'{RULE}/regulation/regulationView.jsp?Bookid={r["bookid"]}'
            save(cat, f'reg-{r["bookcode"]}', title, url, reg_text(get(url)), index, revised=r.get('promuldt'))


def main():
    index = []
    for cat, pages in PAGES.items():
        for path, title in pages:
            url = f'{BASE}/kor/life/{path}.do'
            node = main_content(get(url))
            if node is None:
                print(f'본문 없음: {url}', file=sys.stderr)
                continue
            attachments(node, url, cat, path, title, index)
            save(cat, path, title, url, to_text(node), index)
    # 천안 학사안내 책자: 게시판 첫 [천안] 글의 첨부(시간표 제외)
    board = f'{BASE}/kor/life/CourseRegistration.do'
    node = main_content(get(board))
    first = next(a for a in node.select('a[href*="mode=view"]') if '[천안]' in a.get_text())
    art = urllib.parse.urljoin(board, first['href'])
    attachments(main_content(get(art)), art, '01_학칙규정', 'cheonan-guidebook', first.get_text(strip=True), index)
    calendar(index)
    faq(index)
    regulations(index)
    (OUT / 'index.json').write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8', newline='\n')
    print(f'문서 {len(index)}개')


if __name__ == '__main__':
    main()
