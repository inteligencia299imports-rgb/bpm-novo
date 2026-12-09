// deno-lint-ignore-file no-explicit-any
// Cria os compromissos financeiros no momento da GERAÇÃO DA PROPOSTA (não mais só
// na autorização da NF-e). `emitir-nfe-compra` depois RECONCILIA (vincula
// nfe_entrada_id + ajusta parcelas não pagas). Idempotente por (origem, vínculo):
//   origem 'venda'       -> compromissos.contrato_id  (a receber, VND-R)
//   origem 'compra'|'troca' -> compromissos.avaliacao_id (a pagar, CPR-D)
//   origem 'consignante'    -> compromissos.atendimento_id (a pagar, CPR-D)
//   origem 'troco'          -> compromissos.contrato_id  (a pagar, TRC-D) —
//     agregado marcado como troco no contrato de venda; não cobrado do
//     cliente, gera conta a pagar do mesmo valor.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { abatimentosCliente } from '../_shared/abatimentos-cliente.ts';
import { sincronizarCompromissoQuitacao } from '../_shared/quitacao-compromisso.ts';

const BPM_PROJETO_ID = 'd007a2c2-7576-4a60-ba1b-c506a9c4fcac';

// Chaves fixas — MESMAS de emitir-nfe-compra/index.ts (validar com a contabilidade).
const PLANO_COMPRA_USADA = 'd16507df-9655-4677-8ed9-01398ce28239'; // 2.1.02 Compra de Motos Usadas (Parte de pagamento) — troca
// Compra direta (origem 'compra', sem troca) — 2.4.10. Pedido do usuário, 2026-11-12.
const PLANO_COMPRA_ESTOQUE = 'f85919fb-d575-46d8-a2fe-25618325f631'; // 2.4.10 Compra de Motos Usadas (Estoque)
// 3.6.06 Intermediação (custo, CC motos usadas) — repasse ao consignante na venda
// de moto consignada. Pedido do usuário 2026-10-13 (antes ia em Compra de Motos Usadas).
const PLANO_INTERMEDIACAO = 'e1716c2d-9520-4b2c-912d-a9cf74e20e39';
const PLANO_VENDA_USADA = 'c4f76d4e-bfd9-4ade-987e-4a0798603416';
const PLANO_VENDA_NOVA = 'c155d12c-4f49-4592-be1c-63f515ff97d3';
const CC_MOTOS_USADAS = '7fe3888a-fd17-4c31-b78b-82a0af680ff3';
const CC_MOTOS_NOVAS = '30f457e2-d6b9-48c3-aca7-e45bbf0200df';
// Moto de REPASSE (tipo_aquisicao='repasse'): igual à própria, mas com plano
// de contas próprio na compra e na venda (centro de custo CC.102) — pedido do
// usuário, 2026-10-15. Mesmas constantes de emitir-nfe-compra.
const PLANO_COMPRA_REPASSE = '9f15eccf-8da7-48da-916f-2d57e88271d1'; // 2.4.09 Compra de Motos Repasse
const PLANO_VENDA_REPASSE = '4ad0a3d4-4306-4a3d-ac44-1e3cbb0a1b8d';  // 1.8.03 Venda de Motos Repasse
// Planos que a atualização do compromisso reaplica (repasse e compra direta).
const PLANOS_REPASSE = new Set([PLANO_COMPRA_REPASSE, PLANO_VENDA_REPASSE, PLANO_COMPRA_ESTOQUE]);
// Troco ao cliente (agregado marcado como troco no contrato de venda) — plano
// de contas próprio, diferente do de venda normal (não é receita de venda,
// é devolução de dinheiro). Centro de custo é o mesmo de venda usada/nova.
const PLANO_TROCO_USADA = '31b50885-ffba-469a-8454-95eab010ca0f';
const PLANO_TROCO_NOVA = '1299f5d9-d3b4-4fae-a601-4fa9c3e6bb58';
// Trade-in: bônus da montadora na troca por moto 0km (avaliacoes.trade_in).
// Não abate o repasse da moto que entra (desde 2026-11-03); vira um contas a
// RECEBER da montadora — plano 1.8.04 Bônus Trade-in, CC motos novas. Pedido
// do usuário, 2026-10-19. Plano de contas é único (vale pra FAG/POA/FLN).
const PLANO_BONUS_TRADE_IN = '09b79e64-3e9f-463b-a8c1-e7992ea4694e';
const FORNECEDOR_DUCATI = 'e12914e5-59e2-4b5d-8718-5fa87c6021d3'; // DUCATI DO BRASIL IND. E COM. DE MOTOCICLETAS LTDA
const FORMA_PAGAMENTO_ID = '63e1fff5-14d7-476c-b2da-e1ea173279a1'; // Pix
const FORMA_PAGAMENTO_BOLETO_ID = '7d0f2125-fedf-4a27-8ab0-be21fecaf642'; // Boleto
// Observação das parcelas de contas a pagar de compra/troca (identifica o que cada uma paga).
// Observação da parcela no compromisso de compra/troca — é o que o SisFin
// mostra na coluna Observação pra diferenciar quitação de repasse (2026-10-15).
const OBS_PARCELA_REPASSE = 'REPASSE';
const OBS_PARCELA_QUITACAO = 'QUITAÇÃO';
const DIAS_VENCIMENTO = 7;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const nomeCat = (v: any): string | null =>
  (v && typeof v === 'object' ? (v.nome ?? null) : (v ?? null));
const nz = (v: any): number => Number(v) || 0;

/** yyyy-MM-dd de `base` + `dias`. `base` inválido/nulo -> a partir de hoje. */
function addDias(base: string | null | undefined, dias: number): string {
  const d = base ? new Date(base) : new Date();
  if (isNaN(d.getTime())) d.setTime(Date.now());
  d.setDate(d.getDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** yyyy-mm-dd + N meses, no mesmo dia (31/01 + 1 mês = 28/02 ou 29/02). */
function addMeses(base: string, meses: number): string {
  const [y, m, d] = base.slice(0, 10).split('-').map(Number);
  const alvo = new Date(Date.UTC(y, m - 1 + meses, 1));
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimoDia));
  return alvo.toISOString().slice(0, 10);
}

const obsMoto = (marca?: string | null, modelo?: string | null, placa?: string | null): string | null => {
  const desc = [marca, modelo].filter(Boolean).join(' ').trim();
  const placaFmt = String(placa ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return [desc, placaFmt].filter(Boolean).join(' - ').toUpperCase() || null;
};

type Parcela = {
  numero_parcela: number;
  valor: number;
  tipo: string;
  forma_pagamento_id: string;
  data_vencimento: string;
  pago?: boolean;
  /** Nasce 'pendente' (troca: aguarda a NF-e de compra da moto). */
  pendente?: boolean;
  /** Observação da parcela (REPASSE / QUITAÇÃO). */
  observacoes?: string;
  /**
   * false = não move dinheiro (compromissos_parcelas.financeiro): a parte do repasse da moto que
   * entra como parte de pagamento e abate a venda. Sobra paga ao cliente e quitação são
   * financeiras. Omitido = financeira (default do banco).
   */
  financeiro?: boolean;
};

type Origem = 'venda' | 'compra' | 'troca' | 'consignante' | 'troco' | 'trade_in';

async function gerarNumero(admin: any, prefix: string): Promise<string | null> {
  const { data, error } = await admin.rpc('gerar_numero_compromisso', { _prefix: prefix });
  if (error) console.error('gerar_numero_compromisso', error);
  return (data as string | null) ?? null;
}

interface UpsertArgs {
  origem: Origem;
  linkField: 'contrato_id' | 'avaliacao_id' | 'atendimento_id';
  linkId: string;
  empresaId: string;
  fornecedorId: string | null;
  natureza: 'receita' | 'despesa';
  planoContaId: string;
  centroCustoId: string;
  observacoes: string | null;
  numeroPrefix: string;
  parcelas: Parcela[];
  callerId: string;
}

/**
 * Cria/atualiza o compromisso do "slot" (origem + vínculo). Idempotente.
 * - Se já foi vinculado a uma NF-e (nfe_entrada_id) ou está cancelado -> NÃO mexe
 *   (a partir daí quem manda é emitir-nfe-compra).
 * - Parcelas: mantém as PAGAS; apaga e recria as demais conforme `parcelas`.
 */
async function upsertCompromisso(admin: any, a: UpsertArgs): Promise<Record<string, unknown>> {
  const parcelasValidas = a.parcelas.filter((p) => p.valor > 0.005);
  if (parcelasValidas.length === 0) return { origem: a.origem, status: 'sem_valor' };
  const statusHeader = parcelasValidas.every((p) => p.pago) ? 'pago' : 'em_aberto';
  const dataPagamento = new Date().toISOString().slice(0, 10);

  const { data: exist } = await admin
    .from('compromissos')
    .select('id, nfe_entrada_id, status_compromisso')
    .eq(a.linkField, a.linkId)
    .eq('origem', a.origem)
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (exist?.nfe_entrada_id) return { origem: a.origem, status: 'travado_nfe', compromisso_id: exist.id };
  if (exist?.status_compromisso === 'cancelada') return { origem: a.origem, status: 'cancelado', compromisso_id: exist.id };

  let compId: string | undefined = exist?.id;
  if (!compId) {
    const numero = await gerarNumero(admin, a.numeroPrefix);
    const { data: comp, error } = await admin
      .from('compromissos')
      .insert({
        empresa_id: a.empresaId,
        fornecedor_id: a.fornecedorId,
        natureza: a.natureza,
        despesa_fixa: false,
        plano_conta_id: a.planoContaId,
        centro_custo_id: a.centroCustoId,
        observacoes: a.observacoes,
        status_compromisso: statusHeader,
        origem: a.origem,
        [a.linkField]: a.linkId,
        numero_compromisso: numero,
        created_by: a.callerId,
      })
      .select('id')
      .maybeSingle();
    if (error || !comp?.id) {
      console.error('insert compromisso', error);
      return { origem: a.origem, status: 'erro', erro: error?.message };
    }
    compId = comp.id;
  } else {
    await admin
      .from('compromissos')
      .update({
        observacoes: a.observacoes,
        fornecedor_id: a.fornecedorId,
        empresa_id: a.empresaId,
        // Repasse: corrige o plano se a moto virou repasse depois de gerado.
        ...(PLANOS_REPASSE.has(a.planoContaId) ? { plano_conta_id: a.planoContaId, centro_custo_id: a.centroCustoId } : {}),
        status_compromisso: statusHeader,
        updated_by: a.callerId,
      })
      .eq('id', compId)
      .neq('status_compromisso', 'cancelada');
  }

  const { data: parcExist } = await admin
    .from('compromissos_parcelas')
    .select('numero_parcela, status_pagamento')
    .eq('compromisso_id', compId);
  const pagas = new Set(
    ((parcExist as any[]) || []).filter((p) => p.status_pagamento === 'pago').map((p) => p.numero_parcela),
  );
  await admin
    .from('compromissos_parcelas')
    .delete()
    .eq('compromisso_id', compId)
    .neq('status_pagamento', 'pago');

  const aInserir = parcelasValidas
    .filter((p) => !pagas.has(p.numero_parcela))
    .map((p) => ({
      compromisso_id: compId,
      numero_parcela: p.numero_parcela,
      valor: p.valor,
      data_vencimento: p.data_vencimento,
      tipo: p.tipo,
      forma_pagamento_id: p.forma_pagamento_id,
      status_pagamento: p.pago ? 'pago' : (p.pendente ? 'pendente' : 'em_aberto'),
      ...(p.pago ? { data_pagamento: dataPagamento } : {}),
      ...(p.observacoes ? { observacoes: p.observacoes } : {}),
      ...(p.financeiro === false ? { financeiro: false } : {}),
    }));
  if (aInserir.length > 0) {
    const { error } = await admin.from('compromissos_parcelas').insert(aInserir);
    if (error) console.error('insert parcelas', error);
  }

  return { origem: a.origem, status: exist ? 'atualizado' : 'criado', compromisso_id: compId };
}

/** Observação (moto vendida) para o compromisso a receber. */
async function obsMotoVendida(admin: any, atendimentoId: string): Promise<string | null> {
  const [{ data: em }, { data: en }] = await Promise.all([
    admin
      .from('estoque_motos')
      .select('avaliacao:avaliacao_id(placa, marca:marca_id(nome), modelo:modelo_id(nome))')
      .eq('atendimento_venda_id', atendimentoId)
      .maybeSingle(),
    admin
      .from('estoque_motos_novas')
      .select('placa, marca:marca_id(nome), modelo:modelo_id(nome)')
      .eq('atendimento_venda_id', atendimentoId)
      .maybeSingle(),
  ]);
  const av = (em as any)?.avaliacao;
  if (av) return obsMoto(nomeCat(av.marca), nomeCat(av.modelo), av.placa);
  if (en) return obsMoto(nomeCat((en as any).marca), nomeCat((en as any).modelo), (en as any).placa);
  return null;
}

/**
 * Repasse ao cliente (compra de seminova): a PAGAR.
 * repasse = fechamento - quitação - custos do cliente (previsão + oficina).
 * Com quitação -> 2 parcelas (boleto da quitação + pix do repasse).
 *
 * Troca (moto que entra como parte de pagamento): na proposta TODAS as parcelas
 * nascem PENDENTES (quitação, parte que abate a venda e sobra devida ao cliente).
 * Só a NF-e de compra da moto (emitir-nfe-compra) define o estado final: a parte
 * que abate a venda vira paga; quitação e sobra ficam em aberto.
 */
async function construirRepasse(
  admin: any,
  avaliacaoId: string,
  origem: 'compra' | 'troca',
  vencimentoOverride: string | null,
  callerId: string,
  valorVendaTroca?: number,
): Promise<Record<string, unknown>> {
  const { data: av } = await admin
    .from('avaliacoes')
    .select('id, atendimento_id, previsao_custos_cliente, valor_quitacao, quitacao_instituicao_id, valor_fechamento, trade_in, placa, tipo_aquisicao, marca:marca_id(nome), modelo:modelo_id(nome)')
    .eq('id', avaliacaoId)
    .maybeSingle();
  if (!av) return { origem, status: 'avaliacao_nao_encontrada' };

  const { data: contratoCompra } = await admin
    .from('contratos')
    .select('id, valor_quitacao, valor_fechamento, empresa_id, data_sinal')
    .eq('atendimento_id', av.atendimento_id)
    .eq('ipva_tipo', 'COMPRA')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data: at } = await admin
    .from('atendimentos_motos')
    .select('cliente_id, empresa_id')
    .eq('id', av.atendimento_id)
    .maybeSingle();

  // Previsão da avaliação + oficina (cliente) + custos operacionais (cliente) da intermediação.
  const abatimentos = await abatimentosCliente(admin, avaliacaoId);

  // Fechamento e quitação têm origem única na avaliação — nunca usam o valor
  // já salvo no contrato (ficaria divergente se a avaliação for atualizada
  // depois de o contrato já ter sido gerado uma vez).
  const fechamento = nz(av.valor_fechamento ?? contratoCompra?.valor_fechamento);
  const quitacao = nz(av.valor_quitacao ?? contratoCompra?.valor_quitacao);
  // Trade-in (bônus da montadora na troca por 0km) NÃO abate o repasse: a loja paga
  // ao cliente o fechamento − quitação − abatimentos (decisão do usuário, 2026-11-03;
  // de 19/10 até então o bônus era descontado). O bônus segue como a receber da
  // montadora (construirTradeIn) e soma no Valor Líquido do contrato.
  const repasse = Math.max(fechamento - quitacao - abatimentos, 0);

  const venc = vencimentoOverride || addDias(contratoCompra?.data_sinal, DIAS_VENCIMENTO);

  let parcelas: Parcela[];
  if (origem === 'troca') {
    // Mesma divisão da NF-e de compra (quitação / sobra além do valor de venda /
    // parte que abate a venda), mas tudo PENDENTE até a NF-e de compra sair.
    const valorVenda = nz(valorVendaTroca);
    const diferenca = Math.min(Math.max(fechamento - valorVenda, 0), repasse);
    const restante = repasse - diferenca;
    const itens: { valor: number; forma_pagamento_id: string; observacoes: string; financeiro?: boolean }[] = [];
    // Quitação: compromisso separado, no nome do banco (sincronizarCompromissoQuitacao).
    // Sem banco informado ainda, fica como parcela aqui (regra antiga) para não sumir.
    if (quitacao > 0 && !av.quitacao_instituicao_id) itens.push({ valor: quitacao, forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, observacoes: OBS_PARCELA_QUITACAO });
    if (diferenca > 0) itens.push({ valor: diferenca, forma_pagamento_id: FORMA_PAGAMENTO_ID, observacoes: OBS_PARCELA_REPASSE });
    // Parte que abate a venda: a moto entra como parte de pagamento — não financeira.
    if (restante > 0) itens.push({ valor: restante, forma_pagamento_id: FORMA_PAGAMENTO_ID, observacoes: OBS_PARCELA_REPASSE, financeiro: false });
    if (itens.length === 0) return { origem, status: 'sem_valor', quitacao: await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId) };
    const tipo = itens.length > 1 ? 'parcelado' : 'unico';
    parcelas = itens.map((it, i) => ({
      numero_parcela: i + 1,
      valor: it.valor,
      tipo,
      forma_pagamento_id: it.forma_pagamento_id,
      data_vencimento: venc,
      pendente: true,
      observacoes: it.observacoes,
      ...(it.financeiro === false ? { financeiro: false } : {}),
    }));
  } else {
    // Repasse: segue as formas de pagamento lançadas na proposta de compra
    // (cada uma na sua data). O que não estiver coberto por elas continua numa
    // parcela Pix no vencimento padrão, para o total seguir igual ao repasse.
    const { data: formas } = contratoCompra?.id
      ? await admin
          .from('formas_pagamento_contrato')
          .select('tipo, forma_pagamento_id, valor_total, valor_entrada, valor_financiado, data_pagamento')
          .eq('contrato_id', contratoCompra.id)
          .order('created_at', { ascending: true })
      : { data: [] };
    const ehFinanciamento = (t?: string | null) => String(t ?? '').toLowerCase().includes('financiamento');
    const itens: { valor: number; forma_pagamento_id: string; data_vencimento: string; observacoes: string }[] = [];
    // Quitação: compromisso separado, no nome do banco (sincronizarCompromissoQuitacao).
    // Sem banco informado ainda, fica como parcela aqui (regra antiga) para não sumir.
    if (quitacao > 0 && !av.quitacao_instituicao_id) itens.push({ valor: quitacao, forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, data_vencimento: venc, observacoes: OBS_PARCELA_QUITACAO });
    let cobertoFormas = 0;
    for (const f of ((formas as any[]) || [])) {
      const vencForma = typeof f.data_pagamento === 'string' && f.data_pagamento ? f.data_pagamento : venc;
      const valores = ehFinanciamento(f.tipo)
        ? [nz(f.valor_entrada), nz(f.valor_financiado)]
        : [nz(f.valor_total)];
      for (const v of valores) {
        if (v <= 0.005) continue;
        itens.push({ valor: v, forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID, data_vencimento: vencForma, observacoes: OBS_PARCELA_REPASSE });
        cobertoFormas += v;
      }
    }
    const restante = Math.round((repasse - cobertoFormas) * 100) / 100;
    if (restante > 0.005) itens.push({ valor: restante, forma_pagamento_id: FORMA_PAGAMENTO_ID, data_vencimento: venc, observacoes: OBS_PARCELA_REPASSE });
    const tipo = itens.length > 1 ? 'parcelado' : 'unico';
    parcelas = itens.map((it, i) => ({ numero_parcela: i + 1, tipo, ...it }));
  }

  const empresaId = contratoCompra?.empresa_id || at?.empresa_id;
  if (!empresaId) return { origem, status: 'sem_empresa' };

  // Parte de pagamento (2.1.02): troca, ou moto de terceiro dada no pagamento
  // de outra venda (troca_terceiro_avaliacao_id). Senão é compra direta (2.4.10).
  const { data: tercAt } = origem === 'troca' ? { data: null }
    : await admin.from('atendimentos_motos').select('id').eq('troca_terceiro_avaliacao_id', avaliacaoId).limit(1).maybeSingle();
  const partePagamento = origem === 'troca' || !!tercAt;
  // Moto de terceiro dada no pagamento de outra venda: o repasse abate aquela venda — não
  // financeiro (a quitação segue financeira). Decisão do usuário, 2026-11-17.
  if (tercAt) {
    parcelas = parcelas.map((p) => (p.observacoes === OBS_PARCELA_REPASSE ? { ...p, financeiro: false } : p));
  }

  const resultado = await upsertCompromisso(admin, {
    origem,
    linkField: 'avaliacao_id',
    linkId: avaliacaoId,
    empresaId,
    fornecedorId: at?.cliente_id ?? null,
    natureza: 'despesa',
    planoContaId: av.tipo_aquisicao === 'repasse' ? PLANO_COMPRA_REPASSE : partePagamento ? PLANO_COMPRA_USADA : PLANO_COMPRA_ESTOQUE,
    centroCustoId: CC_MOTOS_USADAS,
    observacoes: obsMoto(nomeCat(av.marca), nomeCat(av.modelo), av.placa),
    numeroPrefix: 'CPR-D',
    parcelas,
    callerId,
  });
  const quitacaoBanco = await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId);
  return { ...resultado, quitacao: quitacaoBanco };
}

/**
 * Bônus trade-in (troca por moto 0km): a RECEBER da montadora, 1 parcela.
 * Sem bônus (ou venda que não é 0km) -> remove o compromisso que tiver sobrado
 * de uma geração anterior, desde que nada tenha sido recebido.
 */
async function construirTradeIn(
  admin: any,
  avaliacaoId: string,
  empresaId: string,
  eh0km: boolean,
  venc: string,
  callerId: string,
): Promise<Record<string, unknown>> {
  const { data: av } = await admin
    .from('avaliacoes')
    .select('trade_in, placa, marca:marca_id(nome), modelo:modelo_id(nome)')
    .eq('id', avaliacaoId)
    .maybeSingle();
  const valor = eh0km ? Math.round(nz(av?.trade_in) * 100) / 100 : 0;

  if (valor <= 0.005) {
    const { data: exist } = await admin
      .from('compromissos')
      .select('id')
      .eq('avaliacao_id', avaliacaoId)
      .eq('origem', 'trade_in')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    if (!exist?.id) return { origem: 'trade_in', status: 'sem_valor' };
    const { data: pagas } = await admin
      .from('compromissos_parcelas')
      .select('id')
      .eq('compromisso_id', exist.id)
      .eq('status_pagamento', 'pago')
      .limit(1);
    if (((pagas as any[]) || []).length > 0) return { origem: 'trade_in', status: 'mantido_recebido', compromisso_id: exist.id };
    await admin.from('compromissos').update({ deleted_at: new Date().toISOString(), updated_by: callerId }).eq('id', exist.id);
    return { origem: 'trade_in', status: 'removido', compromisso_id: exist.id };
  }

  const placa = obsMoto(nomeCat(av?.marca), nomeCat(av?.modelo), av?.placa);
  return upsertCompromisso(admin, {
    origem: 'trade_in',
    linkField: 'avaliacao_id',
    linkId: avaliacaoId,
    empresaId,
    fornecedorId: FORNECEDOR_DUCATI,
    natureza: 'receita',
    planoContaId: PLANO_BONUS_TRADE_IN,
    centroCustoId: CC_MOTOS_NOVAS,
    observacoes: ['BÔNUS TRADE-IN', placa].filter(Boolean).join(' - '),
    numeroPrefix: 'BTI-R',
    parcelas: [{
      numero_parcela: 1,
      valor,
      tipo: 'unico',
      forma_pagamento_id: FORMA_PAGAMENTO_ID,
      data_vencimento: venc,
      observacoes: 'BÔNUS TRADE-IN',
    }],
    callerId,
  });
}

/** Venda de moto própria/0km/consignada: a RECEBER (+ troca a pagar, se houver). */
async function acaoVenda(admin: any, atendimentoId: string, callerId: string): Promise<Record<string, unknown>> {
  const { data: contratos } = await admin
    .from('contratos')
    .select('id, ipva_tipo, data_sinal, empresa_id, troco_formas_pagamento')
    .eq('atendimento_id', atendimentoId)
    .order('created_at', { ascending: false });
  const contratoVenda = ((contratos as any[]) || []).find((c) => c.ipva_tipo !== 'COMPRA') ?? null;
  if (!contratoVenda?.id) return { erro: 'Contrato de venda não encontrado' };

  const { data: at } = await admin
    .from('atendimentos_motos')
    .select('id, cliente_id, empresa_id, interesse')
    .eq('id', atendimentoId)
    .maybeSingle();

  const empresaId = contratoVenda.empresa_id || at?.empresa_id;
  if (!empresaId) return { erro: 'Empresa não definida no contrato/atendimento' };

  const { data: mi } = await admin
    .from('motos_interesse')
    .select('estoque_tipo, estoque_moto_id')
    .eq('atendimento_id', atendimentoId)
    .not('estoque_moto_id', 'is', null)
    .limit(1)
    .maybeSingle();
  const eh0km = mi?.estoque_tipo === '0km';
  // Seminova de repasse -> plano 1.8.03.
  let vendaRepasse = false;
  if (!eh0km && mi?.estoque_moto_id) {
    const { data: est } = await admin.from('estoque_motos')
      .select('avaliacao:avaliacao_id(tipo_aquisicao)').eq('id', mi.estoque_moto_id).maybeSingle();
    vendaRepasse = (est as any)?.avaliacao?.tipo_aquisicao === 'repasse';
  }

  const { data: formas } = await admin
    .from('formas_pagamento_contrato')
    .select('tipo, forma_pagamento_id, valor_total, valor_entrada, valor_financiado, data_pagamento, numero_parcelas')
    .eq('contrato_id', contratoVenda.id)
    .order('created_at', { ascending: true });

  const vencPadrao = addDias(contratoVenda.data_sinal, DIAS_VENCIMENTO);
  const ehFinanciamento = (t?: string | null) => String(t ?? '').toLowerCase().includes('financiamento');
  const ehCredito = (t?: string | null) => ['crédito', 'credito'].includes(String(t ?? '').trim().toLowerCase());
  const parcelas: Parcela[] = [];
  let n = 0;
  // A entrada do financiamento é informativa no contrato (o Valor Faltante só
  // soma o valor financiado; a entrada é lançada à parte, como Pix/moto da troca
  // etc.). Por isso ela é coberta primeiro pelas demais formas e só o que sobrar
  // vira parcela — antes entrava inteira e duplicava o a receber (achado real
  // 2026-10-27, VND-R-1366 e outras ~24 vendas financiadas).
  let cobertoOutrasFormas = ((formas as any[]) || [])
    .filter((f) => !ehFinanciamento(f.tipo))
    .reduce((s, f) => s + nz(f.valor_total), 0);
  for (const f of ((formas as any[]) || [])) {
    const venc = typeof f.data_pagamento === 'string' && f.data_pagamento ? f.data_pagamento : vencPadrao;
    if (ehFinanciamento(f.tipo)) {
      const entradaInformada = nz(f.valor_entrada);
      const usadoDasOutras = Math.min(entradaInformada, cobertoOutrasFormas);
      cobertoOutrasFormas -= usadoDasOutras;
      const entrada = Math.round((entradaInformada - usadoDasOutras) * 100) / 100;
      const financiado = nz(f.valor_financiado);
      if (entrada > 0.005) parcelas.push({ numero_parcela: ++n, valor: entrada, tipo: 'parcelado', forma_pagamento_id: FORMA_PAGAMENTO_ID, data_vencimento: venc });
      if (financiado > 0) parcelas.push({ numero_parcela: ++n, valor: financiado, tipo: 'parcelado', forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, data_vencimento: venc });
    } else {
      const total = nz(f.valor_total);
      // Crédito parcelado (até 24x): uma parcela por mês a partir da data do pagamento, a
      // última absorve o arredondamento — mesma grade do CRM e do lançamento no SisFin.
      const qtd = ehCredito(f.tipo) ? Math.min(24, Math.max(1, Math.floor(nz(f.numero_parcelas)) || 1)) : 1;
      if (total > 0 && qtd > 1) {
        const base = Math.floor((total / qtd) * 100) / 100;
        const ultima = Math.round((total - base * (qtd - 1)) * 100) / 100;
        for (let i = 0; i < qtd; i++) {
          parcelas.push({
            numero_parcela: ++n,
            valor: i === qtd - 1 ? ultima : base,
            tipo: 'parcelado',
            forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID,
            data_vencimento: addMeses(venc, i),
          });
        }
      } else if (total > 0) {
        parcelas.push({ numero_parcela: ++n, valor: total, tipo: 'unico', forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID, data_vencimento: venc });
      }
    }
  }

  const receber = await upsertCompromisso(admin, {
    origem: 'venda',
    linkField: 'contrato_id',
    linkId: contratoVenda.id,
    empresaId,
    fornecedorId: at?.cliente_id ?? null,
    natureza: 'receita',
    planoContaId: eh0km ? PLANO_VENDA_NOVA : vendaRepasse ? PLANO_VENDA_REPASSE : PLANO_VENDA_USADA,
    centroCustoId: eh0km ? CC_MOTOS_NOVAS : CC_MOTOS_USADAS,
    observacoes: await obsMotoVendida(admin, atendimentoId),
    numeroPrefix: 'VND-R',
    parcelas,
    callerId,
  });

  const out: Record<string, unknown> = { receber };

  // Troca: a PAGAR pela(s) moto(s) que entra(m) como parte de pagamento.
  if (at?.interesse === 'trocar') {
    const { data: avs } = await admin.from('avaliacoes').select('id').eq('atendimento_id', atendimentoId);
    const vencTroca = addDias(contratoVenda.data_sinal, DIAS_VENCIMENTO);
    const valorVenda = parcelas.reduce((s, p) => s + p.valor, 0);
    out.troca = [];
    for (const avRow of ((avs as any[]) || [])) {
      (out.troca as unknown[]).push(await construirRepasse(admin, avRow.id, 'troca', vencTroca, callerId, valorVenda));
    }
    // Troca por 0km com bônus trade-in: contas a RECEBER da montadora.
    out.trade_in = [];
    for (const avRow of ((avs as any[]) || [])) {
      (out.trade_in as unknown[]).push(await construirTradeIn(admin, avRow.id, empresaId, eh0km, vencTroca, callerId));
    }
  }

  // Agregado marcado como troco: não é cobrado do cliente nem entra no total
  // (ver AgregadosContrato) — em vez disso, gera um compromisso de conta a
  // PAGAR ao cliente com o mesmo valor. Soma todos os agregados de troco do
  // contrato num único compromisso (não é um serviço, é dinheiro devido).
  // Soma também a sobra das formas de pagamento sobre o Valor Total
  // (contratos.troco_formas_pagamento, gravada pela tela do contrato).
  const { data: agsTroco } = await admin
    .from('contratos_agregados')
    .select('valor, descricao, observacoes')
    .eq('contrato_id', contratoVenda.id)
    .eq('troco', true);
  const trocoFormas = nz(contratoVenda.troco_formas_pagamento);
  const valorTroco = ((agsTroco as any[]) || []).reduce((s, a) => s + nz(a.valor), 0) + trocoFormas;
  if (valorTroco > 0.005) {
    const obsTroco = [
      ...((agsTroco as any[]) || []).map((a) => (a.observacoes || '').trim()),
      trocoFormas > 0.005 ? 'Troco das formas de pagamento' : '',
    ].filter(Boolean).join(' | ') || null;
    out.troco = await upsertCompromisso(admin, {
      origem: 'troco',
      linkField: 'contrato_id',
      linkId: contratoVenda.id,
      empresaId,
      fornecedorId: at?.cliente_id ?? null,
      natureza: 'despesa',
      planoContaId: eh0km ? PLANO_TROCO_NOVA : PLANO_TROCO_USADA,
      centroCustoId: eh0km ? CC_MOTOS_NOVAS : CC_MOTOS_USADAS,
      observacoes: obsTroco,
      numeroPrefix: 'TRC-D',
      parcelas: [{ numero_parcela: 1, valor: valorTroco, tipo: 'unico', forma_pagamento_id: FORMA_PAGAMENTO_ID, data_vencimento: vencPadrao }],
      callerId,
    });
  }

  return out;
}

/**
 * Recalcula o repasse do compromisso de COMPRA da moto quando um custo do
 * cliente é lançado/removido — inclusive depois da NF-e de compra (achado
 * PBP8964, 2026-10-07: oficina de R$ 650 lançada depois da NF não abateu).
 * Regra: repasse = fechamento − quitação − abatimentos do cliente (todos).
 * Mexe só nas parcelas de repasse NÃO pagas (a quitação, sempre boleto, e
 * parcelas pagas ficam como estão): a última parcela em aberto absorve a
 * diferença; sem parcela em aberto, cria uma (Pix, vencimento padrão).
 */
async function recalcularRepasseCompra(admin: any, avaliacaoId: string, callerId: string): Promise<Record<string, unknown>> {
  const { data: comp } = await admin
    .from('compromissos')
    .select('id, status_compromisso')
    .eq('avaliacao_id', avaliacaoId)
    .eq('origem', 'compra')
    .is('deleted_at', null)
    .not('status_compromisso', 'in', '("cancelada","cancelado")')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!comp?.id) return { status: 'sem_compromisso' };

  const { data: av } = await admin
    .from('avaliacoes')
    .select('atendimento_id, valor_fechamento, valor_quitacao')
    .eq('id', avaliacaoId)
    .maybeSingle();
  if (!av) return { status: 'avaliacao_nao_encontrada' };
  // Troca tem outra divisão (abate da venda / sobra / quitação) — não mexe aqui.
  const { data: at } = await admin.from('atendimentos_motos').select('interesse').eq('id', av.atendimento_id).maybeSingle();
  if ((at as any)?.interesse === 'trocar') return { status: 'troca_ignorada' };
  // Moto de terceiro dada no pagamento de outra venda: repasse não financeiro.
  const { data: tercRec } = await admin.from('atendimentos_motos').select('id').eq('troca_terceiro_avaliacao_id', avaliacaoId).limit(1).maybeSingle();
  const { data: contratoCompra } = await admin
    .from('contratos')
    .select('valor_fechamento, valor_quitacao, data_sinal')
    .eq('atendimento_id', av.atendimento_id)
    .eq('ipva_tipo', 'COMPRA')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const fechamento = nz(av.valor_fechamento ?? contratoCompra?.valor_fechamento);
  const quitacao = nz(av.valor_quitacao ?? contratoCompra?.valor_quitacao);
  const repasse = Math.round(Math.max(fechamento - quitacao - await abatimentosCliente(admin, avaliacaoId), 0) * 100) / 100;

  const { data: parcelasRaw } = await admin
    .from('compromissos_parcelas')
    .select('id, numero_parcela, valor, status_pagamento, forma_pagamento_id, observacoes')
    .eq('compromisso_id', comp.id);
  const parcelas = ((parcelasRaw as any[]) || []);
  const ehQuitAntiga = (p: any) => String(p.observacoes || '').toUpperCase() === OBS_PARCELA_QUITACAO || (!p.observacoes && p.forma_pagamento_id === FORMA_PAGAMENTO_BOLETO_ID);
  const repasseParc = parcelas.filter((p) => !ehQuitAntiga(p) && p.status_pagamento !== 'cancelado');
  const pago = repasseParc.filter((p) => p.status_pagamento === 'pago').reduce((s, p) => s + nz(p.valor), 0);
  const abertas = repasseParc.filter((p) => p.status_pagamento !== 'pago').sort((a, b) => a.numero_parcela - b.numero_parcela);
  const alvoAberto = Math.round((repasse - pago) * 100) / 100;
  const atualAberto = Math.round(abertas.reduce((s, p) => s + nz(p.valor), 0) * 100) / 100;
  if (Math.abs(alvoAberto - atualAberto) < 0.005) return { status: 'sem_alteracao', repasse };

  if (abertas.length === 0) {
    if (alvoAberto <= 0.005) return { status: 'sem_alteracao', repasse };
    await admin.from('compromissos_parcelas').insert({
      compromisso_id: comp.id,
      numero_parcela: Math.max(0, ...parcelas.map((p) => Number(p.numero_parcela))) + 1,
      valor: alvoAberto,
      data_vencimento: addDias(contratoCompra?.data_sinal, DIAS_VENCIMENTO),
      tipo: 'parcelado',
      forma_pagamento_id: FORMA_PAGAMENTO_ID,
      status_pagamento: 'em_aberto',
      observacoes: OBS_PARCELA_REPASSE,
      ...(tercRec ? { financeiro: false } : {}),
    });
  } else {
    const ultima = abertas[abertas.length - 1];
    const outras = atualAberto - nz(ultima.valor);
    const novoValor = Math.round((alvoAberto - outras) * 100) / 100;
    if (novoValor > 0.005) {
      await admin.from('compromissos_parcelas').update({ valor: novoValor }).eq('id', ultima.id);
    } else {
      await admin.from('compromissos_parcelas').delete().eq('id', ultima.id);
    }
  }

  const { data: depois } = await admin.from('compromissos_parcelas').select('status_pagamento').eq('compromisso_id', comp.id);
  const ativas = ((depois as any[]) || []).filter((p) => p.status_pagamento !== 'cancelado');
  await admin.from('compromissos')
    .update({ status_compromisso: ativas.length > 0 && ativas.every((p) => p.status_pagamento === 'pago') ? 'pago' : 'em_aberto', updated_by: callerId })
    .eq('id', comp.id);
  return { status: 'atualizado', repasse, antes: atualAberto, depois: alvoAberto };
}

/**
 * Quitação lançada/atualizada/removida no painel de Abatimentos (Pós-Compra ou
 * Intermediação Parte 2) ou na avaliação. Desde 2026-11-12 a quitação é um
 * compromisso SEPARADO, no nome do banco/consórcio (sincronizarCompromissoQuitacao).
 * Aqui também se acerta o repasse ao cliente/consignante, que é líquido da quitação:
 *  - consignada vendida: reprocessa o compromisso do consignante;
 *  - compra: recalcular_repasse; sem compromisso, a compra direta nasce aqui;
 *  - troca: a última parcela de repasse em aberto absorve a diferença.
 */
async function acaoQuitacao(admin: any, avaliacaoId: string, callerId: string): Promise<Record<string, unknown>> {
  const { data: av } = await admin
    .from('avaliacoes')
    .select('id, atendimento_id, tipo_aquisicao, valor_quitacao, valor_fechamento')
    .eq('id', avaliacaoId)
    .maybeSingle();
  if (!av) return { status: 'avaliacao_nao_encontrada' };

  if (av.tipo_aquisicao === 'consignada') {
    const { data: estC } = await admin.from('estoque_motos').select('atendimento_venda_id').eq('avaliacao_id', avaliacaoId)
      .not('atendimento_venda_id', 'is', null).limit(1).maybeSingle();
    if (estC?.atendimento_venda_id) {
      const consignante = await acaoConsignante(admin, estC.atendimento_venda_id, callerId);
      return { ...(consignante as any).quitacao ?? await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId), consignante };
    }
    return await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId);
  }

  const { data: comp } = await admin
    .from('compromissos')
    .select('id, origem')
    .eq('avaliacao_id', avaliacaoId)
    .in('origem', ['compra', 'troca'])
    .is('deleted_at', null)
    .not('status_compromisso', 'in', '("cancelada","cancelado")')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!comp?.id) {
    const { data: at } = av.atendimento_id
      ? await admin.from('atendimentos_motos').select('interesse').eq('id', av.atendimento_id).maybeSingle()
      : { data: null };
    const { data: terc } = await admin.from('atendimentos_motos').select('id').eq('troca_terceiro_avaliacao_id', avaliacaoId).limit(1).maybeSingle();
    if ((at as any)?.interesse === 'trocar' || terc) return await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId);
    const compra = await construirRepasse(admin, avaliacaoId, 'compra', null, callerId);
    return { ...((compra as any).quitacao ?? {}), compra };
  }

  // O banco primeiro (tira a parcela QUITAÇÃO antiga do compromisso da moto, se houver).
  const quitacao = await sincronizarCompromissoQuitacao(admin, avaliacaoId, callerId);

  let repasse: Record<string, unknown> = {};
  if (comp.origem === 'compra') {
    repasse = await recalcularRepasseCompra(admin, avaliacaoId, callerId);
  } else {
    // Troca: repasse = fechamento − quitação − abatimentos; a última parcela de
    // repasse em aberto absorve a diferença.
    const alvoRepasse = Math.round(Math.max(nz(av.valor_fechamento) - nz(av.valor_quitacao) - await abatimentosCliente(admin, avaliacaoId), 0) * 100) / 100;
    const { data: parcRaw } = await admin.from('compromissos_parcelas')
      .select('id, numero_parcela, valor, status_pagamento, observacoes, forma_pagamento_id').eq('compromisso_id', comp.id);
    const repParc = ((parcRaw as any[]) || []).filter((p) => p.status_pagamento !== 'cancelado'
      && String(p.observacoes || '').toUpperCase() !== OBS_PARCELA_QUITACAO);
    const atual = Math.round(repParc.reduce((s, p) => s + nz(p.valor), 0) * 100) / 100;
    const delta = Math.round((alvoRepasse - atual) * 100) / 100;
    const abertas = repParc.filter((p) => p.status_pagamento !== 'pago').sort((a, b) => a.numero_parcela - b.numero_parcela);
    const ultima = abertas[abertas.length - 1];
    if (Math.abs(delta) > 0.005 && ultima) {
      const novo = Math.round((nz(ultima.valor) + delta) * 100) / 100;
      if (novo > 0.005) await admin.from('compromissos_parcelas').update({ valor: novo }).eq('id', ultima.id);
      else await admin.from('compromissos_parcelas').delete().eq('id', ultima.id);
      repasse = { status: 'troca_ajustada', antes: nz(ultima.valor), depois: Math.max(novo, 0) };
    } else {
      repasse = { status: Math.abs(delta) > 0.005 ? 'troca_sem_repasse_em_aberto' : 'sem_alteracao' };
    }
  }
  return { ...quitacao, repasse };
}

/** Repasse ao consignante (venda de moto consignada): a PAGAR.
 *  Desde 2026-12-09 a PREVISÃO DE PAGAMENTO não é mais informada no processo (Intermediação Parte 2):
 *  é a data das formas de pagamento do contrato do consignante (a última, se houver mais de uma).
 *  Esta ação grava essa data na etapa e gera/atualiza o compromisso; cada mudança no compromisso
 *  (parcelas, valores, vencimentos, formas) fica no histórico do SISFIN e do BPM. */
async function acaoConsignante(admin: any, atendimentoId: string, callerId: string, callerName?: string | null): Promise<Record<string, unknown>> {
  const { data: cc } = await admin
    .from('contratos_consignante')
    .select('id, valor_repasse')
    .eq('atendimento_id', atendimentoId)
    .maybeSingle();

  const { data: formas } = cc?.id
    ? await admin
        .from('formas_pagamento_contrato')
        .select('tipo, forma_pagamento_id, valor_total, valor_entrada, valor_financiado, data_pagamento')
        .eq('contrato_consignante_id', cc.id)
        .order('created_at', { ascending: true })
    : { data: [] };

  const nomeCaller = callerName ?? await nomeUsuario(admin, callerId);
  const datasFormas = ((formas as any[]) || [])
    .map((f) => (typeof f.data_pagamento === 'string' ? f.data_pagamento.slice(0, 10) : ''))
    .filter(Boolean)
    .sort();
  let vencimento = datasFormas[datasFormas.length - 1] ?? '';
  if (vencimento) {
    await sincronizarPrevisaoPagamento(admin, atendimentoId, vencimento, callerId, nomeCaller);
  } else {
    // Sem forma com data: vale a previsão já gravada (vendas anteriores a 2026-12-09).
    const { data: prev } = await admin
      .from('pos_venda_processos')
      .select('data_conclusao')
      .eq('atendimento_id', atendimentoId)
      .eq('etapa', 'PREVISÃO DE PAGAMENTO')
      .maybeSingle();
    if (!prev?.data_conclusao) return { status: 'sem_previsao_pagamento' };
    vencimento = String(prev.data_conclusao).slice(0, 10);
  }

  const { data: est } = await admin
    .from('estoque_motos')
    .select('avaliacao_id')
    .eq('atendimento_venda_id', atendimentoId)
    .maybeSingle();

  // Quitação da moto consignada (avaliacoes.valor_quitacao, lançada no painel de
  // Abatimentos da Parte 2): a loja paga ao banco -> parcela QUITAÇÃO (boleto) neste
  // compromisso, e o repasse ao consignante cai no mesmo valor (pedido do usuário,
  // 2026-11-12). Se o contrato já tem um custo operacional de quitação do cliente,
  // o valor_repasse já veio líquido dela — não desconta de novo.
  let quitacao = 0;
  let quitacaoSemBanco = false;
  if (est?.avaliacao_id) {
    const { data: avQ } = await admin.from('avaliacoes').select('valor_quitacao, quitacao_instituicao_id').eq('id', est.avaliacao_id).maybeSingle();
    quitacao = Math.round(nz(avQ?.valor_quitacao) * 100) / 100;
    quitacaoSemBanco = quitacao > 0 && !avQ?.quitacao_instituicao_id;
  }
  let quitacaoJaNoContrato = false;
  if (cc?.id && quitacao > 0) {
    const { data: opsQ } = await admin.from('custos_operacionais').select('descricao, responsavel').eq('contrato_consignante_id', cc.id);
    quitacaoJaNoContrato = ((opsQ as any[]) || []).some((o) => String(o.responsavel || '').toLowerCase() === 'cliente' && /quita/i.test(String(o.descricao || '')));
  }
  const repasse = Math.round(Math.max(nz(cc?.valor_repasse) - (quitacaoJaNoContrato ? 0 : quitacao), 0) * 100) / 100;
  if (repasse <= 0) {
    return { status: 'sem_valor_repasse', quitacao: est?.avaliacao_id ? await sincronizarCompromissoQuitacao(admin, est.avaliacao_id, callerId) : null };
  }

  // Repasse: segue as formas de pagamento lançadas no contrato de intermediação
  // (cada uma na sua data; sem data = vencimento da PREVISÃO DE PAGAMENTO). O que
  // não estiver coberto por elas fica numa parcela Pix no vencimento da previsão.
  const itens: { valor: number; forma_pagamento_id: string; data_vencimento: string; observacoes?: string }[] = [];
  // Quitação: compromisso separado, no nome do banco (sincronizarCompromissoQuitacao).
  // Sem banco informado ainda, fica como parcela aqui (regra antiga) para não sumir.
  if (quitacaoSemBanco) itens.push({ valor: quitacao, forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, data_vencimento: vencimento, observacoes: OBS_PARCELA_QUITACAO });
  let cobertoFormas = 0;
  for (const f of ((formas as any[]) || [])) {
    const vencForma = typeof f.data_pagamento === 'string' && f.data_pagamento ? f.data_pagamento : vencimento;
    const valores = String(f.tipo ?? '').toLowerCase().includes('financiamento')
      ? [nz(f.valor_entrada), nz(f.valor_financiado)]
      : [nz(f.valor_total)];
    for (const v0 of valores) {
      // Formas do contrato limitadas ao repasse (já líquido da quitação).
      const v = Math.min(v0, Math.round((repasse - cobertoFormas) * 100) / 100);
      if (v <= 0.005) continue;
      itens.push({ valor: v, forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID, data_vencimento: vencForma });
      cobertoFormas += v;
    }
  }
  const restante = Math.round((repasse - cobertoFormas) * 100) / 100;
  if (restante > 0.005) itens.push({ valor: restante, forma_pagamento_id: FORMA_PAGAMENTO_ID, data_vencimento: vencimento });
  const tipoParcelas = itens.length > 1 ? 'parcelado' : 'unico';
  const parcelas: Parcela[] = itens.map((it, i) => ({ numero_parcela: i + 1, tipo: tipoParcelas, ...it, observacoes: it.observacoes ?? OBS_PARCELA_REPASSE }));

  let fornecedorId: string | null = null;
  let observacoes: string | null = null;
  if (est?.avaliacao_id) {
    const { data: avv } = await admin
      .from('avaliacoes')
      .select('atendimento_id, placa, marca:marca_id(nome), modelo:modelo_id(nome)')
      .eq('id', est.avaliacao_id)
      .maybeSingle();
    observacoes = obsMoto(nomeCat(avv?.marca), nomeCat(avv?.modelo), avv?.placa);
    if (avv?.atendimento_id) {
      const { data: ownerAt } = await admin
        .from('atendimentos_motos')
        .select('cliente_id')
        .eq('id', avv.atendimento_id)
        .maybeSingle();
      fornecedorId = ownerAt?.cliente_id ?? null;
    }
  }

  const { data: saleAt } = await admin
    .from('atendimentos_motos')
    .select('empresa_id')
    .eq('id', atendimentoId)
    .maybeSingle();
  const empresaId = saleAt?.empresa_id;
  if (!empresaId) return { status: 'sem_empresa' };

  const antes = await retratoRepasse(admin, atendimentoId);
  const resultado = await upsertCompromisso(admin, {
    origem: 'consignante',
    linkField: 'atendimento_id',
    linkId: atendimentoId,
    empresaId,
    fornecedorId,
    natureza: 'despesa',
    planoContaId: PLANO_INTERMEDIACAO,
    centroCustoId: CC_MOTOS_USADAS,
    observacoes,
    numeroPrefix: 'CPR-D',
    parcelas,
    callerId,
  });
  await registrarHistoricoRepasse(admin, atendimentoId, antes, await retratoRepasse(admin, atendimentoId), callerId, nomeCaller);

  const quitacaoBanco = est?.avaliacao_id ? await sincronizarCompromissoQuitacao(admin, est.avaliacao_id, callerId) : null;
  return { ...resultado, quitacao: quitacaoBanco };
}

// ---------------------------------------------------------------------------------------------
// Previsão de pagamento e histórico do repasse ao consignante (2026-12-09)
// ---------------------------------------------------------------------------------------------

const ETAPA_PREVISAO = 'PREVISÃO DE PAGAMENTO';
const dataBR = (d: string | null | undefined) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
const brl = (v: number) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Nome exibido no histórico (padrão do sistema: user_roles.nome do BPM). */
async function nomeUsuario(admin: any, userId: string): Promise<string | null> {
  const { data } = await admin
    .from('user_roles')
    .select('nome')
    .eq('user_id', userId)
    .eq('projeto_id', BPM_PROJETO_ID)
    .maybeSingle();
  return (data?.nome as string | undefined) || null;
}

/** Grava na etapa PREVISÃO DE PAGAMENTO (pós-venda da Parte 2) a data das formas de pagamento. */
async function sincronizarPrevisaoPagamento(admin: any, atendimentoId: string, venc: string, callerId: string, callerName: string | null) {
  const { data: et } = await admin
    .from('pos_venda_processos')
    .select('id, concluida, data_conclusao')
    .eq('atendimento_id', atendimentoId)
    .eq('etapa', ETAPA_PREVISAO)
    .maybeSingle();
  const anterior = et?.data_conclusao ? String(et.data_conclusao).slice(0, 10) : null;
  if (et?.concluida && anterior === venc) return;
  // Meio-dia UTC: a data não muda de dia em nenhum fuso do Brasil.
  const dataConclusao = `${venc}T12:00:00+00:00`;
  const { error } = et?.id
    ? await admin.from('pos_venda_processos').update({ concluida: true, data_conclusao: dataConclusao }).eq('id', et.id)
    : await admin.from('pos_venda_processos').insert({ atendimento_id: atendimentoId, etapa: ETAPA_PREVISAO, concluida: true, data_conclusao: dataConclusao });
  if (error) { console.error('previsão de pagamento', error); return; }
  await admin.from('status_history').insert({
    entity_type: 'pos_venda',
    entity_id: atendimentoId,
    status: anterior ? `Data da etapa alterada: ${ETAPA_PREVISAO}` : `Etapa concluída: ${ETAPA_PREVISAO}`,
    observacoes: anterior
      ? `De ${dataBR(anterior)} para ${dataBR(venc)} (data das formas de pagamento do contrato do consignante)`
      : `${dataBR(venc)} (data das formas de pagamento do contrato do consignante)`,
    changed_by: callerId,
    changed_by_name: callerName,
  });
}

type ParcelaRetrato = { numero: number; valor: number; vencimento: string; forma: string; status: string };
type RetratoRepasse = { id: string; numero: string | null; parcelas: ParcelaRetrato[] } | null;

/** Compromisso do repasse como está agora (para comparar antes × depois). */
async function retratoRepasse(admin: any, atendimentoId: string): Promise<RetratoRepasse> {
  const { data: c } = await admin
    .from('compromissos')
    .select('id, numero_compromisso')
    .eq('atendimento_id', atendimentoId)
    .eq('origem', 'consignante')
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!c?.id) return null;
  const { data: ps } = await admin
    .from('compromissos_parcelas')
    .select('numero_parcela, valor, data_vencimento, status_pagamento, forma:forma_pagamento_id(nome)')
    .eq('compromisso_id', c.id)
    .order('numero_parcela', { ascending: true });
  return {
    id: c.id,
    numero: c.numero_compromisso ?? null,
    parcelas: ((ps as any[]) || []).map((p) => ({
      numero: Number(p.numero_parcela),
      valor: Math.round(nz(p.valor) * 100) / 100,
      vencimento: String(p.data_vencimento ?? '').slice(0, 10),
      forma: nomeCat(p.forma) || '—',
      status: String(p.status_pagamento ?? ''),
    })),
  };
}

const descParcela = (p: ParcelaRetrato) => `${brl(p.valor)} em ${dataBR(p.vencimento)} (${p.forma})`;

/** O que mudou no compromisso, em frases ("Parcela 1: vencimento 09/12/2026 → 12/12/2026"). */
function mudancasRepasse(antes: NonNullable<RetratoRepasse>, depois: NonNullable<RetratoRepasse>): string[] {
  const linhas: string[] = [];
  const numeros = [...new Set([...antes.parcelas, ...depois.parcelas].map((p) => p.numero))].sort((a, b) => a - b);
  for (const n of numeros) {
    const a = antes.parcelas.find((p) => p.numero === n);
    const d = depois.parcelas.find((p) => p.numero === n);
    if (!a && d) { linhas.push(`Parcela ${n} incluída: ${descParcela(d)}`); continue; }
    if (a && !d) { linhas.push(`Parcela ${n} removida: ${descParcela(a)}`); continue; }
    if (!a || !d) continue;
    const partes: string[] = [];
    if (Math.abs(a.valor - d.valor) > 0.005) partes.push(`valor ${brl(a.valor)} → ${brl(d.valor)}`);
    if (a.vencimento !== d.vencimento) partes.push(`vencimento ${dataBR(a.vencimento)} → ${dataBR(d.vencimento)}`);
    if (a.forma !== d.forma) partes.push(`forma ${a.forma} → ${d.forma}`);
    if (partes.length) linhas.push(`Parcela ${n}: ${partes.join(', ')}`);
  }
  const total = (r: NonNullable<RetratoRepasse>) => r.parcelas.reduce((s, p) => s + p.valor, 0);
  if (linhas.length && Math.abs(total(antes) - total(depois)) > 0.005) linhas.push(`Total ${brl(total(antes))} → ${brl(total(depois))}`);
  return linhas;
}

/** Histórico da geração/alteração do compromisso: no SISFIN (compromisso) e no BPM (venda). */
async function registrarHistoricoRepasse(
  admin: any, atendimentoId: string, antes: RetratoRepasse, depois: RetratoRepasse, callerId: string, callerName: string | null,
) {
  if (!depois) return;
  let sisfin: { status: string; observacoes: string };
  let bpm: string;
  if (!antes) {
    const lista = depois.parcelas.map((p) => `Parcela ${p.numero}: ${descParcela(p)}`).join('; ');
    sisfin = { status: 'criado', observacoes: `COMPROMISSO GERADO PELO BPM (repasse ao consignante) — ${lista}` };
    bpm = `COMPROMISSO DO REPASSE GERADO${depois.numero ? ` (${depois.numero})` : ''}`;
  } else {
    const linhas = mudancasRepasse(antes, depois);
    if (!linhas.length) return;
    sisfin = { status: 'editado', observacoes: `COMPROMISSO EDITADO PELO BPM — ${linhas.join('; ')}` };
    bpm = `COMPROMISSO DO REPASSE ATUALIZADO${depois.numero ? ` (${depois.numero})` : ''}`;
  }
  const [r1, r2] = await Promise.all([
    admin.from('status_history_compromissos').insert({
      entity_id: depois.id,
      entity_type: 'compromissos',
      status: sisfin.status,
      changed_by: callerId,
      observacoes: sisfin.observacoes,
    }),
    admin.from('status_history').insert({
      entity_type: 'contrato_consignante',
      entity_id: atendimentoId,
      status: bpm,
      observacoes: sisfin.observacoes.replace(/^COMPROMISSO (GERADO|EDITADO) PELO BPM( \(repasse ao consignante\))? — /, ''),
      changed_by: callerId,
      changed_by_name: callerName,
    }),
  ]);
  if (r1.error) console.error('histórico SISFIN do repasse', r1.error);
  if (r2.error) console.error('histórico BPM do repasse', r2.error);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return jsonResponse({ error: 'Missing authorization header' }, 401);

  const admin: any = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  const asUser = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  );

  const { data: { user: caller }, error: authError } = await asUser.auth.getUser();
  if (authError || !caller) return jsonResponse({ error: 'Unauthorized' }, 401);

  const { data: roleData } = await admin
    .from('user_roles')
    .select('app_role, nome')
    .eq('user_id', caller.id)
    .eq('projeto_id', BPM_PROJETO_ID)
    .eq('ativo', true)
    .maybeSingle();
  if (!roleData) return jsonResponse({ error: 'Forbidden: usuário sem acesso a este sistema' }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Corpo da requisição inválido (JSON esperado)' }, 400);
  }

  const acao = body.acao;
  const atendimentoId = typeof body.atendimento_id === 'string' ? body.atendimento_id : '';
  const avaliacaoId = typeof body.avaliacao_id === 'string' ? body.avaliacao_id : '';

  try {
    if (acao === 'venda') {
      if (!atendimentoId) return jsonResponse({ error: 'atendimento_id é obrigatório' }, 400);
      return jsonResponse({ ok: true, ...(await acaoVenda(admin, atendimentoId, caller.id)) }, 200);
    }
    if (acao === 'compra') {
      if (!avaliacaoId) return jsonResponse({ error: 'avaliacao_id é obrigatório' }, 400);
      // Compromisso de compra só nasce com o CONTRATO DE COMPRA gerado — é a
      // geração do contrato que garante os dados obrigatórios (cliente,
      // valores, dados bancários quando a loja paga o cliente). Pedido do
      // usuário, 2026-10-15. Marcador: histórico pos_compra
      // 'contrato_compra_gerado' (gravado pelo ContratoCompraDialog antes de
      // chamar esta ação).
      const { data: contratoGerado } = await admin.from('status_history').select('id')
        .eq('entity_type', 'pos_compra').eq('entity_id', avaliacaoId).eq('status', 'contrato_compra_gerado')
        .limit(1).maybeSingle();
      if (!contratoGerado) {
        return jsonResponse({ error: 'Gere o contrato de compra antes de gerar o compromisso financeiro.', status: 'sem_contrato' }, 409);
      }
      return jsonResponse({ ok: true, compra: await construirRepasse(admin, avaliacaoId, 'compra', null, caller.id) }, 200);
    }
    if (acao === 'consignante') {
      if (!atendimentoId) return jsonResponse({ error: 'atendimento_id é obrigatório' }, 400);
      return jsonResponse({ ok: true, consignante: await acaoConsignante(admin, atendimentoId, caller.id, (roleData as any).nome ?? null) }, 200);
    }
    if (acao === 'quitacao') {
      if (!avaliacaoId) return jsonResponse({ error: 'avaliacao_id é obrigatório' }, 400);
      return jsonResponse({ ok: true, quitacao: await acaoQuitacao(admin, avaliacaoId, caller.id) }, 200);
    }
    if (acao === 'recalcular_repasse') {
      if (!avaliacaoId) return jsonResponse({ error: 'avaliacao_id é obrigatório' }, 400);
      return jsonResponse({ ok: true, repasse: await recalcularRepasseCompra(admin, avaliacaoId, caller.id) }, 200);
    }
    return jsonResponse({ error: "acao inválida (use 'venda' | 'compra' | 'consignante' | 'quitacao' | 'recalcular_repasse')" }, 400);
  } catch (e) {
    console.error('gerar-compromissos-proposta erro', e);
    return jsonResponse({ error: String((e as any)?.message || e) }, 500);
  }
});
