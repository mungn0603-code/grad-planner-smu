"""관리자 업로드 단건 PDF OCR 파싱 및 초대형 문서 공개 처리 (GitHub Actions chatbot-ingest.yml용).

동작 모드:
  - ocr     : Supabase Storage에서 PDF 다운로드 → pypdf + Tesseract(kor) 파싱 → status='preview' 갱신
  - publish : 초대형 문서(50청크 초과) 청킹 + 2글자 역색인 + Workers AI bge-m3 적재 → status='published' 갱신
"""
import argparse, io, json, os, pathlib, re, sys, urllib.request
from collections import Counter
import psycopg

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / 'bench'))
from chunk_bench import split_fixed, bigrams, cf_embed_batch  # noqa: E402


def download_storage_pdf(supabase_url: str, service_key: str, storage_path: str) -> bytes:
    url = f"{supabase_url.rstrip('/')}/storage/v1/object/chatbot-uploads/{storage_path.lstrip('/')}"
    req = urllib.request.Request(url, headers={'apikey': service_key, 'Authorization': f'Bearer {service_key}'})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def extract_pdf_text(pdf_bytes: bytes) -> str:
    """현행 채택 파서(ADR 0037 결정 11): pypdf 우선, 한글 30자 미만이면 Tesseract(kor, psm 3)."""
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(pdf_bytes))
    text = '\n'.join((p.extract_text() or '') for p in reader.pages).strip()
    if len(re.findall(r'[가-힣]', text)) >= 30:
        return text

    from pdf2image import convert_from_bytes
    import pytesseract

    images = convert_from_bytes(pdf_bytes, dpi=200)
    ocr_pages = [pytesseract.image_to_string(img, lang='kor', config='--psm 3') for img in images]
    return '\n'.join(ocr_pages).strip()


def run_ocr(dsn: str, doc_id: int):
    sb_url = os.environ['SUPABASE_URL']
    sb_key = os.environ['SUPABASE_SERVICE_ROLE_KEY']
    with psycopg.connect(dsn, autocommit=False) as con:
        cur = con.cursor()
        cur.execute('select storage_path from public.chatbot_documents where id = %s', (doc_id,))
        row = cur.fetchone()
        if not row or not row[0]:
            raise RuntimeError(f'Document {doc_id} has no storage_path')
        pdf_bytes = download_storage_pdf(sb_url, sb_key, row[0])
        text = extract_pdf_text(pdf_bytes)
        cur.execute(
            "update public.chatbot_documents set parsed_text = %s, status = 'preview', updated_at = now() "
            "where id = %s and status = 'processing'",
            (text, doc_id),
        )
        con.commit()
    print(f'[ocr] doc_id={doc_id} chars={len(text)} -> preview', flush=True)


def run_publish(dsn: str, doc_id: int):
    cf_tok = os.environ['CF_API_TOKEN']
    with psycopg.connect(dsn, autocommit=False) as con:
        cur = con.cursor()
        # 서버가 승인 시 '처리 중'으로 잠근 문서만 공개한다(승인 뒤 바뀐 내용·상태가 공개되지 않게, ADR 0047)
        cur.execute(
            "select title, parsed_text from public.chatbot_documents where id = %s and status = 'processing' for update",
            (doc_id,),
        )
        row = cur.fetchone()
        if not row:
            raise RuntimeError(f'Document {doc_id} not found or not locked for publish (status != processing)')
        title, body = row[0], (row[1] or '').replace('\x00', '').strip()
        parts = split_fixed(body, 1000)
        full_texts = [f'{title}\n{p}' for p in parts]

        vecs = []
        for i in range(0, len(full_texts), 50):
            batch_vecs = cf_embed_batch(full_texts[i:i + 50], cf_tok)
            for v in batch_vecs:
                norm = sum(x * x for x in v) ** 0.5 or 1.0
                vecs.append([x / norm for x in v])

        cur.execute('delete from public.chatbot_chunks where doc_id = %s', (doc_id,))
        inserted_ids = []
        tfs = []
        for idx, (content, full_t, v) in enumerate(zip(parts, full_texts, vecs)):
            toks = bigrams(full_t)
            tf = Counter(toks)
            tfs.append(tf)
            cur.execute(
                """
                insert into public.chatbot_chunks (doc_id, chunk_idx, prefix, content, dl, embedding)
                values (%s, %s, %s, %s, %s, %s::vector) returning id
                """,
                (doc_id, idx, title, content, len(toks), '[' + ','.join(f'{x:.6f}' for x in v) + ']'),
            )
            inserted_ids.append(cur.fetchone()[0])

        with cur.copy('copy public.chatbot_chunk_terms (term, chunk_id, tf) from stdin') as cp:
            for cid, tf in zip(inserted_ids, tfs):
                for term, cnt in tf.items():
                    cp.write_row((term, cid, min(int(cnt), 32767)))

        cur.execute(
            "update public.chatbot_documents set status = 'published', review_note = null, updated_at = now() "
            "where id = %s and status = 'processing'",
            (doc_id,),
        )
        con.commit()
    print(f'[publish] doc_id={doc_id} chunks={len(parts)} -> published', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--doc-id', type=int, required=True)
    ap.add_argument('--mode', choices=['ocr', 'publish'], required=True)
    args = ap.parse_args()
    dsn = os.environ['DATABASE_URL']
    if args.mode == 'ocr':
        run_ocr(dsn, args.doc_id)
    else:
        run_publish(dsn, args.doc_id)


if __name__ == '__main__':
    main()
