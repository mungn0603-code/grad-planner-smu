-- 챗봇 검색에 과목·학기·공지 순서를 쓴다 (ADR 0058). 인자·권한은 그대로이고 함수 본문만 바꾼다.
-- 새 관계: 'teaches'(문서→과목) | 'held_in'(공지→학기) | 'newer_than'(새 공지→옛 공지). 적재는 etl/smu-cheonan/ontology_entities.py
create or replace function public.match_chatbot_chunks(
  p_query_emb vector(1024),
  p_query_terms text[],
  p_concept_ids text[] default '{}',
  p_year int default null,
  p_dept text default null,
  p_selected_doc_id bigint default null,
  p_limit int default 8,
  p_rrf_k int default 60,
  p_graph_weight real default 0.25
)
returns table (
  chunk_id bigint,
  doc_id bigint,
  doc_key text,
  doc_title text,
  doc_url text,
  category text,
  dept text,
  years_label text,
  prefix text,
  content text,
  cosine_sim real,
  bm25_score real,
  graph_score real,
  rrf_score real
)
language plpgsql stable security definer
set search_path = public, extensions
set plan_cache_mode = force_custom_plan as $$
#variable_conflict use_column
begin
return query
with
  -- 1) 공개 문서 + 명시 선택만 하드 필터 (학번·학과는 소프트 가점으로 누락 방지)
  eligible_docs as materialized (
    select
      d.id, d.doc_key, d.title, d.url, d.category, d.dept, d.years_label,
      (
        case
          when p_year is null then 0.0
          when d.year_range = '(,)'::int4range then 0.0
          when d.year_range @> p_year then 0.004
          else -0.005
        end
        +
        case
          when p_dept is null then 0.0
          when d.dept = p_dept then 0.005
          when d.dept = '전체' then 0.0
          else -0.004
        end
      )::float8 as meta_boost
    from public.chatbot_documents d
    where d.status = 'published'
      and (p_selected_doc_id is null or d.id = p_selected_doc_id)
  ),
  corpus_stats as (
    select
      greatest(count(*)::float8, 1.0) as n_docs,
      greatest(coalesce(avg(c.dl)::float8, 1.0), 1.0) as avg_dl
    from public.chatbot_chunks c
    join eligible_docs d on d.id = c.doc_id
  ),
  -- 2) Dense: pgvector 정확 코사인 유사도 상위 50 청크 (embedding을 읽는 유일한 스캔)
  dense_top as materialized (
    select
      c.id as chunk_id,
      c.doc_id,
      (1 - (c.embedding <=> p_query_emb))::float8 as cos_sim,
      row_number() over (order by c.embedding <=> p_query_emb asc) as rn
    from public.chatbot_chunks c
    join eligible_docs d on d.id = c.doc_id
    where c.embedding is not null
    order by c.embedding <=> p_query_emb asc
    limit 50
  ),
  -- 3) Sparse: 정규화 역색인(chatbot_chunk_terms) B-Tree PK(term, chunk_id) 조회로 BM25Okapi(k1=1.5, b=0.75) 계산
  bm25_hits as materialized (
    select
      t.chunk_id,
      c.doc_id,
      c.dl::float8 as dl,
      t.term,
      t.tf::float8 as tf
    from public.chatbot_chunk_terms t
    join public.chatbot_chunks c on c.id = t.chunk_id
    join eligible_docs d on d.id = c.doc_id
    where t.term = any(coalesce(p_query_terms, '{}'::text[]))
  ),
  term_df as (
    select term, count(*)::float8 as df
    from bm25_hits
    group by term
  ),
  bm25_top as materialized (
    select
      h.chunk_id,
      h.doc_id,
      sum(
        ln(((cs.n_docs - td.df + 0.5) / (td.df + 0.5)) + 1.0) *
        (h.tf * 2.5 / (h.tf + 1.5 * (0.25 + 0.75 * (h.dl / cs.avg_dl))))
      ) as bm25,
      row_number() over (
        order by sum(
          ln(((cs.n_docs - td.df + 0.5) / (td.df + 0.5)) + 1.0) *
          (h.tf * 2.5 / (h.tf + 1.5 * (0.25 + 0.75 * (h.dl / cs.avg_dl))))
        ) desc
      ) as rn
    from bm25_hits h
    join term_df td on td.term = h.term
    cross join corpus_stats cs
    group by h.chunk_id, h.doc_id
    order by bm25 desc
    limit 50
  ),
  -- 4) 프레임 기반 모델 주도 온톨로지 그래프 (키워드 하드코딩 0줄):
  --    - 질문 벡터(p_query_emb)로 개념(concept)·학과(dept) 노드를 의미 유사도로 자동 매칭
  --    - 1홉: 자동 매칭된 개념/학과 노드 + Dense 상위 문서(시드)
  --    - 2홉: 시드 문서에서 references(규정 참조) · supersedes(개정) · related_to(자동 의미 연결) 확장
  auto_concept_nodes as (
    select n.id, (1 - (n.embedding <=> p_query_emb))::float8 as sim
    from public.chatbot_graph_nodes n
    where n.node_type = 'concept'
      and n.embedding is not null
      and (1 - (n.embedding <=> p_query_emb)) >= 0.52
    order by n.embedding <=> p_query_emb asc
    limit 4
  ),
  dense_seed_docs as (
    select doc_id, max(cos_sim) as g_sc
    from dense_top
    where rn <= 8
    group by doc_id
  ),
  graph_hop1 as (
    select n_src.doc_id, sum(e.weight * acn.sim)::float8 as g_sc
    from auto_concept_nodes acn
    join public.chatbot_graph_edges e on e.rel = 'covers' and e.dst_id = acn.id
    join public.chatbot_graph_nodes n_src on n_src.id = e.src_id
    join eligible_docs ed on ed.id = n_src.doc_id
    group by n_src.doc_id
    union all
    select n_src.doc_id, sum(e.weight)::float8 as g_sc
    from public.chatbot_graph_edges e
    join public.chatbot_graph_nodes n_src on n_src.id = e.src_id
    join eligible_docs ed on ed.id = n_src.doc_id
    where (
      (cardinality(p_concept_ids) > 0 and e.rel = 'covers' and e.dst_id = any(p_concept_ids))
      or (p_dept is not null and e.rel = 'applies_to' and e.dst_id = 'dept:' || p_dept)
    )
    group by n_src.doc_id
    union all
    select doc_id, g_sc from dense_seed_docs
  ),
  graph_hop1_agg as (
    select doc_id, sum(g_sc) as g_sc from graph_hop1 group by doc_id
  ),
  graph_hop2 as (
    select n_dst.doc_id, sum(e.weight * 0.45)::float8 as g_sc
    from (select doc_id from graph_hop1_agg order by g_sc desc limit 8) seeds
    join public.chatbot_graph_nodes n_src on n_src.doc_id = seeds.doc_id
    join public.chatbot_graph_edges e on e.src_id = n_src.id and e.rel in ('references', 'supersedes', 'related_to')
    join public.chatbot_graph_nodes n_dst on n_dst.id = e.dst_id
    join eligible_docs ed on ed.id = n_dst.doc_id
    group by n_dst.doc_id
  ),
  graph_docs as (
    select
      u.doc_id,
      sum(u.g_sc) as g_score,
      row_number() over (order by sum(u.g_sc) desc) as doc_rn
    from (select doc_id, g_sc from graph_hop1_agg union all select doc_id, g_sc from graph_hop2) u
    group by u.doc_id
    order by sum(u.g_sc) desc
    limit 30
  ),
  -- 4-1) 질문에 적힌 과목·학기 (ADR 0058). 서버가 후보 id를 모두 보내므로 실제 있는 노드만 남고, 과목은 가장 긴 이름만 쓴다
  named as materialized (
    select n.id, n.node_type from public.chatbot_graph_nodes n
    where n.id = any(p_concept_ids) and n.node_type in ('course', 'term')
  ),
  course_chunks as materialized (
    select distinct c.id as chunk_id
    from named n
    join public.chatbot_graph_edges e on e.dst_id = n.id and e.rel = 'teaches'
    join public.chatbot_graph_nodes s on s.id = e.src_id
    join eligible_docs d on d.id = s.doc_id
    join public.chatbot_chunks c on c.doc_id = s.doc_id and e.meta -> 'chunks' @> to_jsonb(c.chunk_idx)
    where n.node_type = 'course'
      and not exists (select 1 from named m where m.node_type = 'course' and m.id <> n.id and position(substr(n.id, 8) in m.id) > 0)
  ),
  -- 학기를 적었으면 그 학기 공지를 올리고 다른 학기 공지를 내린다. 안 적었으면 더 새 공지가 있는 옛 공지를 내린다
  notice_docs as materialized (
    select s.doc_id,
      bool_or(e.rel = 'held_in' and e.dst_id in (select id from named where node_type = 'term')) as same_term,
      exists (select 1 from named where node_type = 'term') as asked_term,
      exists (select 1 from public.chatbot_graph_edges x where x.dst_id = s.id and x.rel = 'newer_than') as outdated
    from public.chatbot_graph_edges e
    join public.chatbot_graph_nodes s on s.id = e.src_id
    where e.rel = 'held_in' and s.doc_id is not null
    group by s.id, s.doc_id
  ),
  -- 5) RRF(k=60) + 소프트 학번/학과 가점 융합
  all_cands as (
    select chunk_id from dense_top
    union
    select chunk_id from bm25_top
    union
    select chunk_id from course_chunks
    union
    select c.id from notice_docs nd
    join eligible_docs d on d.id = nd.doc_id and d.dept = p_dept
    join public.chatbot_chunks c on c.doc_id = nd.doc_id
    where nd.same_term
  ),
  fused as (
    select
      c.id as chunk_id,
      c.doc_id,
      c.prefix,
      c.content,
      coalesce(dt.cos_sim, 1 - (c.embedding <=> p_query_emb), 0.0)::real as cosine_sim,
      coalesce(bt.bm25, 0.0)::real as bm25_score,
      coalesce(gd.g_score, 0.0)::real as graph_score,
      (
        coalesce(1.0 / (p_rrf_k + dt.rn), 0.0)
        + coalesce(1.0 / (p_rrf_k + bt.rn), 0.0)
        + coalesce(p_graph_weight / (p_rrf_k + gd.doc_rn), 0.0)
        + d.meta_boost
        + case when cc.chunk_id is not null then 0.025 else 0.0 end
        + case when nd.same_term then 0.015 when nd.asked_term then -0.006 when nd.outdated then -0.004 else 0.0 end
      )::real as rrf_score
    from all_cands ac
    join public.chatbot_chunks c on c.id = ac.chunk_id
    join eligible_docs d on d.id = c.doc_id
    left join dense_top dt on dt.chunk_id = ac.chunk_id
    left join bm25_top bt on bt.chunk_id = ac.chunk_id
    left join graph_docs gd on gd.doc_id = c.doc_id
    left join course_chunks cc on cc.chunk_id = c.id
    left join notice_docs nd on nd.doc_id = c.doc_id
  )
select
  f.chunk_id,
  d.id as doc_id,
  d.doc_key,
  d.title as doc_title,
  d.url as doc_url,
  d.category,
  d.dept,
  d.years_label,
  f.prefix,
  f.content,
  f.cosine_sim,
  f.bm25_score,
  f.graph_score,
  f.rrf_score
from fused f
join eligible_docs d on d.id = f.doc_id
order by f.rrf_score desc, f.cosine_sim desc
limit p_limit;
end;
$$;
