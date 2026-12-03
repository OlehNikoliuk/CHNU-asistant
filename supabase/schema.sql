create extension if not exists vector;

create table if not exists public.teachers (
  id text primary key,
  full_name text not null,
  short_name text,
  department text,
  institute text not null default 'ННІФТКН ЧНУ ім. Юрія Федьковича',
  degree text,
  academic_title text,
  position text,
  subjects text[] not null default '{}',
  source_url text,
  updated_at timestamptz not null default now(),
  embedding vector(768)
);

create table if not exists public.schedule (
  id text primary key,
  group_name text not null,
  week_number integer,
  day_of_week text not null,
  pair_number integer,
  subject text not null,
  lesson_type text,
  teacher_name text,
  room text
);

create table if not exists public.knowledge_chunks (
  id text primary key,
  category text,
  title text,
  content text not null,
  source_url text,
  embedding vector(768)
);

create table if not exists public.assistant_logs (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  query text,
  intent text,
  latency_ms integer,
  tokens_used integer,
  status text,
  feedback text,
  route_used text,
  is_miss boolean not null default false
);

alter table public.assistant_logs add column if not exists route_used text;
alter table public.assistant_logs add column if not exists is_miss boolean not null default false;

create index if not exists teachers_full_name_gin
  on public.teachers using gin (to_tsvector('simple', coalesce(full_name, '') || ' ' || coalesce(short_name, '')));
create index if not exists schedule_search_gin
  on public.schedule using gin (to_tsvector('simple', coalesce(group_name, '') || ' ' || coalesce(subject, '') || ' ' || coalesce(teacher_name, '')));
create index if not exists knowledge_search_gin
  on public.knowledge_chunks using gin (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(content, '')));

create index if not exists teachers_embedding_hnsw
  on public.teachers using hnsw (embedding vector_cosine_ops);
create index if not exists knowledge_embedding_hnsw
  on public.knowledge_chunks using hnsw (embedding vector_cosine_ops);

create or replace function public.match_knowledge(
  query_embedding vector(768),
  query_text text default '',
  match_count integer default 5
)
returns table (
  id text,
  category text,
  title text,
  content text,
  source_url text,
  similarity double precision
)
language sql
stable
as $$
  with candidates as (
    select
      k.id,
      k.category,
      k.title,
      k.content,
      k.source_url,
      (1 - (k.embedding <=> query_embedding))::double precision as vector_score,
      ts_rank(
        to_tsvector('simple', coalesce(k.title, '') || ' ' || coalesce(k.content, '')),
        plainto_tsquery('simple', coalesce(query_text, ''))
      )::double precision as text_score
    from public.knowledge_chunks k
  )
  select
    id,
    category,
    title,
    content,
    source_url,
    (vector_score * 0.7 + text_score * 0.3) as similarity
  from candidates
  order by similarity desc
  limit greatest(match_count, 1);
$$;

alter table public.teachers enable row level security;
alter table public.schedule enable row level security;
alter table public.knowledge_chunks enable row level security;
alter table public.assistant_logs enable row level security;

create policy "Public read teachers" on public.teachers for select using (true);
create policy "Public read schedule" on public.schedule for select using (true);
create policy "Public read knowledge" on public.knowledge_chunks for select using (true);
