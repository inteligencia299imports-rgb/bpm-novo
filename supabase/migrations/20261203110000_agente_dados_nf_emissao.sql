-- Agente de dados: todo usuário do Cérebro pode saber SE a NF foi emitida e QUANDO, mesmo sem o SISFIN.
-- Nada além disso (número, valor, chave, XML, cliente ficam em notas_fiscais, que segue só para quem tem SISFIN
-- ou acesso total).

create or replace view public.agente_nf_emissao with (security_barrier) as
select n.atendimento_id,
       n.modulo,          -- 'equipamentos' (CRM) | 'oficina' (OFC) | 'transferencia'
       n.tipo_operacao,   -- 'venda' | 'devolucao' | 'garantia_fornecedor' | 'transferencia'
       min((coalesce(n.enviado_em, n.updated_at) at time zone 'America/Sao_Paulo')::date) as data_emissao
  from public.notas_fiscais n
 where n.status = 'autorizado' and n.ambiente = 'producao' and n.atendimento_id is not null
 group by n.atendimento_id, n.modulo, n.tipo_operacao;

comment on view public.agente_nf_emissao is
  'Agente de dados: só se a NF foi emitida (linha existe) e a data de emissão, por atendimento.';

revoke all on public.agente_nf_emissao from public, anon, authenticated;
grant select on public.agente_nf_emissao to agente_leitura, agente_rh;

insert into agente.tabela_sistema (tabela, sistema) values ('agente_nf_emissao', 'comum')
on conflict (tabela) do update set sistema = excluded.sistema;

-- Recria os papéis próprios para incluir a visão.
select agente.configurar_usuario(chave_telefone)
  from public.agente_dados_usuarios
 where ativo and sistemas is not null;
