-- Reverte 20261130120000_atendimento_vender_adquirido.sql: tira o gatilho, volta
-- os atendimentos "adquirido" para "em_aberto" e restaura a check constraint.
-- (Arquivo de reversão manual: não roda sozinho com as migrations.)

drop trigger if exists trg_atendimento_vender_segue_avaliacao on public.avaliacoes;
drop function if exists public.atendimento_vender_segue_avaliacao();

update public.atendimentos_motos set situacao = 'em_aberto' where situacao = 'adquirido';

alter table public.atendimentos_motos drop constraint if exists atendimentos_situacao_check;
alter table public.atendimentos_motos add constraint atendimentos_situacao_check
  check (situacao = any (array['em_aberto','pendente','sinal','perdido','vendido','dispensada']));
