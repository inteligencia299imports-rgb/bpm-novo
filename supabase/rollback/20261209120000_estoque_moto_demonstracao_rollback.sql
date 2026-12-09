-- Reverte 20261209120000_estoque_moto_demonstracao.sql: tira as colunas de demonstração.
-- (Arquivo de reversão manual: não roda sozinho com as migrations.)

alter table public.estoque_motos
  drop column if exists demonstracao_empresa_id,
  drop column if exists demonstracao_concluida_em;

alter table public.estoque_motos_novas
  drop column if exists demonstracao_empresa_id,
  drop column if exists demonstracao_concluida_em;
