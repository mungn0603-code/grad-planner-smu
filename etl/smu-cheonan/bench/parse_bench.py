"""파서 비교(ADR 0037 결정 1): 표가 많은 PDF 10개를 현행(pypdf, collect_rules.pdf_text)과 Docling으로 뽑아 저장한다.

Experiment only. Not used by the app.
  pip install docling   (별도 venv 권장, torch 포함)
  python parse_bench.py   → parse-out/<이름>.pypdf.md, <이름>.docling.md, parse-result.json
"""
import json, pathlib, sys, time

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
from collect_rules import pdf_text  # noqa: E402  현행 파서 그대로

FILES = HERE.parents[2] / 'data/smu-cheonan/rules-docs/_files'
OUT = HERE / 'parse-out'
# 학사안내 책자 2권(학사일정·졸업이수학점 표), 학사제도 안내, 졸업이수학점표 3개 학번, 표 있는 학과 공지 4개
DOCS = ['cheonan-guidebook-1', 'cheonan-guidebook-2', 'policyGuide-1', 'credits-1', 'credits-4', 'credits-9',
        'notice/정보보안공학과-753679-1', 'notice/정보보안공학과-766586-1', 'notice/그린화학공학과-761339-1',
        'notice/스마트정보통신공학과-765039-1']


def docling_converter():
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions, TableFormerMode
    from docling.document_converter import DocumentConverter, PdfFormatOption
    o = PdfPipelineOptions()
    o.do_ocr = False  # 10개 모두 글자층이 있다. 현행도 글자층이 있으면 OCR을 안 쓴다
    o.do_table_structure = True
    o.table_structure_options.mode = TableFormerMode.ACCURATE
    o.table_structure_options.do_cell_matching = True
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=o)})


def main():
    OUT.mkdir(exist_ok=True)
    conv = docling_converter()
    res = {}
    for name in DOCS:
        src = FILES / f'{name}.pdf'
        stem = name.split('/')[-1]
        t0 = time.perf_counter(); a = pdf_text(src.read_bytes()); ta = time.perf_counter() - t0
        t0 = time.perf_counter(); doc = conv.convert(src).document; b = doc.export_to_markdown(); tb = time.perf_counter() - t0
        (OUT / f'{stem}.pypdf.md').write_text(a, encoding='utf-8')
        (OUT / f'{stem}.docling.md').write_text(b, encoding='utf-8')
        res[stem] = {'pypdf_s': round(ta, 1), 'docling_s': round(tb, 1), 'pypdf_chars': len(a), 'docling_chars': len(b),
                     'docling_tables': len(doc.tables)}
        print(stem, res[stem], flush=True)
    (HERE / 'parse-result.json').write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()
