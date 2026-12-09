-- Venda de moto em demonstração pela empresa de origem (pedido do usuário, 2026-12-09).
--
-- Não há mais transferência definitiva. Antes da venda, a loja de destino emite o retorno da
-- demonstração (5913/6913) para a empresa dona, e a dona emite a entrada do retorno (1913/2913).
-- Depois disso, a NF-e de venda ao cliente final sai pelo CNPJ da dona; o atendimento continua
-- na loja de destino.
--
-- demonstracao_retorno_nfe_id: NF de entrada do retorno (passo 2) autorizada em produção.
--   NULL com demonstracao_empresa_id preenchido = venda bloqueada até o retorno.

alter table public.estoque_motos
  add column if not exists demonstracao_retorno_nfe_id uuid references public.nfe_entradas(id);
alter table public.estoque_motos_novas
  add column if not exists demonstracao_retorno_nfe_id uuid references public.nfe_entradas(id);

comment on column public.estoque_motos.demonstracao_retorno_nfe_id is
  'Moto em demonstração: NF-e de entrada do retorno (1913/2913) autorizada em produção. Libera a NF-e de venda pela empresa dona.';
comment on column public.estoque_motos_novas.demonstracao_retorno_nfe_id is
  'Moto em demonstração: NF-e de entrada do retorno (1913/2913) autorizada em produção. Libera a NF-e de venda pela empresa dona.';

-- Regras fiscais que faltavam para os retornos das motos em demonstração hoje, copiadas das
-- regras usadas na regularização da Ducati 95V7G00AATM000027 (2026-12-08), espelhando a remessa
-- de cada par. RASCUNHO: o contador ainda precisa validar. As naturezas seguem inativas (a
-- função emitir-nfe-retorno-demonstracao as usa pelo id), para não entrarem nos fluxos normais.
insert into public.naturezas_operacao_regras_fiscais
  (natureza_operacao_id, cfop, destino_ufs, ordem, ativo,
   icms_cst, icms_destaca, codigo_beneficio_fiscal,
   pis_cst, pis_aliquota, cofins_cst, cofins_aliquota,
   ibscbs_cst, cclasstrib, cbs_aliquota, ibs_uf_aliquota, ibs_mun_aliquota,
   issqn_descontar_total, issqn_reter, observacoes)
select v.natureza, v.cfop, v.ufs, 0, true,
       v.icms_cst, true, null,
       v.pis, 0, v.pis, 0,
       '410', '410999', v.cbs, v.ibs_uf, 0,
       false, false, v.obs
  from (values
    -- FAG devolve à FLN a moto recebida em demonstração (95V1000AATM000168). Copiada da 6913 da FLN
    -- (ICMS 50, PIS/COFINS 49), sem o cBenef SC840021, que é de SC.
    ('166472dc-745e-42a2-b949-c0736ae7893b'::uuid, '6913', array['SC'], '50', '49', 0.9000, 0.1000,
     'RASCUNHO p/ validação do contador (2026-12-09). Retorno de demonstração FAG->FLN; cópia da 6913 da FLN (2026-12-08), sem cBenef (o SC840021 é de SC).'),
    -- FLN registra a entrada do retorno vindo da FAG. Copiada da 2913 da FAG, com o ICMS da remessa
    -- 6912 da FLN para o DF (CST 50).
    ('81791153-2913-41fd-9852-923ad5c6f783'::uuid, '2913', array['DF'], '50', '98', 0.0000, 0.0000,
     'RASCUNHO p/ validação do contador (2026-12-09). Entrada do retorno de demonstração na FLN; cópia da 2913 da FAG (2026-12-08) com o ICMS da 6912 da FLN para o DF (CST 50).'),
    -- MMATOS registra a entrada do retorno vindo da FLN (TAM1F65). Copiada da 2913 da FAG, com o
    -- ICMS da remessa 6912 da MMATOS para SC (CST 41).
    ('93bee606-1901-4ae1-a8b1-88ce8bd03c8a'::uuid, '2913', array['SC'], '41', '98', 0.0000, 0.0000,
     'RASCUNHO p/ validação do contador (2026-12-09). Entrada do retorno de demonstração na MMATOS; cópia da 2913 da FAG (2026-12-08) com o ICMS da 6912 da MMATOS para SC (CST 41).')
  ) as v(natureza, cfop, ufs, icms_cst, pis, cbs, ibs_uf, obs)
 where not exists (
   select 1 from public.naturezas_operacao_regras_fiscais r
    where r.natureza_operacao_id = v.natureza and r.destino_ufs && v.ufs and r.ativo
 );
