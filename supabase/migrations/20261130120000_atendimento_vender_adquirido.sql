-- Atendimento de "Vender" (cliente vende a moto para a loja) passa a fechar como
-- "adquirido" quando a avaliação vira adquirida.
--
-- Antes o atendimento ficava "em_aberto" para sempre: o andamento da compra só
-- existia na avaliação e os botões Sinal/Vendido ficam escondidos para interesse
-- "vender" (caso real 2026-11-30: Jair de Espindola, RYW1A64, já em estoque e o
-- atendimento ainda em aberto). Não usa "vendido" porque essa situação alimenta
-- Pós-Venda, NPS de Vendas e os relatórios de venda do Showroom.

alter table public.atendimentos_motos drop constraint if exists atendimentos_situacao_check;
alter table public.atendimentos_motos add constraint atendimentos_situacao_check
  check (situacao = any (array['em_aberto','pendente','sinal','perdido','vendido','dispensada','adquirido']));

create or replace function public.atendimento_vender_segue_avaliacao()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_adquirida_new boolean := new.situacao in ('adquirida', 'estoque', 'oficina');
  v_adquirida_old boolean := tg_op = 'UPDATE' and old.situacao in ('adquirida', 'estoque', 'oficina');
begin
  if new.atendimento_id is null or v_adquirida_new = v_adquirida_old then
    return null;
  end if;

  if v_adquirida_new then
    update public.atendimentos_motos
       set situacao = 'adquirido'
     where id = new.atendimento_id
       and interesse = 'vender'
       and situacao in ('em_aberto', 'pendente');
  else
    -- Avaliação saiu de adquirida (voltou para em aberto, dispensada, perdida):
    -- o atendimento reabre. Dispensada no atendimento continua sendo gravada
    -- pela tela logo em seguida.
    update public.atendimentos_motos
       set situacao = 'em_aberto'
     where id = new.atendimento_id
       and interesse = 'vender'
       and situacao = 'adquirido';
  end if;
  return null;
end;
$$;

drop trigger if exists trg_atendimento_vender_segue_avaliacao on public.avaliacoes;
create trigger trg_atendimento_vender_segue_avaliacao
  after insert or update of situacao on public.avaliacoes
  for each row execute function public.atendimento_vender_segue_avaliacao();

-- Acerto dos atendimentos que já ficaram presos em aberto.
update public.atendimentos_motos a
   set situacao = 'adquirido'
 where a.interesse = 'vender'
   and a.situacao in ('em_aberto', 'pendente')
   and exists (
     select 1 from public.avaliacoes v
      where v.atendimento_id = a.id
        and v.situacao in ('adquirida', 'estoque', 'oficina')
   );
