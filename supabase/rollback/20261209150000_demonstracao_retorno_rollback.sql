-- Reverte 20261209150000_demonstracao_retorno.sql.
-- (Arquivo de reversão manual: não roda sozinho com as migrations.)

delete from public.naturezas_operacao_regras_fiscais
 where observacoes like 'RASCUNHO p/ validação do contador (2026-12-09).%'
   and natureza_operacao_id in ('166472dc-745e-42a2-b949-c0736ae7893b', '81791153-2913-41fd-9852-923ad5c6f783', '93bee606-1901-4ae1-a8b1-88ce8bd03c8a');

alter table public.estoque_motos drop column if exists demonstracao_retorno_nfe_id;
alter table public.estoque_motos_novas drop column if exists demonstracao_retorno_nfe_id;
