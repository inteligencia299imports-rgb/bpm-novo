-- Pessoa jurídica: razão social e nome fantasia SEMPRE em maiúsculas, em todo o
-- sistema e nos contratos (pedido do usuário, 2026-11-30). Garante no banco,
-- qualquer que seja a tela/importação que gravar o cadastro.

create or replace function public.clientes_fornecedores_pj_maiusculo()
returns trigger
language plpgsql
as $$
begin
  if new.tipo_pessoa = 'juridica' then
    new.nome_razao_social := upper(new.nome_razao_social);
    new.nome_fantasia := upper(new.nome_fantasia);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clientes_fornecedores_pj_maiusculo on public.clientes_fornecedores;
create trigger trg_clientes_fornecedores_pj_maiusculo
  before insert or update of nome_razao_social, nome_fantasia, tipo_pessoa on public.clientes_fornecedores
  for each row execute function public.clientes_fornecedores_pj_maiusculo();

-- Acerto dos cadastros de PJ fora do padrão (autoria: usuário Inteligência).
update public.clientes_fornecedores
   set nome_razao_social = upper(nome_razao_social),
       nome_fantasia = upper(nome_fantasia),
       updated_by = '27aee000-5081-4bea-b249-ccab7e08cf66'
 where tipo_pessoa = 'juridica'
   and (nome_razao_social <> upper(nome_razao_social) or nome_fantasia <> upper(nome_fantasia));

-- Venda da RYW1A64 (SIMOTOS): transferência "Cliente" com R$ 0,00 tinha sido
-- gravada vazia pelo bug do ContratoDialog (`|| null`).
update public.contratos
   set transferencia_valor = 0
 where atendimento_id = '953329de-04cb-4500-9177-6a40596e9b59'
   and transferencia_tipo = 'cliente'
   and transferencia_valor is null;
