-- Cartas de Correção Eletrônica (CC-e) enviadas para NF-e emitidas pelo sistema (via Focus NFe).
create table if not exists public.nfe_cartas_correcao (
  id uuid primary key default gen_random_uuid(),
  nfe_entrada_id uuid not null references public.nfe_entradas(id) on delete cascade,
  numero integer,                       -- nSeqEvento da CC-e (1, 2, ...)
  texto text not null,                  -- texto da correção enviado à SEFAZ (15 a 1000 caracteres)
  status text not null default 'autorizado',
  mensagem_sefaz text,
  caminho_pdf text,
  caminho_xml text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists idx_nfe_cartas_correcao_nfe on public.nfe_cartas_correcao (nfe_entrada_id, created_at desc);

alter table public.nfe_cartas_correcao enable row level security;
drop policy if exists "Leitura nfe_cartas_correcao" on public.nfe_cartas_correcao;
create policy "Leitura nfe_cartas_correcao" on public.nfe_cartas_correcao
  for select to authenticated using (true);
-- insert/update/delete: somente service role (edge function carta-correcao-nfe).
