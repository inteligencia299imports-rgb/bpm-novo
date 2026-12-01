-- Cards parados em "Em Aberto" que já têm NF-e emitida em produção (2026-12-01).
-- Rodar uma vez no SQL Editor. Esperado em 01/12/2026: 6 (Intermediação Parte 1) e 2 (Pós-Compra).
-- Pós-Venda (65 cards) já foi corrigido. A partir da função emitir-nfe-compra desta branch a emissão
-- faz isso sozinha; aqui só o que já estava parado. Consignação não precisa (a NF já leva a "concluído").

-- 1) Conferência
select 'intermediacao_parte1' as quadro, count(*) as cards
from atendimentos_motos at
join estoque_motos em on em.atendimento_venda_id = at.id
join avaliacoes av on av.id = em.avaliacao_id
where av.tipo_aquisicao ilike 'consignada%' and at.situacao = 'vendido'
  and coalesce(at.intermediacao_parte1_status, 'em_aberto') = 'em_aberto'
  and exists (select 1 from nfe_entradas n where n.atendimento_id = at.id and n.operacao like 'venda%' and n.status = 'processada' and n.ambiente = 'producao')
  and not exists (select 1 from nfe_entradas d where d.atendimento_id = at.id and d.operacao like 'devolucao_venda%' and d.status = 'processada' and d.ambiente = 'producao')
union all
select 'pos_compra', count(*)
from avaliacoes a
where coalesce(a.pos_compra_status, 'em_aberto') = 'em_aberto'
  and exists (select 1 from nfe_entradas n where n.avaliacao_id = a.id and n.operacao = 'compra' and n.status = 'processada' and n.ambiente = 'producao')
  and not exists (select 1 from nfe_entradas d where d.avaliacao_id = a.id and d.operacao = 'devolucao_compra' and d.status = 'processada' and d.ambiente = 'producao');

-- 2) Atualização
update atendimentos_motos at
set intermediacao_parte1_status = 'em_andamento'
where at.id in (
  select at2.id
  from atendimentos_motos at2
  join estoque_motos em on em.atendimento_venda_id = at2.id
  join avaliacoes av on av.id = em.avaliacao_id
  where av.tipo_aquisicao ilike 'consignada%' and at2.situacao = 'vendido'
    and coalesce(at2.intermediacao_parte1_status, 'em_aberto') = 'em_aberto'
    and exists (select 1 from nfe_entradas n where n.atendimento_id = at2.id and n.operacao like 'venda%' and n.status = 'processada' and n.ambiente = 'producao')
    and not exists (select 1 from nfe_entradas d where d.atendimento_id = at2.id and d.operacao like 'devolucao_venda%' and d.status = 'processada' and d.ambiente = 'producao')
);

update avaliacoes a
set pos_compra_status = 'em_andamento'
where coalesce(a.pos_compra_status, 'em_aberto') = 'em_aberto'
  and exists (select 1 from nfe_entradas n where n.avaliacao_id = a.id and n.operacao = 'compra' and n.status = 'processada' and n.ambiente = 'producao')
  and not exists (select 1 from nfe_entradas d where d.avaliacao_id = a.id and d.operacao = 'devolucao_compra' and d.status = 'processada' and d.ambiente = 'producao');
