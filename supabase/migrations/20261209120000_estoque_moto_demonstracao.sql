-- Moto em demonstração (pedido do usuário, 2026-12-09).
--
-- Transferência entre empresas de raiz de CNPJ diferente sai como remessa em
-- demonstração (CFOP 5912/6912, entrada 1912/2912): a moto vai fisicamente para a
-- loja de destino, mas continua sendo da empresa que enviou. Enquanto isso:
--   * no estoque, a Empresa é a que enviou e a Loja é a de destino;
--   * a NF-e de venda fica bloqueada até o administrativo concluir a
--     transferência definitiva.
--
-- demonstracao_empresa_id: empresa que enviou a moto (dona fiscal). NULL = não está em demonstração.
-- demonstracao_concluida_em: quando o administrativo concluiu a transferência definitiva. Uma
--   entrada de demonstração anterior a essa data não volta a marcar a moto.

alter table public.estoque_motos
  add column if not exists demonstracao_empresa_id uuid references public.empresas(id),
  add column if not exists demonstracao_concluida_em timestamptz;

alter table public.estoque_motos_novas
  add column if not exists demonstracao_empresa_id uuid references public.empresas(id),
  add column if not exists demonstracao_concluida_em timestamptz;

comment on column public.estoque_motos.demonstracao_empresa_id is
  'Moto em demonstração: empresa que enviou (dona fiscal). A loja (loja_id) é a de destino. NULL = não está em demonstração.';
comment on column public.estoque_motos_novas.demonstracao_empresa_id is
  'Moto em demonstração: empresa que enviou (dona fiscal). A loja (loja_id) é a de destino. NULL = não está em demonstração.';
comment on column public.estoque_motos.demonstracao_concluida_em is
  'Transferência definitiva concluída pelo administrativo (encerra a demonstração).';
comment on column public.estoque_motos_novas.demonstracao_concluida_em is
  'Transferência definitiva concluída pelo administrativo (encerra a demonstração).';

-- Motos que estão hoje em demonstração: a última entrada de transferência autorizada em
-- produção é x912 e a moto ainda não foi vendida. A dona é a emitente da saída correspondente.
-- (A Ducati 95V7G00AATM000027 foi regularizada e está vendida: fica de fora.)
with entradas as (
  select distinct on (n.estoque_moto_nova_id)
         n.estoque_moto_nova_id, n.empresa_id as empresa_destino, n.created_at, no.cfop
    from public.nfe_entradas n
    join public.naturezas_operacao no on no.id = n.natureza_operacao_id
   where n.operacao = 'transferencia_entrada_0km' and n.status = 'processada' and n.ambiente = 'producao'
   order by n.estoque_moto_nova_id, n.created_at desc
), saidas as (
  select distinct on (n.estoque_moto_nova_id) n.estoque_moto_nova_id, n.empresa_id as empresa_origem
    from public.nfe_entradas n
   where n.operacao = 'transferencia_saida_0km' and n.status = 'processada' and n.ambiente = 'producao'
   order by n.estoque_moto_nova_id, n.created_at desc
)
update public.estoque_motos_novas m
   set demonstracao_empresa_id = s.empresa_origem
  from entradas e
  join saidas s on s.estoque_moto_nova_id = e.estoque_moto_nova_id
 where m.id = e.estoque_moto_nova_id
   and right(e.cfop::text, 3) = '912'
   and s.empresa_origem is distinct from e.empresa_destino
   and m.status <> 'vendido';

with entradas as (
  select distinct on (n.avaliacao_id)
         n.avaliacao_id, n.empresa_id as empresa_destino, n.created_at, no.cfop
    from public.nfe_entradas n
    join public.naturezas_operacao no on no.id = n.natureza_operacao_id
   where n.operacao = 'transferencia_entrada' and n.status = 'processada' and n.ambiente = 'producao'
   order by n.avaliacao_id, n.created_at desc
), saidas as (
  select distinct on (n.avaliacao_id) n.avaliacao_id, n.empresa_id as empresa_origem
    from public.nfe_entradas n
   where n.operacao = 'transferencia_saida' and n.status = 'processada' and n.ambiente = 'producao'
   order by n.avaliacao_id, n.created_at desc
)
update public.estoque_motos m
   set demonstracao_empresa_id = s.empresa_origem
  from entradas e
  join saidas s on s.avaliacao_id = e.avaliacao_id
 where m.avaliacao_id = e.avaliacao_id
   and right(e.cfop::text, 3) = '912'
   and s.empresa_origem is distinct from e.empresa_destino
   and m.status <> 'vendido';
