// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cancelarNfe, consultarNfe, emitirNfe, focusBaseUrl, mensagemErroFocus, type FocusAmbiente } from './focus.ts';
import { montarPayloadNfeCompra, brl, indicadorIeDestinatario, difalAplicavel, type RegraFiscal } from './payload.ts';
import { carregarOperacao, montarCenario, escolherRegra, comoRegrasPorImposto, natOpDe, type Operacao as OperacaoFiscal } from '../_shared/regras-fiscais.ts';
import { abatimentosCliente } from '../_shared/abatimentos-cliente.ts';
import { sincronizarCompromissoQuitacao } from '../_shared/quitacao-compromisso.ts';

const BPM_PROJETO_ID = 'd007a2c2-7576-4a60-ba1b-c506a9c4fcac';

// Planos de conta / centros de custo do compromisso financeiro (chaves fixas — validar com a contabilidade).
const PLANO_COMPRA_USADA = 'd16507df-9655-4677-8ed9-01398ce28239'; // 2.1.02 Compra de Motos Usadas (Parte de pagamento)
// Compra direta (cliente só vende a moto, sem troca) — 2.4.10. Pedido do usuário, 2026-11-12.
const PLANO_COMPRA_ESTOQUE = 'f85919fb-d575-46d8-a2fe-25618325f631'; // 2.4.10 Compra de Motos Usadas (Estoque)
// Transferência de produtos entre empresas (1.8.01 receita / 2.1.07 custo) — uma conta por centro de custo.
const PLANO_TRANSF_RECEITA_NOVA = 'aab0d1d1-ad07-471b-a682-ec9b4a14624b';  // 1.8.01, CC.101 motos novas
const PLANO_TRANSF_RECEITA_USADA = '5aece72b-3d5f-4f6d-ab35-8f8fbd66d387'; // 1.8.01, CC.102 motos usadas
const PLANO_TRANSF_CUSTO_NOVA = 'bd138f74-6fd6-49e6-bf3d-a63364b8137d';    // 2.1.07, CC.101 motos novas
const PLANO_TRANSF_CUSTO_USADA = '2d7e9636-5a69-4344-a0a7-df0bc4b0e40a';   // 2.1.07, CC.102 motos usadas
const PLANO_VENDA_USADA = 'c4f76d4e-bfd9-4ade-987e-4a0798603416';  // Venda de Motos Usadas (receita)
const PLANO_VENDA_NOVA = 'c155d12c-4f49-4592-be1c-63f515ff97d3';   // Venda de Motos Novas (receita)
const CC_MOTOS_USADAS = '7fe3888a-fd17-4c31-b78b-82a0af680ff3';    // CC.102 Venda de motos usadas
const CC_MOTOS_NOVAS = '30f457e2-d6b9-48c3-aca7-e45bbf0200df';     // CC.101 Venda de motos novas
// Moto de REPASSE (tipo_aquisicao='repasse'): funciona igual à própria, mas o
// financeiro vai pra plano próprio — pedido do usuário, 2026-10-15.
const PLANO_COMPRA_REPASSE = '9f15eccf-8da7-48da-916f-2d57e88271d1'; // 2.4.09 Compra de Motos Repasse (despesa)
const PLANO_VENDA_REPASSE = '4ad0a3d4-4306-4a3d-ac44-1e3cbb0a1b8d';  // 1.8.03 Venda de Motos Repasse (receita)

// Plano de contas do compromisso de compra/venda de seminova (2026-11-12):
//   compra (por avaliação): repasse -> 2.4.09; parte de pagamento (atendimento
//   de troca) -> 2.1.02 (o do cfg, retorna null); compra direta -> 2.4.10.
//   venda de seminova de repasse (por atendimento) -> 1.8.03.
// Centro de custo continua CC.102 (motos usadas). null = segue o plano do cfg.
async function planoContaRepasse(admin: any, cfg: OperacaoConfig, porAvaliacao: boolean, entityId: string): Promise<string | null> {
  if (cfg.planoContaId === PLANO_COMPRA_USADA && porAvaliacao) {
    const { data: av } = await admin.from('avaliacoes').select('tipo_aquisicao, atendimento_id').eq('id', entityId).maybeSingle();
    if ((av as any)?.tipo_aquisicao === 'repasse') return PLANO_COMPRA_REPASSE;
    const { data: at } = (av as any)?.atendimento_id
      ? await admin.from('atendimentos_motos').select('interesse').eq('id', (av as any).atendimento_id).maybeSingle()
      : { data: null };
    if ((at as any)?.interesse === 'trocar') return null;
    // Moto de terceiro dada como parte do pagamento de outra venda
    // (atendimentos_motos.troca_terceiro_avaliacao_id) também é parte de pagamento.
    const { data: terc } = await admin.from('atendimentos_motos').select('id')
      .eq('troca_terceiro_avaliacao_id', entityId).limit(1).maybeSingle();
    return terc ? null : PLANO_COMPRA_ESTOQUE;
  }
  if (cfg.planoContaId === PLANO_VENDA_USADA && !porAvaliacao) {
    const { data: est } = await admin.from('estoque_motos')
      .select('avaliacao:avaliacao_id(tipo_aquisicao)').eq('atendimento_venda_id', entityId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return (est as any)?.avaliacao?.tipo_aquisicao === 'repasse' ? PLANO_VENDA_REPASSE : null;
  }
  return null;
}

// Formas de pagamento fixas (tabela formas_pagamento) — repasse ao cliente / financiamento.
const FORMA_PAGAMENTO_ID = '63e1fff5-14d7-476c-b2da-e1ea173279a1'; // Pix
const FORMA_PAGAMENTO_BOLETO_ID = '7d0f2125-fedf-4a27-8ab0-be21fecaf642'; // Boleto
// Observação das parcelas de contas a pagar de compra/troca (identifica o que cada uma paga).
// Observação da parcela no compromisso de compra/troca — é o que o SisFin
// mostra na coluna Observação pra diferenciar quitação de repasse (2026-10-15).
const OBS_PARCELA_REPASSE = 'REPASSE';
const OBS_PARCELA_QUITACAO = 'QUITAÇÃO';

const DIAS_VENCIMENTO = 7;

// Transferência FAG -> MMATOS na troca (moto seminova entrando como parte de
// pagamento numa venda 0km da FAG, que só revende moto nova — ver
// EMPRESAS_SO_MOTO_NOVA no bpm-novo frontend). Destino fixo hoje; se outra
// empresa "só 0km" precisar do mesmo fluxo, generalizar para um mapa.
const FAG_EMPRESA_ID = '30496c3b-721f-4795-98fd-2785d3821f3b';
const MMATOS_FORNECEDOR_ID = '5e86c319-7bef-4508-8402-9ff12705f919'; // clientes_fornecedores (CNPJ 21.194.795/0001-96)

/** marca/modelo agora vem do catalogo via embed `marca:marca_id(nome)`.
 * Aceita tambem string crua (janela em que a coluna-ponte ainda existe). */
const nomeCat = (v: any): string | null =>
  (v && typeof v === 'object' ? (v.nome ?? null) : (v ?? null));

/**
 * Acha o clientes_fornecedores cujo CPF/CNPJ (sempre gravado só com dígitos)
 * bate com o CNPJ (com máscara) de uma empresa do grupo — usado pra achar o
 * "fornecedor"/destinatário certo numa transferência entre empresas (cada
 * lado do grupo já está cadastrado como cliente/fornecedor do outro).
 */
// Origem do ICMS (0–8) da moto 0km: a da NF-e de ENTRADA dessa moto (XML do fornecedor) — a moto
// nova importada pode vir com origem 1/2, e a venda/transferência/devolução tem que repetir a origem
// do produto. Acha a nota pelo vínculo (nfe_entradas.estoque_moto_nova_id) ou pelo chassi no XML e
// lê o <orig> do item (<det>) que tem esse chassi. Sem nota de entrada com XML, mantém 0 (o que
// sempre foi usado; é a origem da maioria das entradas). Achado 2026-09-29: 2 motos da FAG entraram
// com origem 1 e sairiam com 0.
async function origemMoto0km(admin: any, motoNovaId: string | null, chassi: string | null): Promise<number> {
  const ch = (chassi ?? '').trim().toUpperCase();
  let xml: string | null = null;
  if (motoNovaId) {
    const { data } = await admin.from('nfe_entradas').select('xml_raw').eq('estoque_moto_nova_id', motoNovaId)
      .like('xml_raw', '<%').order('data_emissao', { ascending: false }).limit(1);
    xml = (data ?? [])[0]?.xml_raw ?? null;
  }
  if (!xml && ch) {
    const { data } = await admin.from('nfe_entradas').select('xml_raw').ilike('xml_raw', `%${ch}%`)
      .is('ref_externa', null).order('data_emissao', { ascending: false }).limit(1);
    xml = (data ?? [])[0]?.xml_raw ?? null;
  }
  if (!xml) return 0;
  const dets = xml.split(/<det\b/).slice(1);
  const det = (ch && dets.find((d) => d.toUpperCase().includes(`<CHASSI>${ch}</CHASSI>`))) || (dets.length === 1 ? dets[0] : null);
  const orig = det?.match(/<orig>(\d)<\/orig>/)?.[1];
  return orig != null ? Number(orig) : 0;
}

async function fornecedorPorEmpresaId(admin: any, empresaId: string): Promise<string | null> {
  const { data: emp } = await admin.from('empresas').select('cnpj').eq('id', empresaId).maybeSingle();
  const cnpjDigits = String(emp?.cnpj ?? '').replace(/\D/g, '');
  if (!cnpjDigits) return null;
  // .maybeSingle() falha (silenciosamente, forn vira undefined) se houver mais
  // de uma linha com o mesmo CNPJ — achado real 2026-09-30 (MMATOS cadastrada
  // 2x, uma delas provavelmente duplicata por engano). Pega sempre a mais
  // antiga em vez de travar a transferência por causa de dado duplicado.
  const { data: forn } = await admin.from('clientes_fornecedores').select('id')
    .eq('cpf_cnpj', cnpjDigits).order('created_at', { ascending: true }).limit(1).maybeSingle();
  return forn?.id ?? null;
}

/**
 * Extrai os valores de ICMS-ST retido anteriormente da NF-e de ENTRADA da moto
 * 0km (grupo de ICMS do 1º item), para transcrever no `<ICMS60>` da NF de venda.
 * Cobre CST 60 (subgrupo "ST retido" explícito: vBCSTRet / vICMSSubstituto /
 * vICMSSTRet) e CST 10/30/70/90 (a NF de entrada reteve a ST na própria
 * operação: vBCST = base, vICMSST = ST retida, vICMS = ICMS próprio do substituto).
 */
function stRetidoDoXmlEntrada(xml: string): { bc: number; subst: number; ret: number } | null {
  if (!xml) return null;
  // Restringe ao bloco <imposto> do item pra não pegar <vICMS> dos totais.
  const bloco = xml.match(/<imposto>[\s\S]*?<\/imposto>/)?.[0] ?? xml;
  const num = (re: RegExp) => {
    const m = bloco.match(re);
    const v = m ? Number(m[1]) : NaN;
    return Number.isFinite(v) ? v : null;
  };
  let bc = num(/<vBCSTRet>([\d.]+)<\/vBCSTRet>/);
  let subst = num(/<vICMSSubstituto>([\d.]+)<\/vICMSSubstituto>/);
  let ret = num(/<vICMSSTRet>([\d.]+)<\/vICMSSTRet>/);
  if (bc == null) bc = num(/<vBCST>([\d.]+)<\/vBCST>/);
  if (ret == null) ret = num(/<vICMSST>([\d.]+)<\/vICMSST>/);
  if (subst == null) subst = num(/<vICMS>([\d.]+)<\/vICMS>/);
  if (!bc || !ret) return null;
  return { bc, subst: subst ?? 0, ret };
}

type Operacao = 'compra' | 'consignacao' | 'devolucao_consignacao' | 'devolucao_consignacao_transf' | 'venda_seminova' | 'venda_0km' | 'transferencia' | 'transferencia_saida' | 'transferencia_entrada' | 'transferencia_saida_0km' | 'transferencia_entrada_0km' | 'devolucao_compra' | 'devolucao_venda_seminova' | 'devolucao_venda_0km' | 'devolucao_transferencia' | 'devolucao_transferencia_0km';

// Operação original -> operação de devolução (undo pós-24h, ver CancelarNfeDialog
// no frontend). Uma NF original devolvida não conta mais como "já emitida em
// produção" pra bloquear uma nova emissão — o negócio foi desfeito.
// NÃO inclui 'consignacao' -> 'devolucao_consignacao': essa é a devolução
// simbólica do fluxo antigo (etapa normal da cadeia consignação -> devolução
// -> compra -> venda, não um "desfazer" pós-24h) — não deve liberar reemissão.
// 'consignacao' -> 'devolucao_consignacao_transf' SIM: na transferência de moto
// consignada a loja atual devolve ao cliente (5918/6918) e a loja de destino emite
// uma NOVA NF de consignação — a anterior, devolvida, não bloqueia a nova.
const DEVOLUCAO_DE: Partial<Record<Operacao, Operacao>> = {
  consignacao: 'devolucao_consignacao_transf',
  compra: 'devolucao_compra',
  venda_seminova: 'devolucao_venda_seminova',
  venda_0km: 'devolucao_venda_0km',
  transferencia_entrada: 'devolucao_transferencia',
  transferencia_entrada_0km: 'devolucao_transferencia_0km',
};

interface OperacaoConfig {
  refPrefix: string;
  /** Rótulo da operação nas mensagens (a natureza fiscal vem de operacaoFiscal). */
  naturezaDescricao: string;
  /** Família de CFOPs no SisFin (1 natureza por CFOP) — ver _shared/regras-fiscais.ts. */
  operacaoFiscal: OperacaoFiscal;
  /** Venda: moto usada (seminova) x nova — separa as regras do mesmo CFOP. */
  bemUsado?: boolean;
  statusEntity: string;
  statusHist: string;
  /** Sem etapaTable/etapa (ex.: devolução simbólica) — pula o upsert de checklist. */
  etapaTable?: string;
  etapa?: string;
  avStatusField: string | null;
  avStatusEmAndamento: string;
  /** Status pra onde o processo volta se a NF for cancelada (só reverte se o
   *  status atual ainda for `avStatusEmAndamento` — não mexe em status setado
   *  manualmente por outro caminho, ex.: "pausado"). */
  avStatusAoCancelar?: string;
  criaCompromisso: boolean;
  /** 'pagar' (compra/troca) ou 'receber' (venda). Só relevante se criaCompromisso. */
  compromissoTipo?: 'pagar' | 'receber';
  planoContaId?: string;
  centroCustoId?: string;
  /** 'avaliacao' (entrada) ou 'atendimento' (venda) */
  keyBy: 'avaliacao' | 'atendimento' | 'estoque_moto_nova';
}

const CFG: Record<Operacao, OperacaoConfig> = {
  compra: {
    refPrefix: 'compra',
    naturezaDescricao: 'Compra de moto seminova',
    operacaoFiscal: 'compra',
    bemUsado: true,
    statusEntity: 'pos_compra',
    statusHist: 'nfe_compra_emitida',
    etapaTable: 'pos_compra_processos',
    etapa: 'NF EMITIDA',
    avStatusField: 'pos_compra_status',
    avStatusEmAndamento: 'em_andamento',
    criaCompromisso: true,
    compromissoTipo: 'pagar',
    planoContaId: PLANO_COMPRA_USADA,
    centroCustoId: CC_MOTOS_USADAS,
    keyBy: 'avaliacao',
  },
  consignacao: {
    refPrefix: 'consignacao',
    naturezaDescricao: 'Entrada em consignação',
    operacaoFiscal: 'entrada_consignacao',
    statusEntity: 'consignacao',
    statusHist: 'nfe_consignacao_emitida',
    etapaTable: 'consignacao_processos',
    etapa: 'NF EMITIDA',
    avStatusField: 'consignacao_status',
    avStatusEmAndamento: 'concluido',
    avStatusAoCancelar: 'em_aberto',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  // Devolução simbólica da moto ao consignante (saída, referenciando a NF de
  // entrada em consignação) — 1º passo para transformar consignação em compra,
  // antes de vender a moto como estoque próprio. Sem etapa de checklist própria
  // (não aparece em consignacao_processos) e sem compromisso financeiro (não há
  // movimentação de caixa real).
  devolucao_consignacao: {
    refPrefix: 'devolucao',
    naturezaDescricao: 'Devolução Simbólica de Consignação',
    operacaoFiscal: 'devolucao_consignacao',
    statusEntity: 'consignacao',
    statusHist: 'nfe_devolucao_consignacao_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  // Transferência de moto consignada (pedido do usuário, 2026-11-24): a empresa que
  // está com a consignação devolve a moto ao cliente (CFOP 5918/6918, "como se o
  // cliente tivesse desistido") e a loja de destino emite uma NOVA NF de consignação
  // (operação 'consignacao' com transferencia_destino_loja_id). Vale para qualquer
  // destino, inclusive empresa de CNPJ diferente. Sem compromisso financeiro.
  devolucao_consignacao_transf: {
    refPrefix: 'devconsigtransf',
    naturezaDescricao: 'Devolução de Consignação (transferência)',
    operacaoFiscal: 'devolucao_consignacao',
    statusEntity: 'consignacao',
    statusHist: 'nfe_devolucao_consignacao_transf_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  // Transferência interna FAG -> MMATOS da moto seminova que entrou numa
  // troca (a FAG só revende 0km, não pode ficar com ela em estoque próprio).
  // Não é uma venda de verdade: sem etapa de checklist própria e sem
  // compromisso financeiro (mesma forma de devolucao_consignacao).
  transferencia: {
    refPrefix: 'transferencia',
    naturezaDescricao: 'TRANSFERÊNCIA ENTRE EMPRESAS',
    // FAG -> MMATOS: empresas de raízes de CNPJ diferentes -> família
    // "transferencia_empresas" do catálogo (5949 interna / 6912 interestadual),
    // a mesma da transferência de estoque entre empresas diferentes. Era
    // 'outra_saida', que deixou de existir no catálogo cfops (o 5949 foi pra
    // transferencia_empresas) — desde 2026-09-24 a NF dava "Operação
    // outra_saida sem CFOPs no catálogo" (achado real 2026-10-16, BVL8H24).
    operacaoFiscal: 'transferencia_empresas',
    statusEntity: 'pos_compra',
    statusHist: 'nfe_transferencia_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  // Transferência de estoque entre empresas do grupo (ação da tela de Estoque,
  // não do pós-venda) — sempre 2 NF-e's espelhadas: a origem emite a SAÍDA
  // (natureza "transferência de mercadoria", CFOP 5152/6152) e, só depois dela
  // autorizar em produção, o DESTINO emite a ENTRADA (CFOP 1152/2152) pra
  // formalizar o recebimento. Nenhuma das duas é venda de verdade: sem etapa
  // de checklist própria e sem compromisso financeiro (mesmo padrão de
  // devolucao_consignacao/transferencia). Diferente de `transferencia` (FAG->
  // MMATOS, natureza dedicada por fora do CFOP padrão): aqui é o CFOP comum de
  // transferência entre filiais do mesmo grupo (mesma raiz de CNPJ).
  transferencia_saida: {
    refPrefix: 'transferencia-saida',
    naturezaDescricao: 'TRANSFERÊNCIA DE MERCADORIA ADQ. OU REC. DE TERCEIROS',
    operacaoFiscal: 'transferencia',
    statusEntity: 'pos_compra',
    statusHist: 'nfe_transferencia_saida_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  transferencia_entrada: {
    refPrefix: 'transferencia-entrada',
    naturezaDescricao: 'TRANSFERÊNCIA P/ COMERCIALIZAÇÃO',
    operacaoFiscal: 'transferencia',
    statusEntity: 'pos_compra',
    statusHist: 'nfe_transferencia_entrada_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  // Mesma ideia de transferencia_saida/transferencia_entrada, mas pra moto
  // 0km (estoque_motos_novas, chaveada por estoque_moto_nova_id — não tem
  // avaliacao nem atendimento próprio enquanto está só em estoque).
  transferencia_saida_0km: {
    refPrefix: 'transferencia-saida-0km',
    naturezaDescricao: 'TRANSFERÊNCIA DE MERCADORIA ADQ. OU REC. DE TERCEIROS',
    operacaoFiscal: 'transferencia',
    statusEntity: 'estoque_0km',
    statusHist: 'nfe_transferencia_saida_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'estoque_moto_nova',
  },
  transferencia_entrada_0km: {
    refPrefix: 'transferencia-entrada-0km',
    naturezaDescricao: 'TRANSFERÊNCIA P/ COMERCIALIZAÇÃO',
    operacaoFiscal: 'transferencia',
    statusEntity: 'estoque_0km',
    statusHist: 'nfe_transferencia_entrada_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'estoque_moto_nova',
  },
  venda_seminova: {
    refPrefix: 'venda',
    naturezaDescricao: 'Venda de moto seminova',
    operacaoFiscal: 'venda',
    bemUsado: true,
    statusEntity: 'pos_venda',
    statusHist: 'nfe_venda_emitida',
    etapaTable: 'pos_venda_processos',
    etapa: 'NF-E DE VENDA',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: true,
    compromissoTipo: 'receber',
    planoContaId: PLANO_VENDA_USADA,
    centroCustoId: CC_MOTOS_USADAS,
    keyBy: 'atendimento',
  },
  venda_0km: {
    refPrefix: 'venda',
    naturezaDescricao: 'Venda de moto 0km',
    operacaoFiscal: 'venda',
    bemUsado: false,
    statusEntity: 'pos_venda',
    statusHist: 'nfe_venda_emitida',
    etapaTable: 'pos_venda_processos',
    etapa: 'NF-E DE VENDA',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: true,
    compromissoTipo: 'receber',
    planoContaId: PLANO_VENDA_NOVA,
    centroCustoId: CC_MOTOS_NOVAS,
    keyBy: 'atendimento',
  },
  // Devolução pós-24h: a SEFAZ só aceita cancelamento até 24h da autorização
  // (janela nacional, Ajuste SINIEF) — depois disso, desfazer uma operação só
  // com uma NF-e de devolução nova, referenciando a original via NFref. Não
  // cria compromisso PRÓPRIO (criaCompromisso: false — sem movimentação de
  // caixa real nessa NF de devolução), mas cancela o compromisso da NF
  // ORIGINAL que está sendo devolvida (ver cancelarCompromissosDaNf, chamado
  // com devolucaoOrigemNf.id) — mesmo efeito que o Cancelar já dá. Parcelas já
  // pagas ficam como estão, avisado na resposta. CFOP/natureza ainda
  // incompletos no cadastro fiscal (ver docs-fiscal-299/pendencias.md §2.61) —
  // a validação de regras incompletas já existente bloqueia a emissão real até
  // isso ser corrigido; o código abaixo já fica pronto pra funcionar assim que
  // o cadastro for revisado.
  devolucao_compra: {
    refPrefix: 'devolucao-compra',
    naturezaDescricao: 'Devolução de compra p/ comercialização',
    operacaoFiscal: 'devolucao_compra',
    statusEntity: 'pos_compra',
    statusHist: 'nfe_devolucao_compra_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  devolucao_venda_seminova: {
    refPrefix: 'devolucao-venda',
    naturezaDescricao: 'Devolução de venda de mercadoria adquirida ou recebida de terceiros',
    operacaoFiscal: 'devolucao_venda',
    bemUsado: true,
    statusEntity: 'pos_venda',
    statusHist: 'nfe_devolucao_venda_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'atendimento',
  },
  devolucao_venda_0km: {
    refPrefix: 'devolucao-venda',
    naturezaDescricao: 'Devolução de venda de mercadoria adquirida ou recebida de terceiros em operação com mercadoria sujeita a ST',
    operacaoFiscal: 'devolucao_venda',
    bemUsado: false,
    statusEntity: 'pos_venda',
    statusHist: 'nfe_devolucao_venda_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'atendimento',
  },
  // Devolução de transferência entre empresas: do ponto de vista fiscal,
  // desfazer uma transferência-entrada já registrada é equivalente a devolver
  // uma compra (mesmo CFOP 5202/6202, mesma natureza "devolucao_compra") — o
  // destino devolve pra origem o que "recebeu" dela.
  devolucao_transferencia: {
    refPrefix: 'devolucao-transferencia',
    naturezaDescricao: 'Devolução de compra p/ comercialização',
    operacaoFiscal: 'devolucao_compra',
    statusEntity: 'pos_compra',
    statusHist: 'nfe_devolucao_transferencia_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'avaliacao',
  },
  devolucao_transferencia_0km: {
    refPrefix: 'devolucao-transferencia',
    naturezaDescricao: 'Devolução de compra p/ comercialização',
    operacaoFiscal: 'devolucao_compra',
    statusEntity: 'estoque_0km',
    statusHist: 'nfe_devolucao_transferencia_emitida',
    avStatusField: null,
    avStatusEmAndamento: '',
    criaCompromisso: false,
    keyBy: 'estoque_moto_nova',
  },
};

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

/** Mapeia o status da Focus para o status_check da tabela nfe_entradas. */
function mapStatus(focusStatus: string | undefined): string {
  switch (focusStatus) {
    case 'autorizado':
      return 'processada';
    case 'cancelado':
      return 'cancelada';
    case 'processando_autorizacao':
    case 'processando_cancelamento':
      return 'processando_itens';
    case 'erro_autorizacao':
    case 'denegado':
      return 'erro';
    default:
      return 'validando';
  }
}

/**
 * Cancela os compromissos financeiros (contas a pagar/receber) vinculados a
 * uma NF-e (`nfe_entrada_id`). Parcelas já pagas ficam como estão (houve
 * baixa real — acerto/estorno manual); as demais viram 'cancelado'. Usada
 * tanto no cancelamento (SEFAZ, até 24h) quanto na devolução (pós-24h) —
 * pedido do usuário, 2026-09-29: "NF canceladas e devolvidas, cancelam o
 * compromissos a pagar ou receber" — devolve a contagem de parcelas pagas
 * pra avisar o usuário.
 */
async function cancelarCompromissosDaNf(admin: any, nfeEntradaId: string): Promise<number> {
  const { data: compsNf } = await admin
    .from('compromissos').select('id').eq('nfe_entrada_id', nfeEntradaId).is('deleted_at', null);
  const compIds = ((compsNf as any[]) || []).map((c) => c.id);
  if (compIds.length === 0) return 0;
  await admin.from('compromissos')
    .update({ status_compromisso: 'cancelada' })
    .in('id', compIds);
  await admin.from('compromissos_parcelas')
    .update({ status_pagamento: 'cancelado', data_pagamento: null, valor_juros: 0, valor_desconto: 0 })
    .in('compromisso_id', compIds)
    .neq('status_pagamento', 'pago');
  const { count } = await admin.from('compromissos_parcelas')
    .select('id', { count: 'exact', head: true })
    .in('compromisso_id', compIds)
    .eq('status_pagamento', 'pago');
  return count ?? 0;
}

// Devoluções pós-24h que têm efeito de negócio além da própria NF.
const TIPOS_DEVOLUCAO_COM_EFEITO = new Set([
  'devolucao_compra', 'devolucao_venda_seminova', 'devolucao_venda_0km',
  'devolucao_transferencia', 'devolucao_transferencia_0km',
]);

/**
 * NF-e original de uma devolução (a que está sendo devolvida), pro caminho do
 * consultar — no emitir ela vem de validarOrigemDevolucao. Mesmo mapeamento
 * operação de devolução -> operação/chave da original; a mais recente
 * autorizada em produção ANTES da própria devolução.
 */
async function buscarNfOriginalDaDevolucao(
  admin: any,
  tipo: string,
  p: { avaliacaoId: string; atendimentoId: string; entityId: string; antesDe: string },
): Promise<{ id: string; transferencia_par_id: string | null } | null> {
  const mapa: Record<string, [string, string | null, string]> = {
    devolucao_compra: ['avaliacao_id', p.avaliacaoId, 'compra'],
    devolucao_venda_seminova: ['atendimento_id', p.atendimentoId, 'venda_seminova'],
    devolucao_venda_0km: ['atendimento_id', p.atendimentoId, 'venda_0km'],
    devolucao_transferencia: ['avaliacao_id', p.avaliacaoId, 'transferencia_entrada'],
    devolucao_transferencia_0km: ['estoque_moto_nova_id', p.entityId, 'transferencia_entrada_0km'],
  };
  const m = mapa[tipo];
  if (!m || !m[1]) return null;
  const { data } = await admin
    .from('nfe_entradas').select('id, transferencia_par_id')
    .eq(m[0], m[1]).eq('operacao', m[2]).eq('status', 'processada').eq('ambiente', 'producao')
    .lt('created_at', p.antesDe)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data ? { id: data.id, transferencia_par_id: data.transferencia_par_id ?? null } : null;
}

/**
 * Efeitos de negócio de uma NF-e de devolução autorizada em PRODUÇÃO: cancela o
 * compromisso da NF original, devolve/retira a moto, marca o atendimento como
 * perdido. Chamada nos dois caminhos em que a autorização chega — resposta
 * síncrona do emitir e polling do consultar. Achado real 2026-10-08 (OVQ1H52,
 * devolução NF 7331): autorizada via consultar, só o emitir aplicava estes
 * efeitos — compromisso VND-R ficou em aberto e a moto continuou "vendido".
 * Devolve a contagem de parcelas já pagas (não estornadas) pra avisar o usuário.
 */
async function aplicarEfeitosDevolucao(
  admin: any,
  p: {
    tipo: string; entityId: string; avaliacaoId: string; atendimentoId: string; estoqueMoto: any;
    origemNf: { id?: string | null; transferencia_par_id?: string | null } | null;
    callerId: string; callerName: string | null;
  },
): Promise<number> {
  const { tipo, entityId, avaliacaoId, atendimentoId, estoqueMoto, origemNf: devolucaoOrigemNf, callerId, callerName } = p;
  let parcelasPagas = 0;
  // Pedido do usuário, 2026-09-29: "NF canceladas e devolvidas, cancelam o
  // compromissos a pagar ou receber" — a devolução pós-24h não cria
  // compromisso próprio (semPagamentoReal), mas precisa cancelar o da NF
  // ORIGINAL que está sendo devolvida (devolucaoOrigemNf.id), mesmo efeito
  // que o Cancelar já dá (ver cancelarCompromissosDaNf/aplicarCancelamento).
  if ((tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_venda_0km') && devolucaoOrigemNf?.id) {
    parcelasPagas = await cancelarCompromissosDaNf(admin, devolucaoOrigemNf.id);
  }
  // Devolução de transferência: referencia a NF de ENTRADA; as contas a pagar/receber da
  // transferência entre empresas estão vinculadas à SAÍDA, o par dela (transferencia_par_id).
  if ((tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km') && devolucaoOrigemNf?.transferencia_par_id) {
    parcelasPagas = await cancelarCompromissosDaNf(admin, devolucaoOrigemNf.transferencia_par_id);
  }
  // Devolução de venda 0km: a moto some da venda e volta a ficar disponível
  // no estoque de quem a vendeu (mesmo efeito de "perder a venda" já usado
  // em marcarAtendimentoPerdido/reverterEstoqueVenda no frontend).
  // Achado real 2026-09-29 (chassi 95V7G00AATM000017): faltava marcar o
  // atendimento como "perdido" — Pós-Venda e Intermediação filtram por
  // `atendimentos_motos.situacao = 'vendido'` (ver PosVendaTab.tsx/
  // IntermediacacaoTab.tsx), então o atendimento continuava aparecendo nas
  // duas telas mesmo com a venda desfeita.
  if (tipo === 'devolucao_venda_0km') {
    const idEstoque = estoqueMoto?.moto_nova_id;
    if (idEstoque) {
      await admin.from('estoque_motos_novas').update({
        status: 'disponivel',
        atendimento_venda_id: null,
        data_venda: null,
        valor_venda: null,
        valor_sinal: null,
      }).eq('id', idEstoque);
    }
    if (atendimentoId) {
      await admin.from('atendimentos_motos').update({ situacao: 'perdido' }).eq('id', atendimentoId);
      await admin.from('status_history').insert({
        entity_type: 'showroom',
        entity_id: atendimentoId,
        status: 'perdido',
        changed_by: callerId,
        changed_by_name: callerName,
        observacoes: 'Venda desfeita por devolução de NF-e.',
      });
    }
  }
  // Devolução de venda SEMINOVA: a venda é desfeita e a moto volta pro estoque
  // (ver desfazerVendaSeminova).
  if (tipo === 'devolucao_venda_seminova' && estoqueMoto?.id) {
    await desfazerVendaSeminova(admin, {
      estoqueMotoId: estoqueMoto.id,
      atendimentoId,
      motivo: 'Venda desfeita por devolução de NF-e.',
      callerId,
      callerName,
    });
  }
  // Devolução de compra: a compra foi desfeita — a moto volta pro vendedor
  // original. Mesmo efeito do "Marcar como Perdido" do Pós-Compra
  // (marcarAquisicaoRetirada em src/lib/atendimentoCascata.ts):
  // - estoque: vira "retirada" (antes era DELETE, mas o trigger
  //   trg_bloquear_exclusao_com_nfe barra apagar moto com NF-e de produção —
  //   o delete falhava calado e a moto ficava no estoque; achado real
  //   2026-10-15, SDE5A72, devolução da NF 7340);
  // - avaliação: situação/pós-compra/preparação "perdido" (sai do Pós-Compra,
  //   da Preparação e dos relatórios) + etapas abertas do pós-compra concluídas;
  // - histórico da avaliação e do estoque.
  // O atendimento NÃO é tocado: numa troca ele é a venda de outra moto, que a
  // devolução da compra da moto de troca não desfaz.
  if (tipo === 'devolucao_compra' && avaliacaoId) {
    let numeroOriginal: string | null = null;
    if (devolucaoOrigemNf?.id) {
      const { data: nfOrig } = await admin.from('nfe_entradas').select('numero').eq('id', devolucaoOrigemNf.id).maybeSingle();
      numeroOriginal = (nfOrig as any)?.numero != null ? String((nfOrig as any).numero) : null;
    }
    const motivo = `Compra desfeita por devolução de NF-e${numeroOriginal ? ` (NF de compra nº ${numeroOriginal})` : ''}.`;
    const { data: estoqueItem } = await admin.from('estoque_motos').select('id').eq('avaliacao_id', avaliacaoId).maybeSingle();
    if (estoqueItem?.id) {
      const { error: eEst } = await admin.from('estoque_motos').update({ status: 'retirada', observacoes: motivo }).eq('id', estoqueItem.id);
      if (eEst) console.error('[devolucao_compra] estoque_motos -> retirada', eEst.message);
      await admin.from('status_history').insert({
        entity_type: 'estoque', entity_id: estoqueItem.id, status: 'RETIRADA',
        changed_by: callerId, changed_by_name: callerName, observacoes: motivo,
      });
    }
    const { error: eAv } = await admin.from('avaliacoes').update({
      situacao: 'perdido',
      pos_compra_status: 'perdido',
      preparacao_status: 'perdido',
    }).eq('id', avaliacaoId);
    if (eAv) console.error('[devolucao_compra] avaliacoes -> perdido', eAv.message);
    await admin.from('status_history').insert({
      entity_type: 'avaliacao', entity_id: avaliacaoId, status: 'perdido',
      changed_by: callerId, changed_by_name: callerName, observacoes: motivo,
    });
    await admin.from('pos_compra_processos')
      .update({ concluida: true, data_conclusao: new Date().toISOString() })
      .eq('avaliacao_id', avaliacaoId).eq('concluida', false);
  }
  // Devolução de transferência: a moto volta pra loja/empresa de ORIGEM da
  // transferência original (achada pela NF de saída correspondente) — efeito
  // inverso do que a entrada fez. Mesmo helper usado no cancelamento dentro
  // das 24h (ver aplicarCancelamento/resolverLojaOrigemTransferencia).
  if (tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km') {
    const eh0kmTransf = tipo === 'devolucao_transferencia_0km';
    const fkValOrigem = eh0kmTransf ? entityId : avaliacaoId;
    const origem = await resolverLojaOrigemTransferencia(admin, eh0kmTransf, fkValOrigem);
    if (origem) {
      const motivoRevert = 'Venda desfeita — a entrada da transferência de estoque desta moto foi devolvida, e ela retornou para a empresa de origem.';
      if (eh0kmTransf) {
        await admin.from('estoque_motos_novas')
          .update({ loja_id: origem.lojaId, empresa_id: origem.empresaOrigem })
          .eq('id', entityId);
        await reverterAtendimentoVendaSeTiver(admin, true, entityId, {
          callerId, callerName, motivo: motivoRevert,
        });
      } else {
        await admin.from('estoque_motos').update({ loja_id: origem.lojaId }).eq('avaliacao_id', avaliacaoId);
        const { data: estSeminova } = await admin.from('estoque_motos').select('id').eq('avaliacao_id', avaliacaoId).maybeSingle();
        if (estSeminova?.id) {
          await reverterAtendimentoVendaSeTiver(admin, false, estSeminova.id, {
            callerId, callerName, motivo: motivoRevert,
          });
        }
      }
    }
    await recalcularDemonstracao(admin, eh0kmTransf, fkValOrigem);
  }
  return parcelasPagas;
}

// NF-e de SAÍDA de transferência de moto entre empresas do grupo — a que gera o financeiro.
const OPERACOES_SAIDA_TRANSFERENCIA = new Set(['transferencia', 'transferencia_saida', 'transferencia_saida_0km']);

/**
 * Transferência de moto entre EMPRESAS DIFERENTES (raiz de CNPJ diferente) gera o financeiro
 * dos dois lados — pedido do usuário, 2026-10-02: conta a RECEBER na empresa de origem
 * (emitente da NF de saída) e conta a PAGAR na de destino (destinatário), mesmo valor, à vista
 * (vencimento = data da NF). Matriz x filial (mesma raiz, ex.: FLN <-> POA) não gera nada.
 * Roda só com a NF de saída autorizada em PRODUÇÃO; as duas contas ficam vinculadas a ela
 * (`nfe_entrada_id`), então cancelar a saída cancela as duas (cancelarCompromissosDaNf) e a
 * devolução da transferência também (ver bloco das devoluções). Idempotente.
 */
async function gerarCompromissosTransferenciaEntreEmpresas(admin: any, nfeSaidaId: string, callerId: string) {
  const { data: nf } = await admin.from('nfe_entradas')
    .select('id, operacao, status, ambiente, empresa_id, fornecedor_id, valor_total, numero, data_emissao, avaliacao_id, estoque_moto_nova_id')
    .eq('id', nfeSaidaId).maybeSingle();
  if (!nf || nf.status !== 'processada' || nf.ambiente !== 'producao' || !OPERACOES_SAIDA_TRANSFERENCIA.has(nf.operacao)) return;
  const valor = Number(nf.valor_total ?? 0);
  if (!(valor > 0) || !nf.empresa_id || !nf.fornecedor_id) return;

  const { data: ja } = await admin.from('compromissos').select('id')
    .eq('nfe_entrada_id', nf.id).eq('origem', 'transferencia').limit(1);
  if ((ja as any[] | null)?.length) return;

  const digitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
  const { data: empresas } = await admin.from('empresas').select('id, nome, cnpj');
  const origem = ((empresas || []) as any[]).find((e) => e.id === nf.empresa_id);
  const { data: destinatario } = await admin.from('clientes_fornecedores').select('cpf_cnpj').eq('id', nf.fornecedor_id).maybeSingle();
  const cnpjDestino = digitos(destinatario?.cpf_cnpj);
  const destino = ((empresas || []) as any[]).find((e) => cnpjDestino && digitos(e.cnpj) === cnpjDestino);
  if (!origem || !destino) {
    console.warn('transferência sem empresa de origem/destino resolvida — compromissos não gerados', nf.id);
    return;
  }
  if (digitos(origem.cnpj).slice(0, 8) === digitos(destino.cnpj).slice(0, 8)) return; // matriz x filial

  const fornecedorOrigem = await fornecedorPorEmpresaId(admin, origem.id);
  if (!fornecedorOrigem) {
    console.warn(`empresa ${origem.nome} sem cadastro em clientes_fornecedores — conta a pagar da transferência não gerada`, nf.id);
  }

  const eh0km = nf.operacao === 'transferencia_saida_0km';
  let obs: string | null = null;
  if (eh0km && nf.estoque_moto_nova_id) {
    const { data: m } = await admin.from('estoque_motos_novas')
      .select('chassi, marca:marca_id(nome), modelo:modelo_id(nome)').eq('id', nf.estoque_moto_nova_id).maybeSingle();
    obs = [nomeCat((m as any)?.marca), nomeCat((m as any)?.modelo), (m as any)?.chassi].filter(Boolean).join(' - ') || null;
  } else if (nf.avaliacao_id) {
    const { data: a } = await admin.from('avaliacoes')
      .select('placa, marca:marca_id(nome), modelo:modelo_id(nome)').eq('id', nf.avaliacao_id).maybeSingle();
    obs = [nomeCat((a as any)?.marca), nomeCat((a as any)?.modelo), String((a as any)?.placa ?? '').replace(/[^A-Za-z0-9]/g, '')].filter(Boolean).join(' - ') || null;
  }
  obs = `TRANSFERÊNCIA ${origem.nome} -> ${destino.nome}${obs ? ` | ${obs}` : ''}`.toUpperCase();
  // Data da NF no horário de Brasília (UTC-3) — em UTC uma NF das 21h em diante cairia no dia seguinte.
  const venc = new Date(new Date(nf.data_emissao || Date.now()).getTime() - 3 * 3600e3).toISOString().slice(0, 10);

  const lados = [
    { empresaId: origem.id, fornecedorId: nf.fornecedor_id, natureza: 'receita', prefixo: 'TRF-R',
      plano: eh0km ? PLANO_TRANSF_RECEITA_NOVA : PLANO_TRANSF_RECEITA_USADA },
    ...(fornecedorOrigem ? [{ empresaId: destino.id, fornecedorId: fornecedorOrigem, natureza: 'despesa', prefixo: 'TRF-D',
      plano: eh0km ? PLANO_TRANSF_CUSTO_NOVA : PLANO_TRANSF_CUSTO_USADA }] : []),
  ];
  for (const l of lados) {
    const { data: numero } = await admin.rpc('gerar_numero_compromisso', { _prefix: l.prefixo });
    const { data: comp, error } = await admin.from('compromissos').insert({
      empresa_id: l.empresaId,
      fornecedor_id: l.fornecedorId,
      natureza: l.natureza,
      despesa_fixa: false,
      plano_conta_id: l.plano,
      centro_custo_id: eh0km ? CC_MOTOS_NOVAS : CC_MOTOS_USADAS,
      observacoes: obs,
      status_compromisso: 'em_aberto',
      nfe_entrada_id: nf.id,
      origem: 'transferencia',
      ...(nf.avaliacao_id ? { avaliacao_id: nf.avaliacao_id } : {}),
      numero_compromisso: (numero as string | null) ?? null,
      numero_documento: nf.numero ? `NF-${nf.numero}` : null,
      created_by: callerId,
    }).select('id').maybeSingle();
    if (error || !comp?.id) {
      console.error('erro ao criar compromisso da transferência', error);
      continue;
    }
    await admin.from('compromissos_parcelas').insert({
      compromisso_id: comp.id,
      numero_parcela: 1,
      valor,
      data_vencimento: venc,
      tipo: 'unico',
      forma_pagamento_id: FORMA_PAGAMENTO_ID,
      status_pagamento: 'em_aberto',
    });
  }
}

const OPERACOES_ENTRADA_TRANSFERENCIA = new Set(['transferencia_entrada', 'transferencia_entrada_0km']);

/**
 * Entrada da transferência autorizada em PRODUÇÃO na empresa de destino: quita as
 * contas da transferência entre empresas (a receber da origem + a pagar do destino,
 * vinculadas à NF de SAÍDA = transferencia_par_id) com data de pagamento = data da
 * NF de entrada (Brasília). Pedido do usuário, 2026-10-21. Idempotente; parcelas
 * canceladas e já pagas não são mexidas.
 */
async function quitarCompromissosTransferenciaNaEntrada(admin: any, nfeEntradaId: string) {
  const { data: ent } = await admin.from('nfe_entradas')
    .select('id, operacao, status, ambiente, transferencia_par_id, data_emissao')
    .eq('id', nfeEntradaId).maybeSingle();
  if (!ent || ent.status !== 'processada' || ent.ambiente !== 'producao'
    || !OPERACOES_ENTRADA_TRANSFERENCIA.has(ent.operacao) || !ent.transferencia_par_id) return;
  const dataPagamento = new Date(new Date(ent.data_emissao || Date.now()).getTime() - 3 * 3600e3).toISOString().slice(0, 10);
  const { data: comps } = await admin.from('compromissos').select('id')
    .eq('nfe_entrada_id', ent.transferencia_par_id).eq('origem', 'transferencia')
    .is('deleted_at', null).neq('status_compromisso', 'cancelada');
  for (const c of ((comps || []) as any[])) {
    await admin.from('compromissos_parcelas')
      .update({ status_pagamento: 'pago', data_pagamento: dataPagamento })
      .eq('compromisso_id', c.id).in('status_pagamento', ['em_aberto', 'pendente']);
    const { data: abertas } = await admin.from('compromissos_parcelas').select('id')
      .eq('compromisso_id', c.id).not('status_pagamento', 'in', '(pago,cancelado)').limit(1);
    if (!((abertas as any[] | null)?.length)) {
      await admin.from('compromissos').update({ status_compromisso: 'pago' }).eq('id', c.id);
    }
  }
}

/**
 * Aplica no sistema o cancelamento de uma NF-e (feito pelo nosso botão OU
 * direto na SEFAZ/Focus e detectado numa consulta): grava a linha como
 * `cancelada`, reabre a etapa do processo, cancela os compromissos financeiros
 * gerados por essa NF (status -> `cancelada`; parcelas ainda não pagas ->
 * `cancelado`) e registra no histórico. Parcelas já pagas NÃO são mexidas
 * (houve baixa real) — devolve a contagem para avisar o usuário.
 */
// Empresa de origem de uma transferência (achada pela NF de SAÍDA
// correspondente) -> loja certa dentro dela. Usado tanto pra devolver a moto
// (devolução pós-24h) quanto pra reverter uma entrada cancelada (dentro das
// 24h, ver aplicarCancelamento). Lojas candidatas por empresa porque uma
// empresa pode ter mais de uma loja cadastrada no sistema (ex.: MMATOS tem
// 3) — sem isso, pegar a primeira que aparecer seria arbitrário/errado.
// Achado real 2026-09-30 (chassi 95V1200AATM000012, FAG/Ducati BSB -> Ducati
// POA): a lista de 0km não incluía "Ducati BSB", então cancelar a entrada
// dessa transferência não conseguia devolver a moto pra origem.
async function resolverLojaOrigemTransferencia(
  admin: any,
  eh0km: boolean,
  fkValOrigem: string,
): Promise<{ empresaOrigem: string; lojaId: string } | null> {
  const operacaoSaidaOriginal = eh0km ? 'transferencia_saida_0km' : 'transferencia_saida';
  const fkColOrigem = eh0km ? 'estoque_moto_nova_id' : 'avaliacao_id';
  const { data: saidaOriginal } = await admin.from('nfe_entradas').select('empresa_id')
    .eq(fkColOrigem, fkValOrigem).eq('operacao', operacaoSaidaOriginal).eq('status', 'processada')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const empresaOrigem = (saidaOriginal as any)?.empresa_id ?? null;
  if (!empresaOrigem) return null;
  const lojasCandidatas = eh0km ? ['Ducati FLN', 'Ducati POA', 'Ducati BSB'] : ['299f', '299p'];
  const { data: lojaOrigemRow } = await admin.from('loja_empresas').select('id').eq('empresa_id', empresaOrigem)
    .eq('sistema', 'motos').in('loja', lojasCandidatas).limit(1).maybeSingle();
  if (!lojaOrigemRow?.id) return null;
  return { empresaOrigem, lojaId: lojaOrigemRow.id };
}

/**
 * Moto em demonstração (pedido do usuário, 2026-12-09): transferência entre
 * empresas de raiz de CNPJ diferente sai como remessa em demonstração (CFOP
 * x912). A moto vai para a loja de destino, mas continua sendo da empresa que
 * enviou (`demonstracao_empresa_id`). Quem vende ao cliente final é a dona: a
 * NF-e de venda fica bloqueada até o retorno da demonstração (5913/6913 +
 * 1913/2913, ver emitir-nfe-retorno-demonstracao, que grava
 * `demonstracao_retorno_nfe_id`) e depois sai pelo CNPJ da dona.
 *
 * Recalcula a partir das NFs (idempotente): vale a última entrada de
 * transferência autorizada em produção. Chamado depois de toda mudança na
 * transferência (autorização da entrada, cancelamento, devolução).
 * Não encadeia: numa demonstração feita a partir de outra, a dona passa a
 * ser a emitente da última saída.
 */
async function recalcularDemonstracao(admin: any, eh0km: boolean, fkVal: string | null | undefined): Promise<void> {
  if (!fkVal) return;
  const fkCol = eh0km ? 'estoque_moto_nova_id' : 'avaliacao_id';
  const tabela = eh0km ? 'estoque_motos_novas' : 'estoque_motos';
  const tabelaFk = eh0km ? 'id' : 'avaliacao_id';
  const ultimaNf = async (operacao: string) => (await admin.from('nfe_entradas')
    .select('id, created_at, empresa_id, natureza_operacao_id, transferencia_par_id')
    .eq(fkCol, fkVal).eq('operacao', operacao).eq('status', 'processada').eq('ambiente', 'producao')
    .order('created_at', { ascending: false }).limit(1).maybeSingle()).data as any;

  const [entrada, { data: estoque }] = await Promise.all([
    ultimaNf(eh0km ? 'transferencia_entrada_0km' : 'transferencia_entrada'),
    admin.from(tabela).select('demonstracao_empresa_id, demonstracao_concluida_em, demonstracao_retorno_nfe_id').eq(tabelaFk, fkVal).maybeSingle(),
  ]);
  if (!estoque) return;
  const depoisDaEntrada = (nf: any) => !!nf && new Date(nf.created_at).getTime() > new Date(entrada.created_at).getTime();

  let dona: string | null = null;
  if (entrada?.natureza_operacao_id) {
    const { data: natureza } = await admin.from('naturezas_operacao').select('cfop').eq('id', entrada.natureza_operacao_id).maybeSingle();
    const concluida = estoque.demonstracao_concluida_em
      && new Date(estoque.demonstracao_concluida_em).getTime() > new Date(entrada.created_at).getTime();
    if (String(natureza?.cfop ?? '').endsWith('912') && !concluida) {
      const saida = entrada.transferencia_par_id
        ? (await admin.from('nfe_entradas').select('empresa_id').eq('id', entrada.transferencia_par_id).maybeSingle()).data
        : await ultimaNf(eh0km ? 'transferencia_saida_0km' : 'transferencia_saida');
      if (saida?.empresa_id && saida.empresa_id !== entrada.empresa_id) dona = saida.empresa_id;
    }
    if (dona) {
      // Desfeita (devolução da entrada) ou regularizada (venda definitiva, ver emitir-nfe-regularizacao).
      const [devolucao, regularizacao] = await Promise.all([
        ultimaNf(eh0km ? 'devolucao_transferencia_0km' : 'devolucao_transferencia'),
        eh0km ? ultimaNf('regularizacao_p4_2403') : Promise.resolve(null),
      ]);
      if (depoisDaEntrada(devolucao) || depoisDaEntrada(regularizacao)) dona = null;
    }
  }
  // Retorno da demonstração já feito (entrada do retorno em produção, depois desta entrada).
  let retornoId: string | null = null;
  if (dona) {
    const retorno = await ultimaNf('retorno_demonstracao_entrada');
    if (depoisDaEntrada(retorno) && retorno.empresa_id === dona) retornoId = retorno.id;
  }
  if ((estoque.demonstracao_empresa_id ?? null) === dona && (estoque.demonstracao_retorno_nfe_id ?? null) === retornoId) return;
  const { error } = await admin.from(tabela).update({ demonstracao_empresa_id: dona, demonstracao_retorno_nfe_id: retornoId }).eq(tabelaFk, fkVal);
  if (error) console.error('[recalcularDemonstracao]', tabela, fkVal, error.message);
}

// Pedido do usuário, 2026-09-30 (reforço sobre o caso real do chassi
// 95V1200AATM000012, FAG -> Ducati POA): cancelar/devolver a ENTRADA de uma
// transferência de estoque desfaz uma venda que já estivesse em andamento
// na empresa de DESTINO (a moto está voltando pra origem, não faz mais
// sentido continuar vendendo por quem não é mais dono dela) — volta o
// atendimento pra "em_aberto" e registra no histórico. Cancelar/devolver a
// SAÍDA NUNCA mexe em nenhum atendimento — a saída sozinha não move a moto
// (só a entrada reatribui loja/empresa), então não há nada de "venda no
// destino" pra desfazer nesse caso. Só age se a moto ainda não tiver NF de
// venda autorizada em PRODUÇÃO (sale já fiscalmente fechada não é desfeita
// por engano aqui).
async function reverterAtendimentoVendaSeTiver(
  admin: any,
  eh0km: boolean,
  estoqueId: string,
  opts: { callerId: string; callerName: string | null; motivo: string },
): Promise<void> {
  const tabelaEstoque = eh0km ? 'estoque_motos_novas' : 'estoque_motos';
  const { data: estoqueRow } = await admin.from(tabelaEstoque)
    .select('id, status, atendimento_venda_id').eq('id', estoqueId).maybeSingle();
  const atendimentoId = estoqueRow?.atendimento_venda_id ?? null;
  if (!atendimentoId || !['vendido', 'sinal'].includes(estoqueRow?.status)) return;

  const operacaoVenda = eh0km ? 'venda_0km' : 'venda_seminova';
  const { data: nfVenda } = await admin.from('nfe_entradas').select('id')
    .eq('atendimento_id', atendimentoId).eq('operacao', operacaoVenda)
    .eq('status', 'processada').eq('ambiente', 'producao').limit(1).maybeSingle();
  // NF de venda já em produção: a venda está fiscalmente fechada, não
  // desfaz por causa da transferência (situação que não deveria ocorrer,
  // já que vender exige a moto pertencer à mesma empresa — ver filtro de
  // empresa no picker de Moto de Interesse — mas não assume, confere).
  if (nfVenda) return;

  await admin.from(tabelaEstoque).update({
    status: 'disponivel', atendimento_venda_id: null, data_venda: null, valor_venda: null, valor_sinal: null,
  }).eq('id', estoqueId);

  await admin.from('atendimentos_motos').update({
    situacao: 'em_aberto',
    venda_aprovacao_status: null,
    venda_aprovado_por: null,
    venda_aprovado_em: null,
    venda_aprovacao_observacao: null,
    pos_venda_status: 'em_aberto',
  }).eq('id', atendimentoId);

  await admin.from('status_history').insert({
    entity_type: 'showroom',
    entity_id: atendimentoId,
    status: 'em_aberto',
    changed_by: opts.callerId,
    changed_by_name: opts.callerName,
    observacoes: opts.motivo,
  });
}

async function aplicarCancelamento(
  admin: any,
  cfg: OperacaoConfig,
  entityId: string,
  nfeRow: any,
  opts: { justificativa?: string | null; xmlCancelamento?: string | null; callerId: string; callerName: string | null },
): Promise<{ updated: any; error: any; parcelasPagas?: number }> {
  const patch: Record<string, unknown> = {
    status: 'cancelada',
    focus_status: 'cancelado',
    cancelada_em: nfeRow.cancelada_em || new Date().toISOString(),
    erro_mensagem: null,
  };
  if (opts.justificativa) patch.cancelamento_justificativa = opts.justificativa;
  if (opts.xmlCancelamento) patch.xml_raw = opts.xmlCancelamento;

  const { data: updated, error } = await admin
    .from('nfe_entradas').update(patch).eq('id', nfeRow.id).select('*').maybeSingle();
  if (error) return { updated: null, error };

  const fkCol = cfg.keyBy === 'avaliacao' ? 'avaliacao_id' : 'atendimento_id';
  if (cfg.etapaTable && cfg.etapa) {
    await admin.from(cfg.etapaTable)
      .update({ concluida: false, data_conclusao: null })
      .eq(fkCol, entityId).eq('etapa', cfg.etapa);
  }

  // Cancelar a NF desfaz o avanço de status que a emissão causou (ex.: consignação
  // 'concluido' -> 'em_aberto') — só se o status ainda for o que a emissão setou,
  // pra não sobrescrever um status alterado manualmente por outro caminho.
  if (cfg.keyBy === 'avaliacao' && cfg.avStatusField && cfg.avStatusAoCancelar) {
    const { data: avStatus } = await admin
      .from('avaliacoes')
      .select(cfg.avStatusField)
      .eq('id', entityId)
      .maybeSingle();
    if ((avStatus?.[cfg.avStatusField] ?? null) === cfg.avStatusEmAndamento) {
      await admin.from('avaliacoes').update({ [cfg.avStatusField]: cfg.avStatusAoCancelar }).eq('id', entityId);
    }
  }

  // Cancelar a NF-e de venda desfaz o avanço acima, se o card ainda estiver só em
  // "Em Andamento" por causa dela (nenhuma outra etapa do processo concluída).
  if (cfg.keyBy === 'atendimento' && cfg.statusEntity === 'pos_venda' && cfg.etapa === 'NF-E DE VENDA') {
    const { count: outrasConcluidas } = await admin.from('pos_venda_processos')
      .select('id', { count: 'exact', head: true })
      .eq('atendimento_id', entityId).eq('concluida', true).neq('etapa', 'NF-E DE VENDA');
    if (!outrasConcluidas) {
      const campo = await campoStatusDaVenda(admin, entityId);
      await admin.from('atendimentos_motos')
        .update({ [campo]: 'em_aberto' })
        .eq('id', entityId).eq(campo, 'em_andamento');
    }
  }

  // Cancelar a ENTRADA de uma transferência de estoque (dentro das 24h)
  // devolve a moto pra empresa/loja de ORIGEM — mesmo efeito que a devolução
  // pós-24h já faz (ver bloco de devolucao_transferencia/
  // devolucao_transferencia_0km, que reaproveita o mesmo helper), só que
  // aqui é a própria NF que vira 'cancelada', sem uma NF nova.
  if (nfeRow.operacao === 'transferencia_entrada' || nfeRow.operacao === 'transferencia_entrada_0km') {
    // A transferência foi desfeita: as contas da transferência (a receber da origem +
    // a pagar do destino, presas à NF de SAÍDA) viram canceladas — inclusive as
    // parcelas que a própria entrada tinha quitado (quitarCompromissosTransferenciaNaEntrada).
    // Pedido do usuário, 2026-10-21.
    if (nfeRow.transferencia_par_id) {
      const { data: compsTransf } = await admin.from('compromissos').select('id')
        .eq('nfe_entrada_id', nfeRow.transferencia_par_id).eq('origem', 'transferencia').is('deleted_at', null);
      const idsTransf = ((compsTransf as any[]) || []).map((c) => c.id);
      if (idsTransf.length > 0) {
        await admin.from('compromissos').update({ status_compromisso: 'cancelada' }).in('id', idsTransf);
        await admin.from('compromissos_parcelas')
          .update({ status_pagamento: 'cancelado', data_pagamento: null, valor_juros: 0, valor_desconto: 0 })
          .in('compromisso_id', idsTransf);
      }
    }
    const eh0kmTransf = nfeRow.operacao === 'transferencia_entrada_0km';
    const fkValOrigem = eh0kmTransf ? nfeRow.estoque_moto_nova_id : nfeRow.avaliacao_id;
    if (fkValOrigem) {
      const origem = await resolverLojaOrigemTransferencia(admin, eh0kmTransf, fkValOrigem);
      if (origem) {
        if (eh0kmTransf) {
          await admin.from('estoque_motos_novas')
            .update({ loja_id: origem.lojaId, empresa_id: origem.empresaOrigem })
            .eq('id', fkValOrigem);
          await reverterAtendimentoVendaSeTiver(admin, true, fkValOrigem, {
            callerId: opts.callerId, callerName: opts.callerName,
            motivo: 'Venda desfeita — a entrada da transferência de estoque desta moto foi cancelada, e ela retornou para a empresa de origem.',
          });
        } else {
          await admin.from('estoque_motos').update({ loja_id: origem.lojaId }).eq('avaliacao_id', fkValOrigem);
          const { data: estSeminova } = await admin.from('estoque_motos').select('id').eq('avaliacao_id', fkValOrigem).maybeSingle();
          if (estSeminova?.id) {
            await reverterAtendimentoVendaSeTiver(admin, false, estSeminova.id, {
              callerId: opts.callerId, callerName: opts.callerName,
              motivo: 'Venda desfeita — a entrada da transferência de estoque desta moto foi cancelada, e ela retornou para a empresa de origem.',
            });
          }
        }
      }
      await recalcularDemonstracao(admin, eh0kmTransf, fkValOrigem);
    }
  }
  // Compra da transferência de moto consignada (transferencia_destino_loja_id
  // preenchido): cancelar devolve a moto pra loja de origem — a do atendimento
  // em que ela entrou em consignação.
  if (nfeRow.operacao === 'compra' && nfeRow.transferencia_destino_loja_id && nfeRow.avaliacao_id) {
    const { data: avOrigem } = await admin.from('avaliacoes').select('atendimento_id').eq('id', nfeRow.avaliacao_id).maybeSingle();
    const { data: atOrigem } = avOrigem?.atendimento_id
      ? await admin.from('atendimentos_motos').select('loja_id').eq('id', avOrigem.atendimento_id).maybeSingle()
      : { data: null };
    if (atOrigem?.loja_id) {
      await admin.from('estoque_motos').update({ loja_id: atOrigem.loja_id }).eq('avaliacao_id', nfeRow.avaliacao_id);
    }
    await admin.from('avaliacoes').update({ tipo_aquisicao: 'consignada' })
      .eq('id', nfeRow.avaliacao_id).eq('tipo_aquisicao', 'convertida');
  }


  const parcelasPagas = await cancelarCompromissosDaNf(admin, nfeRow.id);

  // Dedupe por NF (número), não por entidade: a mesma venda/avaliação pode ter
  // várias NF canceladas em sequência (achado real UJL2F09: 7330 e depois 67 —
  // o 2º cancelamento não entrava no histórico porque já existia o do 1º).
  const { data: jaReg } = await admin
    .from('status_history').select('id')
    .eq('entity_type', cfg.statusEntity).eq('entity_id', entityId)
    .eq('status', `${cfg.statusHist}_cancelada`)
    .like('observacoes', `NF-e nº ${nfeRow.numero ?? '-'} cancelada%`).limit(1);
  if (!jaReg || jaReg.length === 0) {
    await admin.from('status_history').insert({
      entity_type: cfg.statusEntity,
      entity_id: entityId,
      status: `${cfg.statusHist}_cancelada`,
      changed_by: opts.callerId,
      changed_by_name: opts.callerName,
      observacoes: `NF-e nº ${nfeRow.numero ?? '-'} cancelada${opts.justificativa ? ` — ${opts.justificativa}` : ' (evento registrado na SEFAZ)'}`,
    });
  }
  return { updated, error: null, parcelasPagas };
}

// Pedido do usuário, 2026-09-29: desfazer a venda de uma moto seminova (por
// cancelamento dentro das 24h ou por devolução depois disso) só é permitido
// se ela tiver uma NF-e de entrada (compra) vinculada no sistema — sem isso
// não há como confiar no histórico da moto voltando pro estoque.
async function temNfCompraVinculada(admin: any, avaliacaoId: string | null): Promise<boolean> {
  if (!avaliacaoId) return false;
  const { data } = await admin
    .from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
    .eq('operacao', 'compra').eq('status', 'processada').eq('ambiente', 'producao')
    .limit(1).maybeSingle();
  return !!data;
}

// Desfaz a venda de uma moto seminova (cancelamento até 24h ou devolução
// pós-24h da NF de venda): a moto volta pra "disponível" no estoque, sem os
// dados da venda, e o atendimento vira "perdido" — mesmo efeito da devolução
// de venda 0km. Pedido do usuário, 2026-10-08: cancelar/devolver a venda NÃO
// significa que a moto saiu da loja — antes (2026-09-29) ela ia pra
// "retirada" (achado real: UJL2F09, venda cancelada por CNPJ divergente).
// Retirada continua só pela ação manual no Estoque (RetiradaDialog.tsx).
async function desfazerVendaSeminova(
  admin: any,
  params: { estoqueMotoId: string; atendimentoId: string; motivo: string; callerId: string; callerName: string | null },
): Promise<void> {
  const { estoqueMotoId, atendimentoId, motivo, callerId, callerName } = params;

  await admin.from('estoque_motos').update({
    status: 'disponivel',
    atendimento_venda_id: null,
    data_venda: null,
    valor_venda: null,
    valor_sinal: null,
  }).eq('id', estoqueMotoId);

  if (atendimentoId) {
    await admin.from('atendimentos_motos').update({ situacao: 'perdido' }).eq('id', atendimentoId);
    await admin.from('status_history').insert({
      entity_type: 'showroom', entity_id: atendimentoId, status: 'perdido',
      changed_by: callerId, changed_by_name: callerName, observacoes: motivo,
    });
  }
}

const PENDENTES = new Set(['recebida', 'validando', 'processando_itens']);

/**
 * Chamada quando uma NF-e de PRODUÇÃO é autorizada: apaga as NF-e de
 * HOMOLOGAÇÃO da mesma entidade (e as tentativas de produção que deram erro —
 * sem número, não são documento fiscal) + seus relacionamentos (itens via
 * CASCADE, compromissos/parcelas, e o histórico "NF emitida" de homologação,
 * que o registrarPosAutorizacao logo em seguida recria com o número real).
 * A NF de produção recém-autorizada (`keepNfeId`) fica.
 */
async function limparNfeHomologacao(
  admin: any,
  cfg: OperacaoConfig,
  entityId: string,
  keepNfeId: string,
  operacao: Operacao,
): Promise<number> {
  const fkCol = cfg.keyBy === 'avaliacao' ? 'avaliacao_id' : cfg.keyBy === 'estoque_moto_nova' ? 'estoque_moto_nova_id' : 'atendimento_id';
  // Escopado por `operacao`: uma mesma avaliação pode acumular várias operações
  // em sequência (consignação -> devolução simbólica -> compra) — cada uma com
  // seu próprio ciclo de homologação/produção, sem interferir nas outras.
  const { data: lixo } = await admin
    .from('nfe_entradas')
    .select('id')
    .eq(fkCol, entityId)
    .eq('operacao', operacao)
    .neq('id', keepNfeId)
    .or('ambiente.eq.homologacao,status.eq.erro');
  const ids = ((lixo as any[]) || []).map((r) => r.id);
  if (ids.length === 0) return 0;

  // Compromissos gerados por essas NF antes da §2.14 (parcelas via CASCADE).
  await admin.from('compromissos').delete().in('nfe_entrada_id', ids);
  // As NF (nfe_itens via CASCADE; estoque_motos_novas.nfe_item_id via SET NULL).
  await admin.from('nfe_entradas').delete().in('id', ids);
  // Histórico "NF emitida" de homologação — o registrarPosAutorizacao a seguir
  // insere de novo, agora com o número da NF de produção.
  await admin.from('status_history').delete()
    .eq('entity_type', cfg.statusEntity)
    .eq('entity_id', entityId)
    .eq('status', cfg.statusHist);
  return ids.length;
}

/**
 * Coluna do card da venda: moto consignada vendida aparece na Intermediação (Parte 1,
 * `intermediacao_parte1_status`); as demais (própria seminova, 0km, externa) no Pós-Venda
 * (`pos_venda_status`).
 */
async function campoStatusDaVenda(admin: any, atendimentoId: string): Promise<'intermediacao_parte1_status' | 'pos_venda_status'> {
  const { data: em } = await admin.from('estoque_motos')
    .select('avaliacao:avaliacao_id(tipo_aquisicao)').eq('atendimento_venda_id', atendimentoId).limit(1).maybeSingle();
  return (em?.avaliacao as any)?.tipo_aquisicao === 'consignada' ? 'intermediacao_parte1_status' : 'pos_venda_status';
}

async function registrarPosAutorizacao(
  admin: any,
  cfg: OperacaoConfig,
  params: {
    entityId: string; // avaliacaoId ou atendimentoId conforme cfg.keyBy
    operacao: Operacao;
    dataEmissao: string;
    numero: string | null;
    serie: string | null;
    callerId: string;
    callerName: string | null;
  },
) {
  const { entityId, operacao, dataEmissao, numero, serie, callerId, callerName } = params;
  const porAvaliacao = cfg.keyBy === 'avaliacao';
  const fkCol = porAvaliacao ? 'avaliacao_id' : 'atendimento_id';

  // Historico de movimentacoes.
  const { data: jaRegistrado } = await admin
    .from('status_history')
    .select('id')
    .eq('entity_type', cfg.statusEntity)
    .eq('entity_id', entityId)
    .eq('status', cfg.statusHist)
    .limit(1);

  if (!jaRegistrado || jaRegistrado.length === 0) {
    await admin.from('status_history').insert({
      entity_type: cfg.statusEntity,
      entity_id: entityId,
      status: cfg.statusHist,
      changed_by: callerId,
      changed_by_name: callerName,
      observacoes: `NF-e nº ${numero ?? '-'} série ${serie ?? '-'}`,
    });
  }

  // Marca a etapa do checklist como concluida (operações sem etapa própria,
  // como a devolução simbólica, pulam este bloco).
  if (cfg.etapaTable && cfg.etapa) {
    await admin.from(cfg.etapaTable).upsert(
      {
        [fkCol]: entityId,
        etapa: cfg.etapa,
        concluida: true,
        data_conclusao: dataEmissao,
      },
      { onConflict: `${fkCol},etapa` },
    );
  }

  // Emitir a NF avanca o status do processo (so p/ entradas keyed por avaliacao).
  if (porAvaliacao && cfg.avStatusField) {
    const { data: avStatus } = await admin
      .from('avaliacoes')
      .select(cfg.avStatusField)
      .eq('id', entityId)
      .maybeSingle();
    if (['aprovada', 'em_aberto', 'contrato_assinado', 'cadastro_nbs', null, undefined].includes(avStatus?.[cfg.avStatusField] ?? null)) {
      await admin.from('avaliacoes').update({ [cfg.avStatusField]: cfg.avStatusEmAndamento }).eq('id', entityId);
    }
  }

  // Venda: emitir a NF-e de venda também é uma etapa do processo (Pós-Venda ou Intermediação
  // Parte 1). Tira o card de "Em Aberto" (vai para "Em Andamento"); não mexe em quem já
  // avançou (doc. com despachante, concluído...). Antes só avançava ao salvar o Processo à mão.
  if (cfg.keyBy === 'atendimento' && cfg.statusEntity === 'pos_venda' && cfg.etapa === 'NF-E DE VENDA') {
    const campo = await campoStatusDaVenda(admin, entityId);
    await admin.from('atendimentos_motos')
      .update({ [campo]: 'em_andamento' })
      .eq('id', entityId)
      .or(`${campo}.is.null,${campo}.eq.em_aberto`);
  }

  // Compra que sucede uma devolução simbólica (transformação de consignação em
  // compra): decisão de negócio — a moto continua tratada como 'consignada' em
  // tudo (taxa fixa, KPIs de relatório, aprovação); NÃO vira mais 'convertida'.
  // O "já passou pela devolução + compra" (liberação de venda, natureza fiscal)
  // é verificado direto no histórico de NF-e (nfe_entradas), não por esse campo.

  if (!cfg.criaCompromisso || !cfg.planoContaId || !cfg.centroCustoId) return;
  const planoRepasse = await planoContaRepasse(admin, cfg, porAvaliacao, entityId);

  // Compromisso financeiro (contas a pagar/receber) da NF-e.
  const { data: nfeRow } = await admin
    .from('nfe_entradas')
    .select('*')
    .eq(fkCol, entityId)
    .eq('operacao', operacao)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  // Guard duro: só gera compromisso DEPOIS da NF-e autorizada. Vale para toda operação.
  if (!nfeRow?.id || nfeRow.status !== 'processada' || !nfeRow.empresa_id) return;

  // Compra da TRANSFORMAÇÃO de consignação em compra (devolução simbólica + compra na
  // própria empresa): a moto continua consignada em tudo, e o financeiro é só a
  // INTERMEDIAÇÃO (compromisso 'consignante' de gerar-compromissos-proposta). Esta NF não
  // gera "Compra de Motos Usadas" — gerava em dobro (achado TVK7J07 / CPR-D-0486, 11/11).
  // Compra pela transferência de moto consignada (transferencia_destino_loja_id) é compra
  // comum de outra empresa e segue o fluxo normal.
  if (operacao === 'compra' && porAvaliacao && !nfeRow.transferencia_destino_loja_id) {
    const [{ data: avTipo }, { data: devolucao }] = await Promise.all([
      admin.from('avaliacoes').select('tipo_aquisicao').eq('id', entityId).maybeSingle(),
      admin.from('nfe_entradas').select('id').eq('avaliacao_id', entityId)
        .eq('operacao', 'devolucao_consignacao').eq('status', 'processada').limit(1),
    ]);
    if ((avTipo as any)?.tipo_aquisicao === 'consignada' && (devolucao ?? []).length > 0) return;
  }

  const venc = new Date(nfeRow.data_emissao || dataEmissao || Date.now());
  venc.setDate(venc.getDate() + DIAS_VENCIMENTO);
  const vencStr = venc.toISOString().slice(0, 10);

  // financeiro: false = não move dinheiro (compromissos_parcelas.financeiro) — parte do repasse da
  // moto que entra como parte de pagamento e abate a venda. Omitido = financeira.
  type ParcelaDesejada = { numero_parcela: number; valor: number; tipo: string; forma_pagamento_id: string; data_vencimento?: string; pago?: boolean; observacoes?: string; financeiro?: boolean };
  const compromissoNatureza = cfg.compromissoTipo === 'receber' ? 'receita' : 'despesa';
  let parcelasDesejadas: ParcelaDesejada[] = [];
  let obsCompromisso: string | null = null;
  // Vínculo do compromisso criado na PROPOSTA (gerar-compromissos-proposta), p/ reconciliar.
  let contratoVendaId: string | null = null;
  // Header do compromisso: 'pago' só quando TODAS as parcelas nascem pagas (troca sem sobra em aberto).
  let statusCompromissoTroca: 'pago' | 'em_aberto' | null = null;
  let ehTrocaCompromisso = false;
  const dataPagamento = new Date(nfeRow.data_emissao || dataEmissao || Date.now()).toISOString().slice(0, 10);

  const obsMoto = (marca?: string | null, modelo?: string | null, placa?: string | null) => {
    const desc = [marca, modelo].filter(Boolean).join(' ').trim();
    const placaFmt = String(placa ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return [desc, placaFmt].filter(Boolean).join(' - ').toUpperCase() || null;
  };

  if (cfg.compromissoTipo === 'receber') {
    // ---- Venda: contas a RECEBER, parcelas a partir das formas de pagamento do contrato ----
    // O contrato de venda é o do atendimento que NÃO é o marcador de compra (ipva_tipo != 'COMPRA',
    // incluindo null — lojas Ducati não usam IPVA).
    const { data: contratosAt } = await admin
      .from('contratos')
      .select('id, ipva_tipo')
      .eq('atendimento_id', entityId)
      .order('created_at', { ascending: false });
    const contratoVenda = ((contratosAt || []) as any[]).find((c) => c.ipva_tipo !== 'COMPRA') ?? null;
    contratoVendaId = contratoVenda?.id ?? null;

    const { data: formas } = contratoVenda?.id
      ? await admin
          .from('formas_pagamento_contrato')
          .select('tipo, forma_pagamento_id, valor_total, valor_entrada, valor_financiado, data_pagamento')
          .eq('contrato_id', contratoVenda.id)
          .order('created_at', { ascending: true })
      : { data: [] };

    const ehFinanciamentoContrato = (t?: string | null) =>
      String(t ?? '').toLowerCase().includes('financiamento');

    let n = 0;
    for (const f of (formas || []) as any[]) {
      // Data do pagamento informada na forma → vira o vencimento da(s) parcela(s)
      // dessa forma. Vazio: cai no fallback (data de emissão + DIAS_VENCIMENTO).
      const vencForma = typeof f.data_pagamento === 'string' && f.data_pagamento ? f.data_pagamento : undefined;
      if (ehFinanciamentoContrato(f.tipo)) {
        const entrada = Number(f.valor_entrada ?? 0);
        const financiado = Number(f.valor_financiado ?? 0);
        if (entrada > 0) parcelasDesejadas.push({ numero_parcela: ++n, valor: entrada, tipo: 'parcelado', forma_pagamento_id: FORMA_PAGAMENTO_ID, data_vencimento: vencForma });
        if (financiado > 0) parcelasDesejadas.push({ numero_parcela: ++n, valor: financiado, tipo: 'parcelado', forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, data_vencimento: vencForma });
      } else {
        const total = Number(f.valor_total ?? 0);
        if (total > 0) {
          parcelasDesejadas.push({
            numero_parcela: ++n,
            valor: total,
            tipo: 'unico',
            forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID,
            data_vencimento: vencForma,
          });
        }
      }
    }
    // Sem formas de pagamento: 1 parcela pelo valor da nota.
    if (parcelasDesejadas.length === 0) {
      parcelasDesejadas = [{ numero_parcela: 1, valor: Number(nfeRow.valor_total ?? 0), tipo: 'unico', forma_pagamento_id: FORMA_PAGAMENTO_ID }];
    }

    const [{ data: emVenda }, { data: emNova }] = await Promise.all([
      admin.from('estoque_motos')
        .select('avaliacao:avaliacao_id(marca:marca_id(nome), modelo:modelo_id(nome), placa)')
        .eq('atendimento_venda_id', entityId).maybeSingle(),
      admin.from('estoque_motos_novas')
        .select('placa, marca:marca_id(nome), modelo:modelo_id(nome)')
        .eq('atendimento_venda_id', entityId).maybeSingle(),
    ]);
    const av = (emVenda as any)?.avaliacao;
    const m = av
      ? { marca: nomeCat(av.marca), modelo: nomeCat(av.modelo), placa: av.placa }
      : ((emNova as any) ? { marca: nomeCat((emNova as any).marca), modelo: nomeCat((emNova as any).modelo), placa: (emNova as any).placa } : {});
    obsCompromisso = obsMoto(m.marca, m.modelo, m.placa);
  } else {
    // ---- Compra / troca: contas a PAGAR. O compromisso registra o REPASSE AO CLIENTE,
    // calculado sobre o FECHAMENTO do contrato:
    // repasse = fechamento - quitação - custo do cliente (previsão da avaliação + custos de oficina do cliente).
    const { data: avFinRaw } = await admin
      .from('avaliacoes')
      .select('previsao_custos_cliente, valor_quitacao, quitacao_instituicao_id, valor_fechamento, trade_in, atendimento_id, marca:marca_id(nome), modelo:modelo_id(nome), placa')
      .eq('id', entityId)
      .maybeSingle();
    const avFin = avFinRaw
      ? { ...avFinRaw, marca: nomeCat((avFinRaw as any).marca), modelo: nomeCat((avFinRaw as any).modelo) }
      : avFinRaw;
    const { data: contratoFin } = avFin?.atendimento_id
      ? await admin
          .from('contratos')
          .select('id, valor_quitacao, valor_fechamento')
          .eq('atendimento_id', avFin.atendimento_id)
          .eq('ipva_tipo', 'COMPRA')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null };
    // A moto entra como parte de pagamento (troca) quando o atendimento é de troca.
    const { data: atTroca } = avFin?.atendimento_id
      ? await admin.from('atendimentos_motos').select('interesse').eq('id', avFin.atendimento_id).maybeSingle()
      : { data: null };
    ehTrocaCompromisso = (atTroca as any)?.interesse === 'trocar';
    // Previsão da avaliação + oficina (cliente) + custos operacionais (cliente) da intermediação.
    const abatimentos = await abatimentosCliente(admin, entityId);
    // Fechamento e quitação têm origem única na avaliação — nunca usam o
    // valor já salvo no contrato (ficaria divergente se a avaliação for
    // atualizada depois de o contrato já ter sido gerado uma vez).
    const fechamento = Number(avFin?.valor_fechamento ?? contratoFin?.valor_fechamento ?? nfeRow.valor_total ?? 0);
    const quitacao = Number(avFin?.valor_quitacao ?? contratoFin?.valor_quitacao ?? 0);
    // Trade-in (bônus da montadora na troca por 0km) NÃO abate o repasse — mesma
    // regra de gerar-compromissos-proposta (decisão do usuário, 2026-11-03). O a
    // receber do bônus nasce lá (origem 'trade_in').
    const valorRepasse = Math.max(fechamento - quitacao - abatimentos, 0);

    if (ehTrocaCompromisso) {
      // Troca (moto entra como parte de pagamento): quitação do financiamento
      // (se houver) sempre em aberto. Repasse de equity nasce PAGO até o limite
      // do valor de venda da moto comprada; só a sobra que exceder esse valor
      // vira parcela em aberto (dinheiro real ainda devido ao cliente).
      const { data: contratosAtVenda } = avFin?.atendimento_id
        ? await admin
            .from('contratos')
            .select('id, ipva_tipo')
            .eq('atendimento_id', avFin.atendimento_id)
            .order('created_at', { ascending: false })
        : { data: [] };
      const contratoVendaTroca = ((contratosAtVenda || []) as any[]).find((c) => c.ipva_tipo !== 'COMPRA') ?? null;
      const { data: formasVenda } = contratoVendaTroca?.id
        ? await admin
            .from('formas_pagamento_contrato')
            .select('tipo, valor_total, valor_entrada, valor_financiado')
            .eq('contrato_id', contratoVendaTroca.id)
        : { data: [] };
      const valorVendaResidual = ((formasVenda || []) as any[]).reduce((s, f) => {
        if (String(f.tipo ?? '').toLowerCase().includes('financiamento')) {
          return s + Number(f.valor_entrada ?? 0) + Number(f.valor_financiado ?? 0);
        }
        return s + Number(f.valor_total ?? 0);
      }, 0);
      // `formas_pagamento_contrato` do contrato de venda nunca lista a moto da
      // troca como forma de pagamento — só o residual (dinheiro/financiamento)
      // pago ALÉM da troca — então usá-lo como se fosse o preço cheio da moto
      // nova inflava a "diferença" (fechamento - residual, em vez de fechamento
      // - preço cheio). Achado em produção (2026-09-30, moto placa OVO3I43):
      // repasse plenamente absorvido pela venda ficou travado em_aberto pra
      // sempre. Corrige só quando dá pra confirmar pelo dado fiscal De verdade
      // (a NF-e de venda já autorizada) — sem ela ainda emitida, mantém o
      // residual como estava (não dá pra assumir fechamento+residual = preço
      // cheio nesse ponto: quando a troca vale mais que a moto nova, o troco ao
      // cliente é tratado à parte, via agregado marcado como troco, e o
      // residual sozinho não distingue os dois casos).
      const { data: vendaNfRow } = avFin?.atendimento_id
        ? await admin
            .from('nfe_entradas')
            .select('valor_total')
            .eq('atendimento_id', avFin.atendimento_id)
            .in('operacao', ['venda_seminova', 'venda_0km'])
            .eq('status', 'processada')
            .eq('ambiente', 'producao')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
        : { data: null };
      const precoTotalNovaMoto = vendaNfRow?.valor_total != null
        ? Number(vendaNfRow.valor_total)
        : valorVendaResidual;

      const diferenca = Math.min(Math.max(fechamento - precoTotalNovaMoto, 0), valorRepasse);
      const restante = valorRepasse - diferenca;
      const itens: { valor: number; forma_pagamento_id: string; pago: boolean; observacoes: string; financeiro?: boolean }[] = [];
      // Quitação: compromisso separado, no nome do banco (sincronizarCompromissoQuitacao).
      // Sem banco informado ainda, fica como parcela aqui (regra antiga) para não sumir.
      if (quitacao > 0 && !avFin?.quitacao_instituicao_id) itens.push({ valor: quitacao, forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, pago: false, observacoes: OBS_PARCELA_QUITACAO });
      if (diferenca > 0) itens.push({ valor: diferenca, forma_pagamento_id: FORMA_PAGAMENTO_ID, pago: false, observacoes: OBS_PARCELA_REPASSE });
      // Parte que abate a venda: a moto entra como parte de pagamento — não financeira.
      if (restante > 0) itens.push({ valor: restante, forma_pagamento_id: FORMA_PAGAMENTO_ID, pago: true, observacoes: OBS_PARCELA_REPASSE, financeiro: false });
      if (itens.length === 0) {
        // Só quitação (sem repasse ao cliente): ela vai no compromisso do banco.
        try { await sincronizarCompromissoQuitacao(admin, entityId, callerId); } catch (e) { console.error('quitacao (nf compra)', e); }
        return;
      }
      const tipoTroca = itens.length > 1 ? 'parcelado' : 'unico';
      parcelasDesejadas = itens.map((it, i) => ({
        numero_parcela: i + 1,
        valor: it.valor,
        tipo: tipoTroca,
        forma_pagamento_id: it.forma_pagamento_id,
        pago: it.pago,
        observacoes: it.observacoes,
        ...(it.financeiro === false ? { financeiro: false } : {}),
      }));
      statusCompromissoTroca = itens.every((it) => it.pago) ? 'pago' : 'em_aberto';
    } else {
      // Quitação (financiamento a quitar): parcela à parte, sempre por BOLETO.
      // Repasse: segue as formas de pagamento lançadas na proposta de compra
      // (mesma regra de gerar-compromissos-proposta); o que não estiver coberto
      // por elas fica numa parcela Pix no vencimento padrão.
      const { data: formasCompra } = contratoFin?.id
        ? await admin
            .from('formas_pagamento_contrato')
            .select('tipo, forma_pagamento_id, valor_total, valor_entrada, valor_financiado, data_pagamento')
            .eq('contrato_id', contratoFin.id)
            .order('created_at', { ascending: true })
        : { data: [] };
      const itens: { valor: number; forma_pagamento_id: string; data_vencimento?: string; observacoes: string }[] = [];
      // Quitação: compromisso separado, no nome do banco (sincronizarCompromissoQuitacao).
      // Sem banco informado ainda, fica como parcela aqui (regra antiga) para não sumir.
      if (quitacao > 0 && !avFin?.quitacao_instituicao_id) itens.push({ valor: quitacao, forma_pagamento_id: FORMA_PAGAMENTO_BOLETO_ID, observacoes: OBS_PARCELA_QUITACAO });
      let cobertoFormas = 0;
      for (const f of ((formasCompra || []) as any[])) {
        const vencForma = typeof f.data_pagamento === 'string' && f.data_pagamento ? f.data_pagamento : undefined;
        const valores = String(f.tipo ?? '').toLowerCase().includes('financiamento')
          ? [Number(f.valor_entrada ?? 0), Number(f.valor_financiado ?? 0)]
          : [Number(f.valor_total ?? 0)];
        for (const v of valores) {
          if (v <= 0.005) continue;
          itens.push({ valor: v, forma_pagamento_id: f.forma_pagamento_id ?? FORMA_PAGAMENTO_ID, data_vencimento: vencForma, observacoes: OBS_PARCELA_REPASSE });
          cobertoFormas += v;
        }
      }
      const restanteRepasse = Math.round((valorRepasse - cobertoFormas) * 100) / 100;
      if (restanteRepasse > 0.005) itens.push({ valor: restanteRepasse, forma_pagamento_id: FORMA_PAGAMENTO_ID, observacoes: OBS_PARCELA_REPASSE });
      const tipoCompra = itens.length > 1 ? 'parcelado' : 'unico';
      // Moto de terceiro dada no pagamento de outra venda: o repasse abate aquela venda — não
      // financeiro (a quitação segue financeira). Decisão do usuário, 2026-11-17.
      const { data: tercFin } = await admin.from('atendimentos_motos').select('id')
        .eq('troca_terceiro_avaliacao_id', entityId).limit(1).maybeSingle();
      parcelasDesejadas = itens.map((it, i) => ({
        numero_parcela: i + 1,
        tipo: tipoCompra,
        ...it,
        ...(tercFin && it.observacoes === OBS_PARCELA_REPASSE ? { financeiro: false } : {}),
      }));
    }
    obsCompromisso = obsMoto(avFin?.marca, avFin?.modelo, avFin?.placa);
  }

  // Compromisso: o normal é já existir — criado na GERAÇÃO DA PROPOSTA por
  // `gerar-compromissos-proposta` (origem 'venda' / 'compra' / 'troca'). Aqui a
  // NF-e apenas RECONCILIA: vincula nfe_entrada_id e ajusta as parcelas não pagas
  // aos valores finais da nota. Só cria do zero se não achar nenhum (dados antigos).
  const numeroPrefix = cfg.compromissoTipo === 'receber' ? 'VND-R' : 'CPR-D';

  const buscaPorVinculo = porAvaliacao
    ? admin.from('compromissos').select('id').eq('avaliacao_id', entityId).in('origem', ['compra', 'troca'])
    : (contratoVendaId
        ? admin.from('compromissos').select('id').eq('contrato_id', contratoVendaId).eq('origem', 'venda')
        : null);
  const { data: compViaVinculo } = buscaPorVinculo
    ? await buscaPorVinculo.is('deleted_at', null).order('created_at', { ascending: true }).limit(1).maybeSingle()
    : { data: null };
  const { data: compViaNfe } = await admin
    .from('compromissos')
    .select('id')
    .eq('nfe_entrada_id', nfeRow.id)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  let compId: string | null = (compViaVinculo as any)?.id ?? (compViaNfe as any)?.id ?? null;

  if (compId) {
    // Reconcilia o cabeçalho com os dados finais da NF-e (não mexe se cancelado).
    await admin.from('compromissos')
      .update({
        nfe_entrada_id: nfeRow.id,
        empresa_id: nfeRow.empresa_id,
        fornecedor_id: nfeRow.fornecedor_id,
        numero_documento: nfeRow.numero ? `NF-${nfeRow.numero}` : null,
        observacoes: obsCompromisso,
        updated_by: callerId,
        // Repasse / compra direta: garante o plano certo mesmo se a proposta gerou com o de parte de pagamento.
        ...(planoRepasse ? { plano_conta_id: planoRepasse, centro_custo_id: CC_MOTOS_USADAS } : {}),
        ...(statusCompromissoTroca ? { status_compromisso: statusCompromissoTroca } : {}),
      })
      .eq('id', compId)
      .neq('status_compromisso', 'cancelada');
  } else {
    const { data: numeroCompromisso, error: numeroErr } = await admin.rpc('gerar_numero_compromisso', {
      _prefix: numeroPrefix,
    });
    if (numeroErr) console.error('erro ao gerar numero_compromisso', numeroErr);

    const { data: comp, error: compErr } = await admin
      .from('compromissos')
      .insert({
        empresa_id: nfeRow.empresa_id,
        fornecedor_id: nfeRow.fornecedor_id,
        natureza: compromissoNatureza,
        despesa_fixa: false,
        plano_conta_id: planoRepasse ?? cfg.planoContaId,
        centro_custo_id: planoRepasse ? CC_MOTOS_USADAS : cfg.centroCustoId,
        observacoes: obsCompromisso,
        status_compromisso: statusCompromissoTroca ?? 'em_aberto',
        nfe_entrada_id: nfeRow.id,
        origem: porAvaliacao ? (ehTrocaCompromisso ? 'troca' : 'compra') : 'venda',
        ...(porAvaliacao ? { avaliacao_id: entityId } : (contratoVendaId ? { contrato_id: contratoVendaId } : {})),
        numero_compromisso: (numeroCompromisso as string | null) ?? null,
        numero_documento: nfeRow.numero ? `NF-${nfeRow.numero}` : null,
        created_by: callerId,
      })
      .select('id')
      .maybeSingle();
    if (compErr || !comp?.id) {
      console.error('erro ao criar compromisso', compErr);
      return;
    }
    compId = comp.id;
  }

  // Parcelas: mantém as PAGAS; apaga e recria as demais com os valores finais.
  const { data: parcelasExistentes } = await admin
    .from('compromissos_parcelas')
    .select('numero_parcela, status_pagamento')
    .eq('compromisso_id', compId);
  const parcelasPagas = new Set(
    (parcelasExistentes || []).filter((p: any) => p.status_pagamento === 'pago').map((p: any) => p.numero_parcela),
  );
  await admin.from('compromissos_parcelas')
    .delete()
    .eq('compromisso_id', compId)
    .neq('status_pagamento', 'pago');

  const parcelasAInserir = parcelasDesejadas
    .filter((p) => !parcelasPagas.has(p.numero_parcela))
    .map((p) => ({
      compromisso_id: compId,
      numero_parcela: p.numero_parcela,
      valor: p.valor,
      data_vencimento: p.data_vencimento || vencStr,
      tipo: p.tipo,
      forma_pagamento_id: p.forma_pagamento_id,
      status_pagamento: p.pago ? 'pago' : 'em_aberto',
      ...(p.pago ? { data_pagamento: dataPagamento } : {}),
      ...(p.observacoes ? { observacoes: p.observacoes } : {}),
      ...(p.financeiro === false ? { financeiro: false } : {}),
    }));

  if (parcelasAInserir.length > 0) {
    await admin.from('compromissos_parcelas').insert(parcelasAInserir);
  }

  // Compra/troca de seminova: a quitação é um compromisso separado, no nome do
  // banco/consórcio (cria/atualiza e tira a parcela QUITAÇÃO antiga, se houver).
  if (porAvaliacao && cfg.planoContaId === PLANO_COMPRA_USADA) {
    try { await sincronizarCompromissoQuitacao(admin, entityId, callerId); }
    catch (e) { console.error('quitacao (nf compra)', e); }
  }
}

/**
 * NF-e de VENDA autorizada em produção num atendimento de troca: refaz a conta
 * do compromisso a pagar da moto que entrou. Se a NF-e de compra da troca saiu
 * antes da NF-e de venda, a "sobra devida ao cliente" foi calculada pelas
 * formas de pagamento da venda (residual), não pelo preço cheio da moto nova, e
 * ficaria em aberto para sempre (achados FKL2C73 / RED5D15, 2026-10-05).
 * Agora, com o valor da NF-e de venda: sobra = fechamento − valor da venda
 * (limitada ao repasse); o que passar disso nas parcelas de repasse em aberto
 * abate a venda e vira PAGO. Quitação (boleto) não muda.
 */
async function reconciliarTrocaAposNfVenda(admin: any, atendimentoId: string, valorNfVenda: number, dataPagamento: string) {
  const { data: at } = await admin.from('atendimentos_motos').select('interesse').eq('id', atendimentoId).maybeSingle();
  if ((at as any)?.interesse !== 'trocar' || !(valorNfVenda > 0)) return;

  const { data: avs } = await admin
    .from('avaliacoes')
    .select('id, valor_fechamento, valor_quitacao, trade_in')
    .eq('atendimento_id', atendimentoId);
  for (const av of ((avs || []) as any[])) {
    const { data: comp } = await admin
      .from('compromissos')
      .select('id')
      .eq('avaliacao_id', av.id)
      .in('origem', ['troca', 'compra'])
      .not('nfe_entrada_id', 'is', null)
      .is('deleted_at', null)
      .neq('status_compromisso', 'cancelada')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (!comp?.id) continue;

    const fechamento = Number(av.valor_fechamento ?? 0);
    const quitacao = Number(av.valor_quitacao ?? 0);
    // Trade-in fora do repasse (2026-11-03) — ver gerar-compromissos-proposta.
    const repasse = Math.max(fechamento - quitacao - await abatimentosCliente(admin, av.id), 0);
    const sobra = Math.min(Math.max(fechamento - valorNfVenda, 0), repasse);

    const { data: parcelas } = await admin
      .from('compromissos_parcelas')
      .select('id, numero_parcela, valor, status_pagamento, forma_pagamento_id, tipo, data_vencimento')
      .eq('compromisso_id', comp.id);
    const todas = (parcelas || []) as any[];
    // Parcelas de repasse em aberto (a de quitação é sempre boleto e não entra).
    const abertas = todas
      .filter((p) => p.status_pagamento === 'em_aberto' && p.forma_pagamento_id !== FORMA_PAGAMENTO_BOLETO_ID)
      .sort((a, b) => b.numero_parcela - a.numero_parcela);
    let excesso = Math.round((abertas.reduce((s, p) => s + Number(p.valor), 0) - sobra) * 100) / 100;
    if (excesso <= 0.005) continue;

    let proximoNumero = Math.max(0, ...todas.map((p) => Number(p.numero_parcela))) + 1;
    for (const p of abertas) {
      if (excesso <= 0.005) break;
      const valor = Number(p.valor);
      if (valor <= excesso + 0.005) {
        await admin.from('compromissos_parcelas')
          .update({ status_pagamento: 'pago', data_pagamento: dataPagamento, observacoes: OBS_PARCELA_REPASSE, financeiro: false })
          .eq('id', p.id);
        excesso -= valor;
      } else {
        // Parte da parcela abate a venda: reduz a aberta e lança a parte paga à parte.
        await admin.from('compromissos_parcelas')
          .update({ valor: Math.round((valor - excesso) * 100) / 100, observacoes: OBS_PARCELA_REPASSE })
          .eq('id', p.id);
        await admin.from('compromissos_parcelas').insert({
          compromisso_id: comp.id,
          numero_parcela: proximoNumero++,
          valor: Math.round(excesso * 100) / 100,
          data_vencimento: p.data_vencimento,
          tipo: 'parcelado',
          forma_pagamento_id: p.forma_pagamento_id,
          status_pagamento: 'pago',
          data_pagamento: dataPagamento,
          observacoes: OBS_PARCELA_REPASSE,
          financeiro: false, // parte que abate a venda (moto parte de pagamento)
        });
        excesso = 0;
      }
    }

    const { data: depois } = await admin.from('compromissos_parcelas').select('status_pagamento').eq('compromisso_id', comp.id);
    const tudoPago = ((depois || []) as any[]).every((p) => p.status_pagamento === 'pago');
    await admin.from('compromissos')
      .update({ status_compromisso: tudoPago ? 'pago' : 'em_aberto' })
      .eq('id', comp.id)
      .neq('status_compromisso', 'cancelada');
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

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

  const acao: 'consultar' | 'cancelar' | 'emitir' | 'vincular_transferencia_saida' =
    body.acao === 'consultar' ? 'consultar'
      : body.acao === 'cancelar' ? 'cancelar'
      : body.acao === 'vincular_transferencia_saida' ? 'vincular_transferencia_saida'
      : 'emitir';
  const tipo: Operacao = Object.prototype.hasOwnProperty.call(CFG, body.tipo as string)
    ? (body.tipo as Operacao)
    : 'compra';
  const cfg = CFG[tipo];
  const ehVenda = cfg.keyBy === 'atendimento';
  const ehPor0km = cfg.keyBy === 'estoque_moto_nova';
  const ehTransferenciaEstoque = tipo === 'transferencia_saida' || tipo === 'transferencia_entrada';
  const ehTransferenciaEstoque0km = tipo === 'transferencia_saida_0km' || tipo === 'transferencia_entrada_0km';
  // Compra/consignação/devolução simbólica/transferência de moto seminova
  // entram no departamento "motos_seminovas" (é sempre a mesma moto usada da
  // compra — a transferência não vira "moto nova"); a de 0km fica em "motos".
  const departamento = (tipo === 'compra' || tipo === 'consignacao' || tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf' || tipo === 'transferencia' || ehTransferenciaEstoque
    || tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_transferencia') ? 'motos_seminovas' : 'motos';

  const avaliacaoId = typeof body.avaliacao_id === 'string' ? body.avaliacao_id : '';
  const atendimentoIdBody = typeof body.atendimento_id === 'string' ? body.atendimento_id : '';
  const empresaIdBody = typeof body.empresa_id === 'string' ? body.empresa_id : '';
  const estoqueMotoNovaIdBody = typeof body.estoque_moto_nova_id === 'string' ? body.estoque_moto_nova_id : '';
  // Loja de destino da transferência de estoque — mesma pros dois passos
  // (saída e entrada); o backend resolve a empresa a partir dela (loja_empresas).
  const destinoLojaIdBody = typeof body.destino_loja_id === 'string' ? body.destino_loja_id : '';
  if (ehVenda && !atendimentoIdBody) return jsonResponse({ error: 'atendimento_id é obrigatório' }, 400);
  if (ehPor0km && !estoqueMotoNovaIdBody) return jsonResponse({ error: 'estoque_moto_nova_id é obrigatório' }, 400);
  if (!ehVenda && !ehPor0km && !avaliacaoId) return jsonResponse({ error: 'avaliacao_id é obrigatório' }, 400);

  // ---- Carrega contexto (avaliacao p/ entrada, estoque_motos p/ venda) + atendimento + acesso ----
  let av: any = null;
  let estoqueMoto: any = null;
  let atendimentoId = '';
  // Moto 0km em estoque — só preenchido pra transferencia_saida_0km/
  // transferencia_entrada_0km, que não têm avaliacao nem atendimento
  // próprios (a moto pode nunca ter sido atendida, só recebida da fábrica).
  let emn0km: any = null;

  let ehVenda0km = false;
  if (ehPor0km) {
    const { data: en } = await admin
      .from('estoque_motos_novas')
      .select(
        'id, empresa_id, loja_id, chassi, placa, renavam, ncm, valor, valor_custo, numero_nf_entrada, nfe_item_id, ' +
          'ano_fabricacao, ano_modelo, cilindrada, cor, marca:marca_id(nome), modelo:modelo_id(nome), ' +
          'potencia_motor, peso_liquido, peso_bruto, numero_motor, codigo_cor_fabricante, codigo_cor_denatran, ' +
          'codigo_marca_modelo_denatran, icms_st_bc_retido, icms_st_valor_substituto, icms_st_valor_retido, ' +
          'tipo_operacao, condicao_veiculo, tipo_combustivel, especie_veiculo, tipo_veiculo, codigo_vin, ' +
          'restricao_veiculo, tipo_pintura',
      )
      .eq('id', estoqueMotoNovaIdBody)
      .maybeSingle();
    if (!en) return jsonResponse({ error: 'Moto 0km não encontrada.' }, 404);
    emn0km = { ...en, marca: nomeCat((en as any).marca), modelo: nomeCat((en as any).modelo) };
  } else if (ehVenda) {
    atendimentoId = atendimentoIdBody;
    const { data: mi } = await admin
      .from('motos_interesse')
      .select('estoque_moto_id, estoque_tipo')
      .eq('atendimento_id', atendimentoId)
      .not('estoque_moto_id', 'is', null)
      .limit(1)
      .maybeSingle();
    if (!mi?.estoque_moto_id) return jsonResponse({ error: 'Moto do estoque não vinculada ao atendimento.' }, 409);
    ehVenda0km = mi.estoque_tipo === '0km';
    if (ehVenda0km) {
      const { data: en } = await admin
        .from('estoque_motos_novas')
        .select('*, marca:marca_id(nome), modelo:modelo_id(nome)')
        .eq('id', mi.estoque_moto_id)
        .maybeSingle();
      if (!en) return jsonResponse({ error: 'Moto 0km do estoque não encontrada.' }, 404);
      // Normaliza para o mesmo shape que estoque_motos (avaliacao/moto_nova).
      estoqueMoto = {
        ...en,
        status: en.status,
        moto_nova_id: en.id,
        moto_nova: {
          marca: nomeCat(en.marca), modelo: nomeCat(en.modelo),
          ano_fabricacao: en.ano_fabricacao, ano_modelo: en.ano_modelo,
          cilindrada: en.cilindrada, cor: en.cor, placa: en.placa,
          chassi: en.chassi, renavam: en.renavam, ncm: en.ncm, valor: en.valor,
          numero_nf_entrada: en.numero_nf_entrada ?? null,
          // Specs do grupo estruturado veicProd (veículo novo).
          potencia_motor: en.potencia_motor ?? null,
          peso_liquido: en.peso_liquido ?? null,
          peso_bruto: en.peso_bruto ?? null,
          numero_motor: en.numero_motor ?? null,
          codigo_cor_fabricante: en.codigo_cor_fabricante ?? null,
          codigo_cor_denatran: en.codigo_cor_denatran ?? null,
          codigo_marca_modelo_denatran: en.codigo_marca_modelo_denatran ?? null,
          tipo_operacao: en.tipo_operacao ?? null,
          condicao_veiculo: en.condicao_veiculo ?? null,
          tipo_combustivel: en.tipo_combustivel ?? null,
          especie_veiculo: en.especie_veiculo ?? null,
          tipo_veiculo: en.tipo_veiculo ?? null,
          codigo_vin: en.codigo_vin ?? null,
          restricao_veiculo: en.restricao_veiculo ?? null,
          tipo_pintura: en.tipo_pintura ?? null,
          // ICMS-ST retido anteriormente (grupo <ICMS60> — transcrito da NF de entrada).
          icms_st_bc_retido: en.icms_st_bc_retido ?? null,
          icms_st_valor_substituto: en.icms_st_valor_substituto ?? null,
          icms_st_valor_retido: en.icms_st_valor_retido ?? null,
        },
      };

      // Fallback: sem os valores de ICMS-ST retido cadastrados na moto (não passou
      // pelo "Liberar Estoque" do SisFin), extrai direto do XML da NF-e de entrada
      // vinculada e cacheia na moto pra próximas emissões e pro card do contrato.
      const mnRef = estoqueMoto.moto_nova;
      if (!(Number(mnRef.icms_st_bc_retido) > 0) || !(Number(mnRef.icms_st_valor_retido) > 0)) {
        const { data: nfEnt } = await admin
          .from('nfe_entradas')
          .select('xml_raw')
          .eq('estoque_moto_nova_id', en.id)
          .eq('operacao', 'compra')
          .not('xml_raw', 'is', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const st = nfEnt?.xml_raw ? stRetidoDoXmlEntrada(String(nfEnt.xml_raw)) : null;
        if (st) {
          mnRef.icms_st_bc_retido = st.bc;
          mnRef.icms_st_valor_substituto = st.subst;
          mnRef.icms_st_valor_retido = st.ret;
          await admin.from('estoque_motos_novas')
            .update({ icms_st_bc_retido: st.bc, icms_st_valor_substituto: st.subst, icms_st_valor_retido: st.ret })
            .eq('id', en.id)
            .is('icms_st_bc_retido', null);
        }
      }
    } else {
      const { data: em } = await admin
        .from('estoque_motos')
        .select(
          '*, avaliacao:avaliacao_id(marca:marca_id(nome), modelo:modelo_id(nome), ano_fabricacao, ano_modelo, cilindrada, cor, placa, chassi, renavam, km, valor_fechamento, valor_nf_entrada, tipo_aquisicao)',
        )
        .eq('id', mi.estoque_moto_id)
        .maybeSingle();
      if (!em) return jsonResponse({ error: 'Moto do estoque não encontrada.' }, 404);
      if ((em as any).avaliacao) {
        (em as any).avaliacao.marca = nomeCat((em as any).avaliacao.marca);
        (em as any).avaliacao.modelo = nomeCat((em as any).avaliacao.modelo);
      }
      estoqueMoto = em;
    }
  } else {
    const { data: avRow } = await admin
      .from('avaliacoes')
      .select(
        'id, atendimento_id, aprovacao_status, consulta_realizada, valor_fechamento, ' +
          'avaliacao_consignacao, valor_consignacao_nota, consignacao_status, valor_nf_entrada, ' +
          'marca:marca_id(nome), modelo:modelo_id(nome), ano_fabricacao, ano_modelo, cilindrada, cor, placa, chassi, renavam, km, tipo_aquisicao',
      )
      .eq('id', avaliacaoId)
      .maybeSingle();
    if (!avRow) return jsonResponse({ error: 'Avaliação não encontrada' }, 404);
    av = { ...avRow, marca: nomeCat((avRow as any).marca), modelo: nomeCat((avRow as any).modelo) };
    atendimentoId = avRow.atendimento_id;
  }

  // Moto 0km em estoque não tem atendimento próprio — acesso é por cargo
  // (master sempre; gerente só se tiver acesso à loja ATUAL da moto).
  let atendimento: any = null;
  if (ehPor0km) {
    let temAcesso = roleData.app_role === 'master';
    if (!temAcesso && emn0km?.loja_id) {
      const { data: ok } = await admin.rpc('has_master_or_gerente_empresa', {
        _user_id: caller.id,
        _loja_id: emn0km.loja_id,
      });
      temAcesso = !!ok;
    }
    if (!temAcesso) return jsonResponse({ error: 'Forbidden: sem acesso a esta moto' }, 403);
  } else {
    const { data: atendimentoRow } = await admin
      .from('atendimentos_motos')
      .select('id, cliente_id, loja_id, vendedor_id, interesse, retirada_presencial, tipo_atendimento, troca_terceiro_avaliacao_id')
      .eq('id', atendimentoId)
      .maybeSingle();
    if (!atendimentoRow) return jsonResponse({ error: 'Atendimento não encontrado' }, 404);
    atendimento = atendimentoRow;

    const isVendedor = atendimento.vendedor_id === caller.id;
    let temAcesso = isVendedor || roleData.app_role === 'master';
    if (!temAcesso && atendimento.loja_id) {
      const { data: ok } = await admin.rpc('has_master_or_gerente_empresa', {
        _user_id: caller.id,
        _loja_id: atendimento.loja_id,
      });
      temAcesso = !!ok;
    }
    if (!temAcesso) return jsonResponse({ error: 'Forbidden: sem acesso a este atendimento' }, 403);
  }

  const entityId = ehVenda ? atendimentoId : (ehPor0km ? estoqueMotoNovaIdBody : avaliacaoId);

  // Retirada presencial (só venda — mesmo esquema do crm-novo/ofc, docs-fiscal-299
  // difal-ec87.md §6.3/§6.4): o cliente de outra UF vem à loja e leva a moto. A UF FISCAL da
  // operação vira a da empresa (CFOP 5xxx, alíquota interna, idDest=1, sem DIFAL); o endereço
  // do destinatário continua o real e a NF-e leva o grupo <entrega> com o endereço da loja.
  // Marcado no card "NF-e de Venda" do contrato: a emissão manda o valor e ele fica gravado
  // em atendimentos_motos.retirada_presencial.
  let retiradaPresencial = false;
  if (ehVenda && atendimento) {
    if (acao === 'emitir' && typeof body.retirada_presencial === 'boolean' && body.retirada_presencial !== (atendimento.retirada_presencial === true)) {
      await admin.from('atendimentos_motos').update({ retirada_presencial: body.retirada_presencial }).eq('id', atendimentoId);
      atendimento.retirada_presencial = body.retirada_presencial;
    }
    // Atendimento presencial é sempre retirada presencial (a tela trava o checkbox); o online
    // segue o campo (padrão true — desmarcado = envio, com DIFAL).
    retiradaPresencial = String(atendimento.tipo_atendimento ?? '').trim().toLowerCase() === 'presencial'
      || atendimento.retirada_presencial !== false;
  }

  // Nome exibido no historico segue o padrao do sistema: user_roles.nome.
  const callerName =
    (roleData.nome as string | undefined) ||
    (caller.user_metadata?.full_name as string | undefined) ||
    (caller.user_metadata?.name as string | undefined) ||
    null;

  // Ambiente da EMISSÃO: escolha explícita do front (botão NF-e Homologação/Produção)
  // tem prioridade; sem escolha, cai na env var do servidor (fallback histórico).
  // "consultar" ignora isto — usa o ambiente já gravado na própria linha (nfeRow),
  // porque uma mesma entidade pode ter linhas de homologação E de produção.
  const ambienteDefault = (Deno.env.get('FOCUS_NFE_AMBIENTE') as FocusAmbiente) || 'homologacao';
  const ambiente: FocusAmbiente = body.ambiente === 'producao' ? 'producao' : body.ambiente === 'homologacao' ? 'homologacao' : ambienteDefault;
  const base = focusBaseUrl(ambiente);
  // Ref fixo por entidade — normalmente 1 NF-e por atendimento/avaliação. Cada emissão
  // sobre uma linha já autorizada (reemissão em homologação, ou a 1ª emissão em
  // produção depois de homologação) gera um ref novo pra não colidir na Focus — ver
  // "acao: emitir" mais abaixo. "consultar" usa o ref_externa gravado na própria linha.
  const ref = `${cfg.refPrefix}-${entityId}`;

  // Moto consignada (ou convertida a partir de consignação) só pode mudar de
  // loja dentro da MESMA empresa (mesma raiz de CNPJ: matriz <-> filial). Entre
  // empresas diferentes, bloqueado — decisão do usuário 2026-10-09. Vale para
  // as etapas que recebem loja de destino: devolução simbólica, compra no
  // destino e transferência comum.
  if (acao === 'emitir' && avaliacaoId && destinoLojaIdBody
    && (tipo === 'devolucao_consignacao' || tipo === 'compra' || tipo === 'transferencia_saida')) {
    const [{ data: avTipo }, { data: emOrigem }] = await Promise.all([
      admin.from('avaliacoes').select('tipo_aquisicao').eq('id', avaliacaoId).maybeSingle(),
      admin.from('estoque_motos').select('loja_id').eq('avaliacao_id', avaliacaoId).maybeSingle(),
    ]);
    if (['consignada', 'convertida'].includes(String((avTipo as any)?.tipo_aquisicao || '')) && (emOrigem as any)?.loja_id) {
      const lojaCnpj = async (lojaId: string) => {
        const { data } = await admin.from('loja_empresas').select('empresas:empresa_id(cnpj)').eq('id', lojaId).maybeSingle();
        return String((data as any)?.empresas?.cnpj || '').replace(/\D/g, '');
      };
      const [cnpjOrigem, cnpjDestino] = await Promise.all([lojaCnpj((emOrigem as any).loja_id), lojaCnpj(destinoLojaIdBody)]);
      if (cnpjOrigem && cnpjDestino && cnpjOrigem.slice(0, 8) !== cnpjDestino.slice(0, 8)) {
        return jsonResponse({
          error: 'Moto consignada não pode ser transferida para empresa de CNPJ diferente — só entre matriz e filial da mesma empresa.',
        }, 409);
      }
    }
  }

  // Transferência de moto CONSIGNADA entre empresas (TransferenciaEstoqueDialog,
  // pedido do usuário 2026-10-08): mesma estrutura de duas etapas da
  // transferência, mas com as naturezas da cadeia de consignação — 1) devolução
  // simbólica pela empresa de origem e 2) COMPRA pela empresa de destino
  // escolhida (a moto sai da consignação e passa a ser estoque próprio dela).
  // A compra marca a loja de destino em transferencia_destino_loja_id; o
  // polling/cancelamento (que não mandam destino_loja_id) lê da própria linha.
  let compraDestinoLojaId = '';
  if (tipo === 'compra') {
    if (acao === 'emitir') {
      compraDestinoLojaId = destinoLojaIdBody;
    } else {
      const { data: compraAtual } = await admin
        .from('nfe_entradas').select('transferencia_destino_loja_id')
        .eq('avaliacao_id', avaliacaoId).eq('operacao', 'compra')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      compraDestinoLojaId = (compraAtual as any)?.transferencia_destino_loja_id || '';
    }
  }

  // Transferência de moto consignada (2026-11-24): devolução ao cliente (5918/6918)
  // pela empresa que está com a consignação + NOVA consignação pela loja de destino.
  // consigAtual = NF de consignação vigente (a última autorizada): quem está com a moto.
  let consigAtual: { id: string; empresa_id: string | null; created_at: string; transferencia_destino_loja_id: string | null } | null = null;
  if (avaliacaoId && (tipo === 'consignacao' || tipo === 'devolucao_consignacao_transf' || tipo === 'devolucao_consignacao' || tipo === 'compra')) {
    const { data } = await admin.from('nfe_entradas').select('id, empresa_id, created_at, transferencia_destino_loja_id')
      .eq('avaliacao_id', avaliacaoId).eq('operacao', 'consignacao').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    consigAtual = (data as any) ?? null;
  }
  // Nova consignação da transferência: loja de destino no body (emitir) ou na própria linha.
  let consigDestinoLojaId = '';
  if (tipo === 'consignacao') {
    if (acao === 'emitir') {
      consigDestinoLojaId = destinoLojaIdBody;
    } else {
      const { data: consigLinha } = await admin.from('nfe_entradas').select('transferencia_destino_loja_id')
        .eq('avaliacao_id', avaliacaoId).eq('operacao', 'consignacao')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      consigDestinoLojaId = (consigLinha as any)?.transferencia_destino_loja_id || '';
    }
  }
  // Devolução da transferência: emite quem está com a consignação; consultar/cancelar
  // usam a empresa gravada na própria linha (depois da transferência a vigente é outra).
  let empresaDevolucaoTransf: string | null = null;
  if (tipo === 'devolucao_consignacao_transf') {
    if (acao === 'emitir') {
      empresaDevolucaoTransf = consigAtual?.empresa_id ?? null;
    } else {
      const { data: devLinha } = await admin.from('nfe_entradas').select('empresa_id')
        .eq('avaliacao_id', avaliacaoId).eq('operacao', 'devolucao_consignacao_transf')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      empresaDevolucaoTransf = (devLinha as any)?.empresa_id ?? null;
    }
  }

  // ---- Empresa + token Focus ----
  // Transferência de estoque: o emitente NÃO vem do atendimento original (que
  // é só o da avaliação/compra) — vem de quem hoje é dona da moto no estoque
  // (saída) ou de quem vai passar a ser dona (entrada, empresa escolhida no
  // popup). Uma moto pode já ter sido transferida antes, então a empresa do
  // atendimento original pode não ser mais a dona atual.
  let empresaId: string;
  let destinoEmpresaIdTransf: string | null = null;
  let origemEmpresaIdTransf: string | null = null;
  // Id/chave da NF de saída correspondente — só preenchidos/usados pra
  // transferencia_entrada (linka as duas notas via
  // nfe_entradas.transferencia_par_id + grupo NFref no XML da entrada).
  let saidaNfIdParaEntrada: string | null = null;
  let saidaChaveParaEntrada: string | null = null;
  if ((ehTransferenciaEstoque || ehTransferenciaEstoque0km) && acao !== 'emitir') {
    // 'consultar'/'cancelar' (inclusive o polling automático do front, que
    // NUNCA manda destino_loja_id) não podem exigir esse body — a empresa
    // certa já está gravada na própria linha da NF-e desta operação. Achado
    // real 2026-09-24: sem esse desvio, o polling de uma saída em
    // homologação falhava pra sempre com "destino_loja_id é obrigatório" e a
    // nota nunca saía de "processando".
    const chaveNfe = ehTransferenciaEstoque0km ? 'estoque_moto_nova_id' : 'avaliacao_id';
    const { data: nfeAtual } = await admin
      .from('nfe_entradas').select('empresa_id')
      .eq(chaveNfe, entityId).eq('operacao', tipo)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!nfeAtual?.empresa_id) return jsonResponse({ error: 'Nenhuma NF-e desta transferência encontrada.' }, 404);
    empresaId = nfeAtual.empresa_id;
  } else if (ehTransferenciaEstoque) {
    if (!destinoLojaIdBody) return jsonResponse({ error: 'destino_loja_id é obrigatório.' }, 400);
    const { data: emAtual } = await admin.from('estoque_motos').select('loja_id').eq('avaliacao_id', avaliacaoId).maybeSingle();
    if (!emAtual?.loja_id) return jsonResponse({ error: 'Moto não encontrada no estoque (sem loja_id).' }, 409);
    const [{ data: lojaOrigem }, { data: lojaDestino }] = await Promise.all([
      admin.from('loja_empresas').select('empresa_id').eq('id', emAtual.loja_id).maybeSingle(),
      admin.from('loja_empresas').select('empresa_id').eq('id', destinoLojaIdBody).maybeSingle(),
    ]);
    if (!lojaOrigem?.empresa_id) return jsonResponse({ error: 'Loja atual da moto sem empresa vinculada.' }, 400);
    if (!lojaDestino?.empresa_id) return jsonResponse({ error: 'Loja de destino sem empresa vinculada.' }, 400);
    if (lojaOrigem.empresa_id === lojaDestino.empresa_id) {
      return jsonResponse({ error: 'A loja de destino pertence à mesma empresa da origem.' }, 400);
    }
    destinoEmpresaIdTransf = lojaDestino.empresa_id;
    origemEmpresaIdTransf = lojaOrigem.empresa_id;
    empresaId = tipo === 'transferencia_saida' ? lojaOrigem.empresa_id : lojaDestino.empresa_id;
  } else if (ehTransferenciaEstoque0km) {
    if (!destinoLojaIdBody) return jsonResponse({ error: 'destino_loja_id é obrigatório.' }, 400);
    // estoque_motos_novas já tem empresa_id direto (não precisa passar por
    // loja_empresas pra achar a origem, diferente da seminova).
    if (!emn0km?.empresa_id) return jsonResponse({ error: 'Moto 0km sem empresa vinculada.' }, 409);
    const { data: lojaDestino } = await admin.from('loja_empresas').select('empresa_id').eq('id', destinoLojaIdBody).maybeSingle();
    if (!lojaDestino?.empresa_id) return jsonResponse({ error: 'Loja de destino sem empresa vinculada.' }, 400);
    if (emn0km.empresa_id === lojaDestino.empresa_id) {
      return jsonResponse({ error: 'A loja de destino pertence à mesma empresa da origem.' }, 400);
    }
    destinoEmpresaIdTransf = lojaDestino.empresa_id;
    origemEmpresaIdTransf = emn0km.empresa_id;
    empresaId = tipo === 'transferencia_saida_0km' ? emn0km.empresa_id : lojaDestino.empresa_id;
  } else if (tipo === 'devolucao_transferencia') {
    // Emitente é quem hoje é dona da moto no estoque (o destino da
    // transferência original, não o atendimento/loja de origem, que já
    // mudou) — mesmo raciocínio da empresa dinâmica da transferência.
    const { data: emAtual } = await admin.from('estoque_motos').select('loja_id').eq('avaliacao_id', avaliacaoId).maybeSingle();
    if (!emAtual?.loja_id) return jsonResponse({ error: 'Moto não encontrada no estoque (sem loja_id).' }, 409);
    const { data: lojaAtual } = await admin.from('loja_empresas').select('empresa_id').eq('id', emAtual.loja_id).maybeSingle();
    if (!lojaAtual?.empresa_id) return jsonResponse({ error: 'Loja atual da moto sem empresa vinculada.' }, 400);
    empresaId = lojaAtual.empresa_id;
  } else if (tipo === 'devolucao_transferencia_0km') {
    if (!emn0km?.empresa_id) return jsonResponse({ error: 'Moto 0km sem empresa vinculada.' }, 409);
    empresaId = emn0km.empresa_id;
  } else if (tipo === 'devolucao_consignacao_transf' && empresaDevolucaoTransf) {
    // Devolução da transferência de consignada: emitente = empresa com a consignação vigente.
    empresaId = empresaDevolucaoTransf;
  } else if (tipo === 'consignacao' && consigDestinoLojaId) {
    // Nova consignação da transferência: emitente = empresa da loja de destino.
    const { data: lojaDestinoConsig } = await admin.from('loja_empresas').select('empresa_id').eq('id', consigDestinoLojaId).maybeSingle();
    if (!lojaDestinoConsig?.empresa_id) return jsonResponse({ error: 'Loja de destino sem empresa vinculada.' }, 400);
    empresaId = lojaDestinoConsig.empresa_id;
  } else if ((tipo === 'devolucao_consignacao' || (tipo === 'compra' && !compraDestinoLojaId))
    && consigAtual?.transferencia_destino_loja_id && consigAtual.empresa_id) {
    // Moto que chegou por transferência de consignada: a conversão (devolução simbólica +
    // compra) é da empresa que está com a consignação vigente, não a do atendimento original.
    empresaId = consigAtual.empresa_id;
  } else if (compraDestinoLojaId) {
    // Compra da transferência de moto consignada: emitente = empresa da loja de destino.
    const { data: lojaDestino } = await admin.from('loja_empresas').select('empresa_id').eq('id', compraDestinoLojaId).maybeSingle();
    if (!lojaDestino?.empresa_id) return jsonResponse({ error: 'Loja de destino sem empresa vinculada.' }, 400);
    empresaId = lojaDestino.empresa_id;
  } else {
    const { data: lojaEmpresa } = await admin
      .from('loja_empresas')
      .select('empresa_id')
      .eq('id', atendimento.loja_id)
      .maybeSingle();
    const empresaVinculada = lojaEmpresa?.empresa_id;
    if (!empresaVinculada) return jsonResponse({ error: 'Loja sem empresa vinculada' }, 400);

    // Empresa emitente: se o front enviou uma escolha, ela precisa ser a empresa
    // vinculada à loja do atendimento (loja_empresas.id = atendimento.loja_id).
    empresaId = empresaVinculada;
    if (empresaIdBody) {
      if (empresaIdBody !== empresaVinculada) {
        return jsonResponse(
          { error: 'Empresa selecionada não está vinculada à loja do atendimento.' },
          400,
        );
      }
      empresaId = empresaIdBody;
    }
    // Moto em demonstração com o retorno feito: a NF-e de venda sai pelo CNPJ da dona, mesmo com o
    // atendimento na loja de destino (pedido do usuário, 2026-12-09).
    if (ehVenda && (estoqueMoto as any)?.demonstracao_empresa_id && (estoqueMoto as any)?.demonstracao_retorno_nfe_id) {
      empresaId = (estoqueMoto as any).demonstracao_empresa_id;
    }
  }

  const { data: empresa } = await admin
    .from('empresas')
    .select('id, cnpj, regime_tributario, uf, logradouro, numero, complemento, bairro, cidade, cep, codigo_municipio_ibge')
    .eq('id', empresaId)
    .maybeSingle();

  const { data: focusCfg } = await admin
    .from('empresas_focus_config')
    .select('token_homologacao, token_producao, habilitado')
    .eq('empresa_id', empresaId)
    .maybeSingle();

  const token = ambiente === 'producao' ? focusCfg?.token_producao : focusCfg?.token_homologacao;

  const nfeKey = ehVenda ? 'atendimento_id' : (ehPor0km ? 'estoque_moto_nova_id' : 'avaliacao_id');
  // Escopado por `tipo`: uma mesma avaliação pode ter várias operações em
  // sequência (consignação -> devolução simbólica -> compra), cada uma com seu
  // próprio ciclo de NF-e — nunca pegar a "última linha" de outra operação.
  const buscarNfe = () =>
    admin.from('nfe_entradas').select('*').eq(nfeKey, entityId).eq('operacao', tipo)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();

  // Só conta como devolvida se a devolução for POSTERIOR à própria NF de
  // produção em questão — senão uma devolução antiga (de um ciclo anterior:
  // venda1 -> devolvida -> venda2) ficaria liberando reemissão pra sempre,
  // mesmo com uma venda2 nova e válida (nunca devolvida) já em produção.
  const foiDevolvida = async (nfProducaoCreatedAt: string | null | undefined) => {
    const devolucaoTipo = DEVOLUCAO_DE[tipo];
    if (!devolucaoTipo || !nfProducaoCreatedAt) return false;
    const { data } = await admin.from('nfe_entradas').select('created_at').eq(nfeKey, entityId).eq('operacao', devolucaoTipo)
      .eq('ambiente', 'producao').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return !!data && new Date(data.created_at).getTime() > new Date(nfProducaoCreatedAt).getTime();
  };

  // =====================================================================
  // acao: vincular_transferencia_saida
  // =====================================================================
  // Pedido do usuário, 2026-09-30: sem operação nova pra moto enviada "como
  // demonstração" pra outra empresa/UF — é a MESMA saída de transferência
  // (CFOP escolhido livremente na hora da emissão externa, seja 949/152 de
  // transferência de propriedade ou 912 de demonstração), só que emitida
  // fora do bpm-novo (direto na Focus). Aqui só vincula o XML já autorizado
  // como `transferencia_saida_0km`, pra aparecer no mesmo popup de
  // Transferência de Estoque e poder cancelar pelo botão padrão (que
  // precisa do `ref` da Focus usado na emissão, não vem no XML em si).
  if (acao === 'vincular_transferencia_saida') {
    if (tipo !== 'transferencia_saida_0km') return jsonResponse({ error: 'Ação só suportada para transferencia_saida_0km' }, 400);
    if (!emn0km) return jsonResponse({ error: 'Moto 0km não encontrada.' }, 404);
    const xml = typeof body.xml === 'string' ? body.xml.trim() : '';
    const refFocus = typeof body.ref === 'string' ? body.ref.trim() : '';
    if (!xml) return jsonResponse({ error: 'xml é obrigatório' }, 400);
    if (!refFocus) return jsonResponse({ error: 'ref (referência da Focus usada na emissão) é obrigatório' }, 400);

    const campo = (tag: string) => xml.match(new RegExp(`<${tag}>([^<]+)</${tag}>`))?.[1] ?? null;
    const chave = xml.match(/<chNFe>(\d{44})<\/chNFe>/)?.[1] ?? xml.match(/Id="NFe(\d{44})"/)?.[1] ?? null;
    const numero = campo('nNF');
    const serie = campo('serie');
    const dataEmissao = campo('dhEmi');
    const valorTotal = campo('vNF');
    const cfopXml = campo('CFOP');
    const cnpjEmitXml = (campo('CNPJ') || '').replace(/\D/g, '');
    if (!chave || !numero || !serie || !dataEmissao || !valorTotal || !cfopXml) {
      return jsonResponse({ error: 'Não consegui extrair chave/número/série/data/valor/CFOP do XML — confira se é o XML completo (nfeProc).' }, 400);
    }

    const { data: empresaMoto } = await admin.from('empresas').select('cnpj').eq('id', emn0km.empresa_id).maybeSingle();
    const cnpjEmpresaMoto = String(empresaMoto?.cnpj || '').replace(/\D/g, '');
    if (cnpjEmitXml && cnpjEmpresaMoto && cnpjEmitXml !== cnpjEmpresaMoto) {
      return jsonResponse({ error: `O CNPJ emitente do XML (${cnpjEmitXml}) não é o da empresa atual dessa moto (${cnpjEmpresaMoto}) — confira se é a NF certa.` }, 409);
    }

    const { data: jaVinculada } = await admin.from('nfe_entradas').select('id')
      .eq('estoque_moto_nova_id', estoqueMotoNovaIdBody).eq('operacao', 'transferencia_saida_0km')
      .neq('status', 'cancelada').limit(1).maybeSingle();
    if (jaVinculada) return jsonResponse({ error: 'Esta moto já tem uma NF de saída de transferência vinculada (e não cancelada).' }, 409);

    const { data: natureza } = await admin.from('naturezas_operacao').select('id')
      .eq('empresa_id', emn0km.empresa_id).eq('cfop', cfopXml).eq('ativo', true).limit(1).maybeSingle();

    const { data: inserida, error: insErr } = await admin.from('nfe_entradas').insert({
      empresa_id: emn0km.empresa_id,
      // Só os 44 dígitos — "NFe" é o prefixo do atributo Id do XML, não faz
      // parte da chave de acesso em si (usada depois como NFref de outra NF).
      chave_nfe: chave,
      numero,
      serie,
      data_emissao: dataEmissao,
      data_entrada: dataEmissao,
      valor_total: Number(valorTotal),
      valor_frete: 0,
      valor_desconto: 0,
      status: 'processada',
      etapa_entrada: 'conferencia',
      departamento: 'motos',
      estoque_moto_nova_id: estoqueMotoNovaIdBody,
      natureza_operacao_id: natureza?.id ?? null,
      ref_externa: refFocus,
      focus_status: 'autorizado',
      ambiente: 'producao',
      operacao: 'transferencia_saida_0km',
      xml_raw: xml,
    }).select('*').maybeSingle();
    if (insErr) return jsonResponse({ error: `Falha ao vincular: ${insErr.message}` }, 500);

    return jsonResponse({ nfe: inserida }, 200);
  }

  // =====================================================================
  // acao: consultar
  // =====================================================================
  if (acao === 'consultar') {
    const { data: nfeRow } = await buscarNfe();
    if (!nfeRow) return jsonResponse({ nfe: null }, 200);
    // Usa o ambiente gravado na própria linha, não o "ambiente" da emissão que
    // acabou de chegar na request — a entidade pode ter linhas de homologação
    // e de produção, e cada uma só existe no Focus do ambiente em que foi emitida.
    const rowAmbiente = ((nfeRow.ambiente as FocusAmbiente) || ambienteDefault);
    const rowBase = focusBaseUrl(rowAmbiente);
    const rowToken = rowAmbiente === 'producao' ? focusCfg?.token_producao : focusCfg?.token_homologacao;
    if (!rowToken) return jsonResponse({ nfe: nfeRow }, 200);

    const r = await consultarNfe(rowBase, rowToken, (nfeRow.ref_externa as string) || ref);
    const fStatus = r.body.status as string | undefined;

    // NF-e cancelada (pelo nosso botão OU direto na SEFAZ/Focus) — sincroniza a
    // linha e reabre a etapa, mesmo que a linha estivesse 'processada'.
    if (fStatus === 'cancelado' && nfeRow.status !== 'cancelada') {
      const xmlCanc = r.body.caminho_xml_cancelamento
        ? `${rowBase}${r.body.caminho_xml_cancelamento}`
        : (r.body.caminho_xml_nota_fiscal ? `${rowBase}${r.body.caminho_xml_nota_fiscal}` : null);
      const { updated, error, parcelasPagas } = await aplicarCancelamento(admin, cfg, entityId, nfeRow, {
        justificativa: (r.body.justificativa as string) || null,
        xmlCancelamento: xmlCanc,
        callerId: caller.id,
        callerName,
      });
      if (error) return jsonResponse({ error: `Falha ao sincronizar o cancelamento: ${error.message}` }, 500);
      return jsonResponse({
        nfe: updated ?? nfeRow,
        ...(parcelasPagas ? { aviso: `${parcelasPagas} parcela(s) já paga(s) do compromisso não foram estornadas — acerto manual.` } : {}),
      }, 200);
    }

    const novoStatus = mapStatus(fStatus);
    const patch: Record<string, unknown> = { focus_status: fStatus ?? null, status: novoStatus };

    if (fStatus === 'autorizado') {
      patch.numero = (r.body.numero as string) ?? nfeRow.numero;
      patch.serie = (r.body.serie as string) ?? nfeRow.serie;
      patch.chave_nfe = (r.body.chave_nfe as string) ?? nfeRow.chave_nfe;
      patch.caminho_danfe = r.body.caminho_danfe ? `${rowBase}${r.body.caminho_danfe}` : nfeRow.caminho_danfe;
      patch.xml_raw = r.body.caminho_xml_nota_fiscal ? `${rowBase}${r.body.caminho_xml_nota_fiscal}` : nfeRow.xml_raw;
      if (!nfeRow.data_emissao) patch.data_emissao = new Date().toISOString();
    } else if (novoStatus === 'erro') {
      patch.erro_mensagem = mensagemErroFocus(r.body);
    }

    const { data: updated } = await admin
      .from('nfe_entradas')
      .update(patch)
      .eq('id', nfeRow.id)
      .select('*')
      .maybeSingle();

    // Só a NF-e de PRODUÇÃO autorizada gera efeito no sistema (compromissos,
    // avanço de status/etapa, histórico, NPS). Homologação é só teste: persiste
    // a linha (pra baixar a DANFE e liberar o botão de produção) e para por aí.
    if (fStatus === 'autorizado' && rowAmbiente === 'producao') {
      await limparNfeHomologacao(admin, cfg, entityId, (updated?.id as string) || nfeRow.id, tipo);
      await registrarPosAutorizacao(admin, cfg, {
        entityId,
        operacao: tipo,
        dataEmissao: (updated?.data_emissao as string) || nfeRow.data_emissao || new Date().toISOString(),
        numero: (updated?.numero as string) ?? null,
        serie: (updated?.serie as string) ?? null,
        callerId: caller.id,
        callerName,
      });
      if (OPERACOES_SAIDA_TRANSFERENCIA.has(tipo)) {
        await gerarCompromissosTransferenciaEntreEmpresas(admin, (updated?.id as string) || nfeRow.id, caller.id);
      }
      if (OPERACOES_ENTRADA_TRANSFERENCIA.has(tipo)) {
        await quitarCompromissosTransferenciaNaEntrada(admin, (updated?.id as string) || nfeRow.id);
      }
      if (tipo === 'venda_seminova' || tipo === 'venda_0km') {
        await reconciliarTrocaAposNfVenda(
          admin,
          entityId,
          Number((updated as any)?.valor_total ?? nfeRow.valor_total ?? 0),
          String((updated?.data_emissao as string) || nfeRow.data_emissao || new Date().toISOString()).slice(0, 10),
        );
      }
      // Mesmo efeito do caminho "emitir" (linha ~2059) — a autorização em
      // produção de uma transferência pode chegar por aqui (polling), não só
      // na resposta síncrona do emitir. Usa a loja gravada na própria linha
      // (transferencia_destino_loja_id), não um body que o polling não manda.
      if (tipo === 'transferencia_entrada' || (tipo === 'compra' && compraDestinoLojaId) || (tipo === 'consignacao' && consigDestinoLojaId)) {
        const destinoLoja = (updated?.transferencia_destino_loja_id as string) || (nfeRow.transferencia_destino_loja_id as string);
        if (destinoLoja) await admin.from('estoque_motos').update({ loja_id: destinoLoja }).eq('avaliacao_id', avaliacaoId);
        if (tipo === 'compra') await admin.from('avaliacoes').update({ tipo_aquisicao: 'convertida' }).eq('id', avaliacaoId);
      }
      if (tipo === 'transferencia_entrada_0km') {
        const destinoLoja = (updated?.transferencia_destino_loja_id as string) || (nfeRow.transferencia_destino_loja_id as string);
        const destinoEmpresa = destinoLoja ? (await admin.from('loja_empresas').select('empresa_id').eq('id', destinoLoja).maybeSingle()).data?.empresa_id : null;
        if (destinoLoja && destinoEmpresa) {
          await admin.from('estoque_motos_novas').update({ loja_id: destinoLoja, empresa_id: destinoEmpresa }).eq('id', entityId);
        }
      }
      if (tipo === 'transferencia_entrada') await recalcularDemonstracao(admin, false, avaliacaoId);
      if (tipo === 'transferencia_entrada_0km') await recalcularDemonstracao(admin, true, entityId);
      // Devolução autorizada via polling: mesmos efeitos do caminho "emitir"
      // (ver aplicarEfeitosDevolucao). Só na TRANSIÇÃO pra autorizada — o
      // consultar pode rodar de novo sobre uma linha já processada, e os
      // efeitos (histórico, estoque) não são idempotentes.
      if (TIPOS_DEVOLUCAO_COM_EFEITO.has(tipo) && nfeRow.status !== 'processada') {
        const origemNf = await buscarNfOriginalDaDevolucao(admin, tipo, {
          avaliacaoId, atendimentoId, entityId, antesDe: nfeRow.created_at as string,
        });
        const parcelasPagas = await aplicarEfeitosDevolucao(admin, {
          tipo, entityId, avaliacaoId, atendimentoId, estoqueMoto,
          origemNf, callerId: caller.id, callerName,
        });
        return jsonResponse({
          nfe: updated ?? nfeRow,
          ...(parcelasPagas
            ? { aviso: `Compromisso cancelado. ${parcelasPagas} parcela(s) já paga(s) não foram estornadas — acerto manual.` }
            : {}),
        }, 200);
      }
    }
    return jsonResponse({ nfe: updated ?? nfeRow }, 200);
  }

  // =====================================================================
  // acao: cancelar
  // =====================================================================
  if (acao === 'cancelar') {
    const justificativa = String(body.justificativa ?? '').trim();
    // Regra da SEFAZ: 15 a 255 caracteres.
    if (justificativa.length < 15 || justificativa.length > 255) {
      return jsonResponse({ error: 'A justificativa do cancelamento deve ter de 15 a 255 caracteres.' }, 400);
    }

    const { data: nfeRow } = await buscarNfe();
    if (!nfeRow) return jsonResponse({ error: 'Nenhuma NF-e encontrada para esta operação.' }, 404);
    if (nfeRow.status === 'cancelada') return jsonResponse({ nfe: nfeRow }, 200);
    if (nfeRow.status !== 'processada') {
      return jsonResponse({ error: 'Só é possível cancelar uma NF-e autorizada.' }, 409);
    }
    // Pedido do usuário, 2026-09-29: mesma trava da devolução — cancelar a
    // venda de uma moto seminova só é permitido com NF-e de entrada (compra)
    // vinculada no sistema.
    if (tipo === 'venda_seminova' && !(await temNfCompraVinculada(admin, estoqueMoto?.avaliacao_id ?? null))) {
      return jsonResponse({ error: 'Esta moto não tem NF-e de entrada (compra) vinculada no sistema — não é possível cancelar a venda.' }, 409);
    }
    // Pedido do usuário, 2026-09-30 (cobre tanto transferência de verdade
    // quanto moto enviada "como demonstração" pra outra empresa/UF — mesmo
    // fluxo de saída, sem operação nova): cancelar a SAÍDA fica sempre
    // liberado enquanto a ENTRADA correspondente ainda não tiver sido
    // autorizada em produção (é a entrada que de fato reatribui loja/
    // empresa — sem ela, nada na venda dessa moto depende da saída
    // continuar existindo). Uma vez a entrada em produção, a transferência
    // já se efetivou e a saída não pode mais ser cancelada isoladamente.
    if (tipo === 'transferencia_saida' || tipo === 'transferencia_saida_0km') {
      const operacaoEntrada = tipo === 'transferencia_saida_0km' ? 'transferencia_entrada_0km' : 'transferencia_entrada';
      const fkColEntrada = tipo === 'transferencia_saida_0km' ? 'estoque_moto_nova_id' : 'avaliacao_id';
      const fkValEntrada = tipo === 'transferencia_saida_0km' ? nfeRow.estoque_moto_nova_id : nfeRow.avaliacao_id;
      const { data: entradaProducao } = await admin.from('nfe_entradas').select('id')
        .eq(fkColEntrada, fkValEntrada).eq('operacao', operacaoEntrada)
        .eq('status', 'processada').eq('ambiente', 'producao').limit(1).maybeSingle();
      if (entradaProducao) {
        return jsonResponse({ error: 'A entrada desta transferência já foi autorizada em produção — não é possível cancelar a saída isoladamente.' }, 409);
      }
    }

    const rowAmbiente = ((nfeRow.ambiente as FocusAmbiente) || ambienteDefault);
    const rowBase = focusBaseUrl(rowAmbiente);
    const rowToken = rowAmbiente === 'producao' ? focusCfg?.token_producao : focusCfg?.token_homologacao;
    if (!rowToken) return jsonResponse({ error: 'Empresa sem token da Focus para este ambiente.' }, 409);

    const refCancel = (nfeRow.ref_externa as string) || ref;
    let c = await cancelarNfe(rowBase, rowToken, refCancel, justificativa);
    console.log('cancelar: DELETE', rowAmbiente, refCancel, '->', c.httpStatus, JSON.stringify(c.body).slice(0, 800));
    let cStatus = c.body.status as string | undefined;

    // Cancelamento pode ser assíncrono na Focus ('processando_cancelamento') —
    // consulta até virar 'cancelado' (ou dar erro).
    for (let i = 0; i < 6 && cStatus === 'processando_cancelamento'; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      c = await consultarNfe(rowBase, rowToken, refCancel);
      cStatus = c.body.status as string | undefined;
      console.log('cancelar: consulta', i, '->', cStatus);
    }

    // Já cancelada na SEFAZ antes (pelo painel da Focus, por outra tentativa, etc.)
    // — a Focus recusa o 2º DELETE, mas a consulta mostra 'cancelado'. Trata como ok.
    if (!['cancelado'].includes(cStatus ?? '') && /cancelad/i.test(mensagemErroFocus(c.body))) {
      const q = await consultarNfe(rowBase, rowToken, refCancel);
      if (q.body.status === 'cancelado') { c = q; cStatus = 'cancelado'; }
    }

    const okHttp = c.httpStatus === 200 || c.httpStatus === 201 || c.httpStatus === 204;
    const cancelado = cStatus === 'cancelado' || (okHttp && !cStatus && !c.body.erros && !c.body.mensagem && !c.body.mensagem_sefaz);
    if (!cancelado) {
      const msg = mensagemErroFocus(c.body) || `A Focus respondeu status "${cStatus ?? '(vazio)'}" (HTTP ${c.httpStatus}).`;
      console.error('cancelar: falhou —', msg);
      return jsonResponse({ error: msg }, 422);
    }

    const xmlCanc = c.body.caminho_xml_cancelamento
      ? `${rowBase}${c.body.caminho_xml_cancelamento}`
      : nfeRow.xml_raw;
    const { updated, error: updErr, parcelasPagas } = await aplicarCancelamento(admin, cfg, entityId, nfeRow, {
      justificativa,
      xmlCancelamento: xmlCanc,
      callerId: caller.id,
      callerName,
    });
    if (updErr) return jsonResponse({ error: `NF-e cancelada na SEFAZ, mas falhou ao gravar: ${updErr.message}` }, 500);
    console.log('cancelar: gravado', nfeRow.id, '->', updated?.status, 'parcelasPagas:', parcelasPagas);

    // Cancelar a venda de uma moto seminova tem o mesmo efeito de negócio da
    // devolução (devolucao_venda_seminova): venda desfeita, moto de volta ao
    // estoque — ver desfazerVendaSeminova.
    if (tipo === 'venda_seminova' && estoqueMoto?.id) {
      await desfazerVendaSeminova(admin, {
        estoqueMotoId: estoqueMoto.id,
        atendimentoId,
        motivo: `Venda cancelada — ${justificativa}`,
        callerId: caller.id,
        callerName,
      });
    }

    return jsonResponse({
      nfe: updated ?? nfeRow,
      ...(parcelasPagas
        ? { aviso: `Compromisso cancelado. ${parcelasPagas} parcela(s) já paga(s) não foram estornadas — acerto manual.` }
        : {}),
    }, 200);
  }

  // =====================================================================
  // acao: emitir
  // =====================================================================

  // Guards

  // Moto de outra empresa (CNPJ): a moto vendida precisa pertencer à MESMA
  // empresa do atendimento que está emitindo a NF-e de venda. Reservar/vender
  // (sinal) uma moto de outra loja/CNPJ é permitido — só a NF-e de venda é
  // bloqueada, porque fiscalmente a moto está no estoque do CNPJ dela, não no
  // do CNPJ que está tentando emitir. Corrigir exige transferir a moto pra
  // empresa do atendimento via NF-e de transferência antes (fluxo hoje só
  // existe hardcoded pra FAG->MMATOS, tipo 'transferencia' — ainda não
  // parametrizado de forma genérica).
  if (ehVenda) {
    // Moto em demonstração (2026-12-09): é vendida pela empresa que enviou, depois do
    // retorno da demonstração (empresaId já trocado para a dona, ver resolução da empresa).
    const donaDemo = (estoqueMoto as any)?.demonstracao_empresa_id ?? null;
    if (donaDemo && !(estoqueMoto as any)?.demonstracao_retorno_nfe_id) {
      const { data: empDemo } = await admin.from('empresas').select('nome').eq('id', donaDemo).maybeSingle();
      return jsonResponse({
        error: `Moto em demonstração da empresa ${empDemo?.nome || 'de origem'}. Emita antes o retorno da demonstração (Estoque > Transferir); depois a NF-e de venda sai pela ${empDemo?.nome || 'empresa de origem'}.`,
      }, 409);
    }
    let empresaMoto: string | null = donaDemo;
    if (donaDemo) {
      // já resolvida: a dona
    } else if (ehVenda0km) {
      empresaMoto = (estoqueMoto as any)?.empresa_id ?? null;
    } else {
      const motoLojaId = (estoqueMoto as any)?.loja_id as string | null;
      if (motoLojaId) {
        const { data: lojaMoto } = await admin
          .from('loja_empresas')
          .select('empresa_id')
          .eq('id', motoLojaId)
          .maybeSingle();
        empresaMoto = lojaMoto?.empresa_id ?? null;
      }
    }
    if (empresaMoto && empresaMoto !== empresaId) {
      return jsonResponse({
        error: 'Esta moto pertence a outra empresa (CNPJ diferente do atendimento). É necessário transferir a moto para a empresa do atendimento antes de emitir a NF-e de venda.',
      }, 409);
    }
  }

  let contratoVendaId: string | null = null;
  // Ambiente da NF de consignação referenciada (só setado quando tipo ===
  // 'devolucao_consignacao', abaixo) — usado no guard de produção mais
  // adiante pra dispensar a exigência de homologação prévia quando a
  // consignação já é produção (nesse caso a devolução NUNCA passa em
  // homologação — Rejeição 321, ver docs-fiscal-299 §2.26).
  let consignacaoRefAmbiente: string | null = null;
  // Devolução pós-24h: NF-e original que está sendo devolvida (a que a SEFAZ
  // não deixa mais cancelar) — guardada aqui pra reaproveitar chave/valor mais
  // adiante (NFref, valor da devolução).
  let devolucaoOrigemNf: any = null;
  // Parcelas já pagas do compromisso da NF original, canceladas pela devolução
  // (ver cancelarCompromissosDaNf) — avisa o usuário na resposta, igual ao
  // fluxo de Cancelar.
  let parcelasPagasDevolucao = 0;
  // Moto com venda ainda de pé em produção: NF de venda autorizada que não foi
  // desfeita por NF de devolução de venda. Achado real 2026-10-27 (chassi
  // 95V3G00AATM000343): venda 68 devolvida pela 84 seguia travando a entrada
  // da transferência pra POA. Mesma regra da tela (TransferenciaEstoqueDialog).
  const vendaVigenteEmProducao = async (
    fkCol: string, fkVal: string, operacaoVenda: string, operacaoDevolucao: string,
  ): Promise<boolean> => {
    const contar = async (operacao: string) => {
      const { count } = await admin.from('nfe_entradas').select('id', { count: 'exact', head: true })
        .eq(fkCol, fkVal).eq('operacao', operacao).eq('status', 'processada').eq('ambiente', 'producao');
      return count ?? 0;
    };
    const [vendas, devolucoes] = await Promise.all([contar(operacaoVenda), contar(operacaoDevolucao)]);
    return vendas > devolucoes;
  };
  // Resolve e valida a NF original de uma devolução: precisa existir, estar
  // autorizada em PRODUÇÃO, e já ter passado da janela de 24h que a SEFAZ dá
  // pra cancelamento (Ajuste SINIEF) — antes disso o caminho certo é
  // Cancelar, não Devolver. Também barra devolução duplicada da mesma NF.
  const validarOrigemDevolucao = async (
    fkCol: string, fkVal: string, operacaoOriginal: string, operacaoDevolucao: string, rotuloOriginal: string,
  ): Promise<{ error: string } | null> => {
    const { data: origem } = await admin
      .from('nfe_entradas').select('id, chave_nfe, valor_total, data_emissao, ambiente, status, fornecedor_id, transferencia_par_id')
      .eq(fkCol, fkVal).eq('operacao', operacaoOriginal).eq('status', 'processada').eq('ambiente', 'producao')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (!origem) return { error: `${rotuloOriginal} em produção não encontrada — só é possível devolver uma NF-e já autorizada em produção.` };
    const emitidaEm = new Date((origem as any).data_emissao).getTime();
    const HORAS_24 = 24 * 60 * 60 * 1000;
    if (Number.isFinite(emitidaEm) && Date.now() - emitidaEm < HORAS_24) {
      return { error: `Ainda dentro da janela de 24h da SEFAZ para cancelamento — use Cancelar em vez de Devolver (${rotuloOriginal.toLowerCase()} emitida há menos de 24h).` };
    }
    const { data: jaDevolvida } = await admin
      .from('nfe_entradas').select('id').eq(fkCol, fkVal).eq('operacao', operacaoDevolucao).eq('status', 'processada')
      .limit(1).maybeSingle();
    if (jaDevolvida) return { error: `${rotuloOriginal} já foi devolvida.` };
    devolucaoOrigemNf = {
      id: (origem as any).id,
      chave_nfe: (origem as any).chave_nfe ?? null,
      valor_total: (origem as any).valor_total ?? null,
      fornecedor_id: (origem as any).fornecedor_id ?? null,
      transferencia_par_id: (origem as any).transferencia_par_id ?? null,
    };
    return null;
  };
  // Compra que sucede uma devolução simbólica (transformação de consignação em
  // compra): dispensa a aprovação de aquisição e o contrato de compra separados
  // — a moto já tem contrato de consignação + NF de consignação + NF de
  // devolução simbólica autorizadas, prova documental suficiente da conversão.
  const { data: devolucaoAutorizada } = tipo === 'compra'
    ? await admin.from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
        .eq('operacao', 'devolucao_consignacao').eq('status', 'processada').limit(1).maybeSingle()
    : { data: null };
  const viaConversaoConsignacao = !!devolucaoAutorizada;
  // Compra da transferência de moto consignada (ver compraDestinoLojaId): só
  // depois da devolução simbólica, e SEMPRE como compra direta (CFOP
  // 1102/2102), mesmo dentro da mesma empresa — pedido do usuário,
  // 2026-10-08. A natureza de compra de mercadoria recebida em consignação
  // (1113/2113) fica só pra conversão pela Intermediação.
  if (tipo === 'compra' && compraDestinoLojaId && !viaConversaoConsignacao) {
    return jsonResponse({ error: 'Emita a devolução da consignação antes da compra pela empresa de destino.' }, 409);
  }
  const compraDeConsignada = tipo === 'compra' && viaConversaoConsignacao && !compraDestinoLojaId;
  // Venda de moto que veio de consignação: tipo_aquisicao continua 'consignada'
  // pra sempre (decisão de negócio, ver comentário em registrarPosAutorizacao
  // acima) — "já passou pela devolução + compra, pode vender" é verificado
  // direto pelo histórico de NF-e, não pelo campo.
  const { data: compraPosConsignacaoAutorizada } = (ehVenda && !ehVenda0km && estoqueMoto?.avaliacao_id)
    ? await admin.from('nfe_entradas').select('id, transferencia_destino_loja_id').eq('avaliacao_id', estoqueMoto.avaliacao_id)
        .eq('operacao', 'compra').eq('status', 'processada')
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const viaVendaPosConsignacao = ehVenda && !ehVenda0km
    && (estoqueMoto?.avaliacao as any)?.tipo_aquisicao === 'consignada' && !!compraPosConsignacaoAutorizada;
  // Natureza de "venda de mercadoria recebida em consignação" (5115/6115) só
  // quando a compra foi a conversão na própria empresa que tinha a moto
  // consignada. Compra feita pela transferência de moto consignada
  // (transferencia_destino_loja_id) é compra comum de outra empresa — a venda
  // dela é venda comum (5102/6102).
  const vendaNaturezaConsignada = viaVendaPosConsignacao
    && !(compraPosConsignacaoAutorizada as any)?.transferencia_destino_loja_id;
  // Moto de REPASSE: NF-e de compra e de venda são OPCIONAIS (pedido do usuário, 2026-11-30 e
  // 2026-12-03) — quando emitidas, seguem exatamente a mesma operação da moto própria. O processo
  // não exige a nota (ver isRepasse no front), mas a emissão não é bloqueada.
  if (tipo === 'compra') {
    if (av.consulta_realizada !== true) return jsonResponse({ error: 'A consulta veicular ainda não foi realizada.' }, 409);
    // Troca (moto entrando como parte de pagamento): não exige aprovação da
    // aquisição, e o contrato de VENDA já engloba a compra da moto que entra —
    // não é preciso um contrato de compra separado. Compra pura exige os dois.
    const ehTroca = atendimento.interesse === 'trocar';
    if (!ehTroca && !viaConversaoConsignacao && av.aprovacao_status !== 'aprovada') {
      return jsonResponse({ error: 'A compra ainda não foi aprovada.' }, 409);
    }
    if (!viaConversaoConsignacao) {
      const { data: contratoHist } = await admin
        .from('status_history').select('id')
        .eq('entity_type', 'pos_compra').eq('entity_id', avaliacaoId).eq('status', 'contrato_compra_gerado').limit(1);
      let contratoOk = !!contratoHist && contratoHist.length > 0;
      if (!contratoOk && ehTroca) {
        const { data: vendaHist } = await admin
          .from('status_history').select('id')
          .eq('entity_type', 'showroom').eq('entity_id', atendimentoId)
          .in('status', ['contrato_de_venda', 'contrato_de_sinal']).limit(1);
        contratoOk = !!vendaHist && vendaHist.length > 0;
      }
      if (!contratoOk) {
        return jsonResponse({ error: ehTroca ? 'O contrato de venda ainda não foi gerado.' : 'O contrato de compra ainda não foi gerado.' }, 409);
      }
    }
  } else if (tipo === 'consignacao') {
    if (av.consulta_realizada !== true) return jsonResponse({ error: 'A consulta veicular ainda não foi realizada.' }, 409);
    const { data: contratoConsig } = await admin
      .from('contratos_consignacao').select('id').eq('avaliacao_id', avaliacaoId).limit(1);
    if (!contratoConsig || contratoConsig.length === 0) {
      return jsonResponse({ error: 'O contrato do consignante ainda não foi gerado.' }, 409);
    }
    // Nova consignação da transferência: só depois que a empresa atual devolveu a moto
    // ao cliente (5918/6918 em produção, posterior à consignação vigente).
    if (consigDestinoLojaId) {
      const { data: devTransf } = await admin.from('nfe_entradas').select('created_at')
        .eq('avaliacao_id', avaliacaoId).eq('operacao', 'devolucao_consignacao_transf')
        .eq('status', 'processada').eq('ambiente', 'producao')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      const devolvida = !!devTransf && (!consigAtual || new Date((devTransf as any).created_at).getTime() > new Date(consigAtual.created_at).getTime());
      if (!devolvida) {
        return jsonResponse({ error: 'Emita a devolução da consignação pela loja atual antes da nova consignação no destino.' }, 409);
      }
    }
  } else if (tipo === 'devolucao_consignacao_transf') {
    if (!consigAtual) {
      return jsonResponse({ error: 'A NF-e de entrada em consignação ainda não foi emitida.' }, 409);
    }
    if (!destinoLojaIdBody) return jsonResponse({ error: 'destino_loja_id é obrigatório.' }, 400);
    const { data: lojaDestinoDev } = await admin.from('loja_empresas').select('empresa_id').eq('id', destinoLojaIdBody).maybeSingle();
    if (!lojaDestinoDev?.empresa_id) return jsonResponse({ error: 'Loja de destino sem empresa vinculada.' }, 400);
    if (lojaDestinoDev.empresa_id === consigAtual.empresa_id) {
      return jsonResponse({ error: 'A loja de destino é da mesma empresa que já está com a consignação.' }, 400);
    }
    // A consignação vigente não pode já ter sido devolvida (simbólica = vendida/convertida,
    // ou outra transferência em andamento).
    const { data: jaDevolvida } = await admin.from('nfe_entradas').select('id')
      .eq('avaliacao_id', avaliacaoId).in('operacao', ['devolucao_consignacao', 'devolucao_consignacao_transf'])
      .eq('status', 'processada').gt('created_at', consigAtual.created_at).limit(1).maybeSingle();
    if (jaDevolvida) {
      return jsonResponse({ error: 'A consignação atual desta moto já foi devolvida.' }, 409);
    }
  } else if (tipo === 'devolucao_consignacao') {
    // Devolvida ao cliente por uma transferência ainda sem a nova consignação: não há
    // consignação vigente para devolver simbolicamente.
    if (consigAtual) {
      const { data: transfPendente } = await admin.from('nfe_entradas').select('id')
        .eq('avaliacao_id', avaliacaoId).eq('operacao', 'devolucao_consignacao_transf')
        .eq('status', 'processada').gt('created_at', consigAtual.created_at).limit(1).maybeSingle();
      if (transfPendente) {
        return jsonResponse({ error: 'Esta moto está em transferência: emita a nova consignação no destino antes.' }, 409);
      }
    }
    const { data: consignacaoOk } = await admin
      .from('nfe_entradas').select('id, ambiente').eq('avaliacao_id', avaliacaoId)
      .eq('operacao', 'consignacao').eq('status', 'processada').limit(1).maybeSingle();
    if (!consignacaoOk) {
      return jsonResponse({ error: 'A NF-e de entrada em consignação ainda não foi emitida.' }, 409);
    }
    consignacaoRefAmbiente = (consignacaoOk as any).ambiente ?? null;
    const { data: devolucaoJaOk } = await admin
      .from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
      .eq('operacao', 'devolucao_consignacao').eq('status', 'processada').limit(1).maybeSingle();
    if (devolucaoJaOk) {
      return jsonResponse({ error: 'A devolução simbólica desta consignação já foi emitida.' }, 409);
    }
  } else if (tipo === 'devolucao_compra') {
    const erroDevolucao = await validarOrigemDevolucao('avaliacao_id', avaliacaoId, 'compra', 'devolucao_compra', 'A NF-e de compra');
    if (erroDevolucao) return jsonResponse(erroDevolucao, 409);
  } else if (tipo === 'devolucao_venda_seminova') {
    const erroDevolucao = await validarOrigemDevolucao('atendimento_id', atendimentoId, 'venda_seminova', 'devolucao_venda_seminova', 'A NF-e de venda');
    if (erroDevolucao) return jsonResponse(erroDevolucao, 409);
    // Pedido do usuário, 2026-09-29: devolver/cancelar a venda de uma moto
    // seminova só é permitido se ela tiver NF-e de entrada (compra) vinculada
    // no sistema — sem isso não temos como registrar direito a moto voltando
    // pro estoque (ver desfazerVendaSeminova).
    if (!(await temNfCompraVinculada(admin, estoqueMoto?.avaliacao_id ?? null))) {
      return jsonResponse({ error: 'Esta moto não tem NF-e de entrada (compra) vinculada no sistema — não é possível devolver a venda.' }, 409);
    }
  } else if (tipo === 'devolucao_venda_0km') {
    const erroDevolucao = await validarOrigemDevolucao('atendimento_id', atendimentoId, 'venda_0km', 'devolucao_venda_0km', 'A NF-e de venda');
    if (erroDevolucao) return jsonResponse(erroDevolucao, 409);
  } else if (tipo === 'devolucao_transferencia') {
    const erroDevolucao = await validarOrigemDevolucao('avaliacao_id', avaliacaoId, 'transferencia_entrada', 'devolucao_transferencia', 'A NF-e de entrada da transferência');
    if (erroDevolucao) return jsonResponse(erroDevolucao, 409);
  } else if (tipo === 'devolucao_transferencia_0km') {
    const erroDevolucao = await validarOrigemDevolucao('estoque_moto_nova_id', estoqueMotoNovaIdBody, 'transferencia_entrada_0km', 'devolucao_transferencia_0km', 'A NF-e de entrada da transferência');
    if (erroDevolucao) return jsonResponse(erroDevolucao, 409);
  } else if (tipo === 'transferencia') {
    // Pré-requisito geral (vale pra homologação e produção): só existe algo
    // pra transferir depois da compra dessa moto estar autorizada — o gate
    // mais adiante (bloco ambiente === 'producao') cobre especificamente a
    // exigência de a compra estar em PRODUÇÃO antes da transferência ir pra
    // produção; aqui só garante que a compra já foi emitida (em qualquer
    // ambiente), senão nem faz sentido tentar homologação.
    const { data: compraOkTransf } = await admin
      .from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
      .eq('operacao', 'compra').eq('status', 'processada').limit(1).maybeSingle();
    if (!compraOkTransf) {
      return jsonResponse({ error: 'A NF-e de compra desta moto ainda não foi emitida.' }, 409);
    }
  } else if (tipo === 'transferencia_saida') {
    // Mesmo pré-requisito da transferência FAG->MMATOS: só existe algo pra
    // transferir depois da compra dessa moto estar autorizada.
    const { data: compraOkTransf } = await admin
      .from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
      .eq('operacao', 'compra').eq('status', 'processada').limit(1).maybeSingle();
    if (!compraOkTransf) {
      return jsonResponse({ error: 'A NF-e de compra desta moto ainda não foi emitida.' }, 409);
    }
  } else if (tipo === 'transferencia_entrada') {
    // A entrada só existe depois da saída (empresa de origem) já ter sido
    // emitida — nem que seja em homologação, pra poder testar os dois lados
    // antes de ir pra produção.
    const { data: saidaOk } = await admin
      .from('nfe_entradas').select('id').eq('avaliacao_id', avaliacaoId)
      .eq('operacao', 'transferencia_saida').eq('status', 'processada').limit(1).maybeSingle();
    if (!saidaOk) {
      return jsonResponse({ error: 'A NF-e de saída da transferência ainda não foi emitida.' }, 409);
    }
    // Pedido do usuário, 2026-09-30: se a moto já tem NF de venda autorizada
    // em produção (vendida na empresa de origem — o "estoque negativo" da
    // demonstração), não deixa gerar a entrada — a transferência de
    // propriedade contradiz a venda já fechada. Cancele a saída em vez de
    // completar a entrada.
    const { data: estSeminovaVenda } = await admin.from('estoque_motos').select('id').eq('avaliacao_id', avaliacaoId).maybeSingle();
    if (estSeminovaVenda?.id) {
      if (await vendaVigenteEmProducao('estoque_moto_id', estSeminovaVenda.id, 'venda_seminova', 'devolucao_venda_seminova')) {
        return jsonResponse({ error: 'Esta moto já tem NF-e de venda autorizada em produção — não é possível gerar a entrada da transferência. Cancele a saída em vez disso.' }, 409);
      }
    }
  } else if (tipo === 'transferencia_saida_0km') {
    // Mesmo pré-requisito — a moto 0km já entrou no estoque via NF-e de
    // compra da fábrica antes de poder ser transferida entre empresas. Mas,
    // diferente da compra seminova (emitida por este mesmo arquivo, com
    // status final 'processada'), a "compra" 0km é importada pelo SisFin
    // (confirmar-motos-novas) a partir da XML real da fábrica — nunca passa
    // por esse ciclo, fica sempre com status 'recebida' (confirmado: as 25
    // linhas hoje no banco são todas assim). O sinal real de "moto já
    // confirmada no estoque" pra 0km é o próprio numero_nf_entrada gravado
    // direto em estoque_motos_novas por aquele fluxo.
    if (!emn0km?.numero_nf_entrada) {
      return jsonResponse({ error: 'A NF-e de compra desta moto ainda não foi emitida.' }, 409);
    }
  } else if (tipo === 'transferencia_entrada_0km') {
    const { data: saidaOk } = await admin
      .from('nfe_entradas').select('id').eq('estoque_moto_nova_id', estoqueMotoNovaIdBody)
      .eq('operacao', 'transferencia_saida_0km').eq('status', 'processada').limit(1).maybeSingle();
    if (!saidaOk) {
      return jsonResponse({ error: 'A NF-e de saída da transferência ainda não foi emitida.' }, 409);
    }
    // Pedido do usuário, 2026-09-30: mesma trava da seminova — moto já
    // vendida (NF de venda_0km autorizada em produção) não pode receber a
    // entrada da transferência.
    if (await vendaVigenteEmProducao('estoque_moto_nova_id', estoqueMotoNovaIdBody, 'venda_0km', 'devolucao_venda_0km')) {
      return jsonResponse({ error: 'Esta moto já tem NF-e de venda autorizada em produção — não é possível gerar a entrada da transferência. Cancele a saída em vez disso.' }, 409);
    }
  } else {
    // venda
    // Moto ainda "em consignação" (tipo_aquisicao='consignada' pra sempre — não
    // vira mais 'convertida'): a venda como estoque próprio só é permitida
    // depois da devolução simbólica + compra, verificado pelo histórico de NF-e
    // (viaVendaPosConsignacao), não pelo valor do campo em si.
    if (!ehVenda0km && (estoqueMoto?.avaliacao as any)?.tipo_aquisicao === 'consignada' && !viaVendaPosConsignacao) {
      return jsonResponse({ error: 'Moto ainda em consignação — emita a devolução simbólica e a compra antes de vender.' }, 409);
    }
    if (!['vendido', 'sinal'].includes(estoqueMoto?.status)) {
      return jsonResponse({ error: 'A moto ainda não foi marcada como vendida.' }, 409);
    }
    // ipva_tipo != 'COMPRA' tem que incluir NULL (lojas Ducati não usam IPVA) —
    // .neq() do PostgREST exclui NULL silenciosamente, por isso filtra em JS
    // (mesmo padrão já usado pra achar o contrato de venda em registrarPosAutorizacao acima).
    const { data: contratosVenda } = await admin
      .from('contratos').select('id, ipva_tipo')
      .eq('atendimento_id', atendimentoId);
    const contratoVenda = ((contratosVenda || []) as any[]).find((c) => c.ipva_tipo !== 'COMPRA') ?? null;
    if (!contratoVenda) {
      return jsonResponse({ error: 'O contrato de venda ainda não foi gerado.' }, 409);
    }
    contratoVendaId = contratoVenda.id;
  }
  if (!empresa?.cnpj) {
    return jsonResponse({ error: 'A empresa da loja está sem CNPJ cadastrado.' }, 409);
  }
  if (!focusCfg?.habilitado || !token) {
    return jsonResponse({ error: 'Emissão de NF-e não habilitada para esta empresa.' }, 409);
  }

  const { data: nfeExistente } = await buscarNfe();
  if (nfeExistente && PENDENTES.has(nfeExistente.status)) {
    return jsonResponse({ error: 'Já existe uma NF-e em processamento para esta moto.' }, 409);
  }

  if (ambiente === 'producao') {
    // Produção nunca reemite (é definitiva; corrigir exige carta de correção ou
    // cancelamento) e só libera depois de pelo menos uma homologação autorizada
    // pra essa mesma operação — nunca emite direto em produção sem testar antes.
    const { data: producaoAutorizada } = await admin
      .from('nfe_entradas').select('id, created_at').eq(nfeKey, entityId).eq('operacao', tipo)
      .eq('ambiente', 'producao').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    // NF original devolvida: o negócio foi desfeito, libera uma nova emissão.
    if (producaoAutorizada && !(await foiDevolvida(producaoAutorizada.created_at))) {
      return jsonResponse({ error: 'Já existe uma NF-e emitida em produção para esta moto.' }, 409);
    }
    const { data: homologAutorizada } = await admin
      .from('nfe_entradas').select('id').eq(nfeKey, entityId).eq('operacao', tipo)
      .eq('ambiente', 'homologacao').eq('status', 'processada').limit(1).maybeSingle();
    // Devolução simbólica referenciando uma NF de consignação em PRODUÇÃO:
    // testar em homologação é impossível por definição (a chave de produção
    // não existe na base da SEFAZ homologação — Rejeição 321, ver
    // docs-fiscal-299 §2.26/§2.27). Dispensa a exigência de homolog prévia
    // nesse caso. Mesma coisa pras devoluções pós-24h — por definição, elas
    // SEMPRE referenciam uma NF original já em produção (validarOrigemDevolucao
    // exige isso), então testar em homologação é sempre impossível, não só
    // condicionalmente.
    // Entrada da transferência referencia a chave da saída (NFref) — se a
    // saída já foi autorizada em PRODUÇÃO, testar a entrada em homologação é
    // impossível por definição (mesmo motivo da devolução simbólica acima):
    // a SEFAZ de homologação não enxerga chave de produção. Achado real
    // 2026-09-30/10-01 (transferência FAG->MMATOS, SSH9B65): rejeição [267]
    // "Chave de Acesso referenciada inexistente" tentando a entrada em
    // homologação com a saída já em produção.
    let saidaTransfEmProducao = false;
    if (tipo === 'transferencia_entrada' || tipo === 'transferencia_entrada_0km') {
      const col = tipo === 'transferencia_entrada_0km' ? 'estoque_moto_nova_id' : 'avaliacao_id';
      const operacaoSaida = tipo === 'transferencia_entrada_0km' ? 'transferencia_saida_0km' : 'transferencia_saida';
      const { data: saidaProdCheck } = await admin
        .from('nfe_entradas').select('id').eq(col, entityId).eq('operacao', operacaoSaida)
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      saidaTransfEmProducao = !!saidaProdCheck;
    }
    const dispensaHomologPrevia = (tipo === 'devolucao_consignacao' && consignacaoRefAmbiente === 'producao')
      || tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_venda_0km'
      || tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km'
      || saidaTransfEmProducao;
    // BPM sem homologação (pedido do usuário, 2026-10-20): produção direto. A
    // exigência de uma NF de teste autorizada antes ficou desligada — mantém o
    // cálculo acima só como diagnóstico no log.
    if (!homologAutorizada && !dispensaHomologPrevia) {
      console.log(`[emitir-nfe-compra] ${tipo} ${entityId}: produção sem homologação prévia (permitido desde 2026-10-20)`);
    }
    // Transferência (FAG -> MMATOS): só emite em produção depois da NF-e de
    // COMPRA dessa mesma avaliação (a moto da troca) já estar em produção —
    // não faz sentido "transferir" uma moto que ainda não foi comprada.
    if (tipo === 'transferencia') {
      const { data: compraProdTransf } = await admin
        .from('nfe_entradas').select('id').eq('avaliacao_id', entityId).eq('operacao', 'compra')
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      if (!compraProdTransf) {
        return jsonResponse({ error: 'Emita a NF-e de compra da moto da troca em produção antes de emitir a transferência.' }, 409);
      }
    }
    // Transferência de estoque entre empresas: mesma disciplina — a saída só
    // vai pra produção depois da compra em produção, e a entrada só vai pra
    // produção depois da saída (empresa de origem) já estar em produção.
    if (tipo === 'transferencia_saida') {
      const { data: compraProdTransf } = await admin
        .from('nfe_entradas').select('id').eq('avaliacao_id', entityId).eq('operacao', 'compra')
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      if (!compraProdTransf) {
        return jsonResponse({ error: 'Emita a NF-e de compra desta moto em produção antes de emitir a saída da transferência.' }, 409);
      }
    }
    if (tipo === 'transferencia_entrada') {
      const { data: saidaProdTransf } = await admin
        .from('nfe_entradas').select('id').eq('avaliacao_id', entityId).eq('operacao', 'transferencia_saida')
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      if (!saidaProdTransf) {
        return jsonResponse({ error: 'Emita a NF-e de saída da transferência em produção antes de emitir a entrada.' }, 409);
      }
    }
    if (tipo === 'transferencia_saida_0km') {
      // A "compra" 0km nunca passa por este arquivo (é importada pelo SisFin
      // direto da XML da fábrica, sempre com ambiente/status
      // 'homologacao'/'recebida' — não existe um ciclo de produção pra ela
      // como o de compra/venda de seminova). O sinal de "moto confirmada" é
      // numero_nf_entrada em estoque_motos_novas, não uma linha de
      // nfe_entradas em produção.
      if (!emn0km?.numero_nf_entrada) {
        return jsonResponse({ error: 'A NF-e de compra desta moto ainda não foi emitida.' }, 409);
      }
    }
    if (tipo === 'transferencia_entrada_0km') {
      const { data: saidaProdTransf } = await admin
        .from('nfe_entradas').select('id').eq('estoque_moto_nova_id', entityId).eq('operacao', 'transferencia_saida_0km')
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      if (!saidaProdTransf) {
        return jsonResponse({ error: 'Emita a NF-e de saída da transferência em produção antes de emitir a entrada.' }, 409);
      }
    }
    // Troca: a NF-e de venda em produção só sai depois da NF-e de COMPRA da moto
    // que está entrando como pagamento ter sido emitida em produção. Desde
    // 2026-11-04 a FAG não exige mais a NF-e de transferência da moto da troca
    // pra MMATOS — a moto continua na FAG (pedido do usuário).
    if (ehVenda && atendimento.interesse === 'trocar') {
      // Troca pode ter várias motos: CADA uma precisa da NF de compra em
      // produção. Moto de repasse não tem NF de entrada — fica fora; sem
      // nenhuma moto com NF, mantém a regra antiga (alguma moto).
      const { data: avsTroca } = await admin
        .from('avaliacoes').select('id, tipo_aquisicao').eq('atendimento_id', atendimentoId);
      const todasTroca = ((avsTroca as any[]) || []);
      const exigemNf = todasTroca.filter((a) => a.tipo_aquisicao !== 'repasse').map((a) => a.id as string);
      const trocaIds = exigemNf.length ? exigemNf : todasTroca.map((a) => a.id as string);
      const { data: nfsTrocaProd } = trocaIds.length
        ? await admin.from('nfe_entradas').select('avaliacao_id')
            .in('avaliacao_id', trocaIds).eq('operacao', 'compra')
            .eq('ambiente', 'producao').eq('status', 'processada')
        : { data: [] };
      const temNf = (id: string) => ((nfsTrocaProd as any[]) || []).some((n) => n.avaliacao_id === id);
      const compraOk = exigemNf.length ? trocaIds.every(temNf) : trocaIds.some(temNf);
      if (!compraOk) {
        return jsonResponse({ error: trocaIds.length > 1
          ? 'Emita a NF-e de compra de cada moto da troca em produção antes de emitir a venda.'
          : 'Emita a NF-e de compra da moto da troca em produção antes de emitir a venda.' }, 409);
      }
    }
    // Exceção: moto de terceiro como parte do pagamento (troca_terceiro_avaliacao_id)
    // — a NF-e de venda referencia a NF-e de compra dela, então essa tem que existir.
    if (ehVenda && atendimento.troca_terceiro_avaliacao_id) {
      const { data: compraTerceiro } = await admin.from('nfe_entradas').select('id')
        .eq('avaliacao_id', atendimento.troca_terceiro_avaliacao_id).eq('operacao', 'compra')
        .eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
      if (!compraTerceiro) {
        return jsonResponse({ error: 'Emita a NF-e de compra da moto que entra como parte do pagamento em produção antes de emitir a venda.' }, 409);
      }
    }
  } else if (nfeExistente && nfeExistente.status === 'processada' && nfeExistente.ambiente === 'producao' && !(await foiDevolvida(nfeExistente.created_at))
    // Devolução de uma transferência ANTERIOR de consignada (antes da consignação vigente)
    // não bloqueia a devolução de uma nova transferência.
    && !(tipo === 'devolucao_consignacao_transf' && consigAtual
      && new Date(nfeExistente.created_at).getTime() < new Date(consigAtual.created_at).getTime())) {
    // Depois de produção autorizada, não reemite mais nem em homologação —
    // a menos que essa NF tenha sido devolvida (negócio desfeito, libera nova emissão).
    return jsonResponse({ error: 'Já existe uma NF-e emitida em produção para esta moto — contrato bloqueado.' }, 409);
  }

  // Emitir sobre uma linha já autorizada (reemissão em homologação, ou a 1ª emissão
  // em produção depois de homologação) gera uma linha nova — nunca sobrescreve a
  // autorizada anterior, que fica registrada no histórico. Também gera linha nova
  // se a última linha é de um AMBIENTE DIFERENTE do desta emissão (ex.: última foi
  // erro em produção, esta é homologação, ou vice-versa) — nunca reusar/sobrescrever
  // uma linha de erro de outro ambiente, senão perde o histórico daquele erro e mistura
  // ambiente errado na mesma linha.
  const precisaLinhaNova = !!nfeExistente && (nfeExistente.status === 'processada' || nfeExistente.status === 'cancelada' || nfeExistente.ambiente !== ambiente);
  // Reenvio sobre uma linha em 'erro' (ex.: "Tentar novamente") tem que reusar o
  // MESMO ref que essa linha já tinha — nao recair no `ref` base. O `ref` base so
  // e livre na 1a emissao (sem nfeExistente); se ja existe uma linha de erro, o
  // `ref` base pode ja ter sido consumido por uma emissao processada mais antiga
  // (ex.: a 1a reemissao em homologacao usa o `ref` base, reemissoes seguintes
  // geram sufixo) — cair nele de novo faz a Focus devolver a NOTA AUTORIZADA
  // ANTIGA daquele ref (idempotencia por ref), cuja `chave_nfe` ja esta gravada
  // noutra linha, e o INSERT/UPDATE falha com "duplicate key ... chave_nfe_key".
  const refEmissao = precisaLinhaNova
    ? `${ref}-${Date.now()}`
    : ((nfeExistente?.ref_externa as string | undefined) || ref);

  // Destinatario da NF: entrada = PF vendedora/consignante; venda = cliente
  // comprador — nos dois casos e o cliente_id do atendimento. Transferência
  // (FAG->MMATOS) e' a excecao classica: destino fixo e' a MMATOS. Transferencia
  // de estoque (saida/entrada entre empresas do grupo) e' dinamica: a saida
  // tem a empresa de DESTINO como destinatario; a entrada tem a empresa de
  // ORIGEM (quem esta "vendendo"/remetendo, do ponto de vista do CFOP de
  // entrada) — cada uma resolvida pelo CNPJ (já cadastradas uma como
  // cliente/fornecedor da outra).
  let fornecedorIdAlvo: string | null;
  if (tipo === 'transferencia') {
    fornecedorIdAlvo = MMATOS_FORNECEDOR_ID;
  } else if (tipo === 'transferencia_saida') {
    fornecedorIdAlvo = await fornecedorPorEmpresaId(admin, destinoEmpresaIdTransf!);
    if (!fornecedorIdAlvo) return jsonResponse({ error: 'A empresa de destino não está cadastrada como cliente/fornecedor (CNPJ).' }, 409);
  } else if (tipo === 'transferencia_entrada') {
    fornecedorIdAlvo = await fornecedorPorEmpresaId(admin, origemEmpresaIdTransf!);
    if (!fornecedorIdAlvo) return jsonResponse({ error: 'A empresa de origem não está cadastrada como cliente/fornecedor (CNPJ).' }, 409);
  } else if (tipo === 'transferencia_saida_0km') {
    fornecedorIdAlvo = await fornecedorPorEmpresaId(admin, destinoEmpresaIdTransf!);
    if (!fornecedorIdAlvo) return jsonResponse({ error: 'A empresa de destino não está cadastrada como cliente/fornecedor (CNPJ).' }, 409);
  } else if (tipo === 'transferencia_entrada_0km') {
    fornecedorIdAlvo = await fornecedorPorEmpresaId(admin, origemEmpresaIdTransf!);
    if (!fornecedorIdAlvo) return jsonResponse({ error: 'A empresa de origem não está cadastrada como cliente/fornecedor (CNPJ).' }, 409);
  } else if (tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km') {
    // Mesma contraparte da NF de entrada original (a empresa de origem, já
    // resolvida quando aquela entrada foi emitida) — devolver é reenviar pra
    // quem mandou.
    fornecedorIdAlvo = devolucaoOrigemNf?.fornecedor_id ?? null;
    if (!fornecedorIdAlvo) return jsonResponse({ error: 'Fornecedor da NF de entrada original não encontrado.' }, 409);
  } else {
    fornecedorIdAlvo = atendimento.cliente_id;
  }
  const { data: fornecedor } = await admin
    .from('clientes_fornecedores')
    .select('id, nome_razao_social, cpf_cnpj, tipo_pessoa, telefone, telefone_comercial, rg, contribuinte_icms, inscricao_estadual, isento_inscricao_estadual, clientes_fornecedores_enderecos(*)')
    .eq('id', fornecedorIdAlvo)
    .maybeSingle();
  if (!fornecedor) return jsonResponse({ error: 'Cliente não encontrado' }, 409);
  // Endereço COMERCIAL (tipo='fiscal') — o cliente pode ter mais de uma linha
  // em clientes_fornecedores_enderecos (ex.: 'residencial', ver ClienteForm);
  // a NF sempre usa o fiscal, nunca "a primeira que vier".
  const enderecosFornecedor = (fornecedor.clientes_fornecedores_enderecos || []) as Array<{ tipo?: string }>;
  const end = enderecosFornecedor.find((e) => e.tipo === 'fiscal') || enderecosFornecedor[0] || {};

  // Venda: nome do vendedor + formas de pagamento do contrato, pra compor as
  // informações complementares (texto) E os grupos pag/cobr da NF-e.
  let vendedorNome: string | null = null;
  let formasPagamentoTexto: string | null = null;
  let trocaInfoCpl: string | null = null;
  const formasPagamentoEstrut: { codigo: string; descricao?: string; valor: number; vencimento?: string }[] = [];
  if (ehVenda) {
    const fmtBRL = brl; // formato pt-BR determinístico (mesmo do infCpl do payload)
    // Nome da forma de pagamento -> código tPag da SEFAZ (mesmo mapa do crm-novo).
    const CODIGO_TPAG: Record<string, string> = {
      dinheiro: '01', cheque: '02',
      credito: '03', 'crédito': '03', 'cartao de credito': '03', 'cartão de crédito': '03',
      debito: '04', 'débito': '04', 'cartao de debito': '04', 'cartão de débito': '04',
      boleto: '15', 'boleto bancario': '15', 'boleto bancário': '15',
      pix: '17',
      'ted/doc': '18', ted_doc_pix: '18', ted: '18', doc: '18', transferencia: '18', 'transferência': '18',
      financiamento: '99', 'consórcio': '99', consorcio: '99', 'crédito loja': '05',
    };
    const tPagDe = (tipo: string) => CODIGO_TPAG[String(tipo ?? '').toLowerCase().trim()] ?? '99';

    const [{ data: vendedorRole }, { data: formasPagamento }] = await Promise.all([
      atendimento.vendedor_id
        ? admin.from('user_roles').select('nome').eq('user_id', atendimento.vendedor_id).eq('projeto_id', BPM_PROJETO_ID).maybeSingle()
        : Promise.resolve({ data: null }),
      contratoVendaId
        ? admin.from('formas_pagamento_contrato').select('tipo, valor_total, valor_financiado, data_pagamento').eq('contrato_id', contratoVendaId).order('created_at', { ascending: true })
        : Promise.resolve({ data: null }),
    ]);
    vendedorNome = (vendedorRole as any)?.nome ?? null;

    const linhasPagto: string[] = [];
    for (const fp of ((formasPagamento as any[]) || [])) {
      const v = Number(fp.valor_total ?? fp.valor_financiado ?? 0);
      linhasPagto.push(v > 0 ? `${fp.tipo} ${fmtBRL(v)}` : String(fp.tipo));
      if (v > 0) {
        const cod = tPagDe(fp.tipo);
        formasPagamentoEstrut.push({
          codigo: cod, descricao: cod === '99' ? String(fp.tipo ?? 'OUTROS').toUpperCase() : undefined, valor: v,
          vencimento: typeof fp.data_pagamento === 'string' && fp.data_pagamento ? fp.data_pagamento.slice(0, 10) : undefined,
        });
      }
    }

    // Troca: a moto que entra como parte do pagamento aparece como no padrão das
    // NF-e de venda da FAG/FLN:
    //  - na "Forma de Pagamento:" do infCpl → linha "Veiculo na Troca R$ <valor>";
    //  - um bloco próprio no infCpl → "NF DE ENTRADA <nº> - PLACA <placa>";
    //  - no grupo pag/dup → forma tPag 99 pelo valor da troca.
    // Valor = valor_total da NF de compra da troca; fallback valor_fechamento.
    if (atendimento.interesse === 'trocar') {
      const { data: avsTroca } = await admin
        .from('avaliacoes')
        .select('id, placa, valor_fechamento')
        .eq('atendimento_id', atendimentoId);
      const trocaIds = ((avsTroca as any[]) || []).map((a) => a.id);
      if (trocaIds.length) {
        const { data: nfsCompra } = await admin
          .from('nfe_entradas')
          .select('avaliacao_id, numero, valor_total, created_at')
          .in('avaliacao_id', trocaIds)
          .eq('operacao', 'compra')
          .eq('status', 'processada')
          .order('created_at', { ascending: false });
        const nfPorAval = new Map<string, any>();
        for (const n of (nfsCompra as any[]) || []) {
          if (!nfPorAval.has(n.avaliacao_id)) nfPorAval.set(n.avaliacao_id, n);
        }
        const blocosTroca: string[] = [];
        for (const a of (avsTroca as any[]) || []) {
          const nf = nfPorAval.get(a.id);
          const valorTroca = Number(nf?.valor_total ?? a.valor_fechamento ?? 0);
          if (valorTroca <= 0) continue;
          const placa = String(a.placa ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          linhasPagto.push(`Veiculo na Troca ${fmtBRL(valorTroca)}`);
          formasPagamentoEstrut.push({ codigo: '99', descricao: 'VEICULO NA TROCA', valor: valorTroca });
          const bloco = [
            nf?.numero ? `NF DE ENTRADA ${nf.numero}` : null,
            placa ? `PLACA ${placa}` : null,
          ].filter(Boolean).join(' - ');
          if (bloco) blocosTroca.push(bloco);
        }
        trocaInfoCpl = blocosTroca.join(' * ') || null;
      }
    }
    // Exceção (2026-10-23): moto de terceiro como parte do pagamento — só o bloco
    // "NF DE ENTRADA nº - PLACA ..." no infCpl; o valor já vem do contrato
    // ("Moto Parte Pagamento"), não soma de novo no pag.
    if (atendimento.troca_terceiro_avaliacao_id) {
      const [{ data: avTerc }, { data: nfTerc }] = await Promise.all([
        admin.from('avaliacoes').select('placa').eq('id', atendimento.troca_terceiro_avaliacao_id).maybeSingle(),
        admin.from('nfe_entradas').select('numero')
          .eq('avaliacao_id', atendimento.troca_terceiro_avaliacao_id).eq('operacao', 'compra')
          .eq('status', 'processada').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      ]);
      const placa = String((avTerc as any)?.placa ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const bloco = [
        (nfTerc as any)?.numero ? `NF DE ENTRADA ${(nfTerc as any).numero}` : null,
        placa ? `PLACA ${placa}` : null,
      ].filter(Boolean).join(' - ');
      if (bloco) trocaInfoCpl = [trocaInfoCpl, bloco].filter(Boolean).join(' * ');
    }

    formasPagamentoTexto = linhasPagto.join(' * ') || null;
  }

  // Valor da NF. body.valor (editado na tela) tem prioridade.
  const valorBody = typeof body.valor === 'number' && body.valor > 0 ? body.valor : null;
  let valor: number;
  if (tipo === 'compra') {
    const { data: contrato } = await admin
      .from('contratos').select('valor_fechamento')
      .eq('atendimento_id', av.atendimento_id).eq('ipva_tipo', 'COMPRA')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    // Fechamento tem origem única na avaliação — nunca usa o valor já salvo
    // no contrato (ficaria divergente se a avaliação for atualizada depois
    // de o contrato já ter sido gerado uma vez). O valor de compra é o
    // fechamento menos os abatimentos do cliente (ex.: 57k − 1k de transporte = 56k).
    const fechamentoNf = Number(av.valor_fechamento ?? contrato?.valor_fechamento ?? 0);
    valor = valorBody ?? Math.max(fechamentoNf - await abatimentosCliente(admin, avaliacaoId), 0);
    // Registra o valor da NF-e de compra como custo de aquisição fiscal da moto
    // — base da margem de PIS/COFINS quando ela for revendida (Lei 9.716/98).
    if (valor > 0) {
      await admin.from('avaliacoes').update({ valor_nf_entrada: valor }).eq('id', avaliacaoId);
    }
  } else if (tipo === 'consignacao') {
    valor = valorBody ?? Number(av.valor_consignacao_nota ?? av.avaliacao_consignacao ?? 0);
    if (valorBody != null) {
      await admin.from('avaliacoes').update({ valor_consignacao_nota: valorBody }).eq('id', avaliacaoId);
    }
  } else if (tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf') {
    // A devolução simbólica tem que devolver o MESMO valor da NF de entrada em
    // consignação já autorizada — não é editável na tela (evita divergir do que
    // a SEFAZ já tem registrado como recebido).
    valor = Number(av.valor_consignacao_nota ?? av.avaliacao_consignacao ?? 0);
  } else if (tipo === 'transferencia') {
    // Transferência contábil pra MMATOS repassa o MESMO valor da NF de compra
    // dessa moto (gravado em avaliacoes.valor_nf_entrada quando a compra foi
    // autorizada, linha ~1353) — não é editável na tela, não é uma venda com
    // margem nova.
    valor = Number(av.valor_nf_entrada ?? 0);
  } else if (tipo === 'transferencia_saida') {
    // Mesmo critério da transferência FAG->MMATOS: valor de custo (NF de
    // compra), não é venda com margem.
    valor = Number(av.valor_nf_entrada ?? 0);
  } else if (tipo === 'transferencia_entrada') {
    // Espelha exatamente o valor já autorizado na NF de saída — a entrada não
    // recalcula nada, só formaliza o recebimento do mesmo valor.
    const { data: saidaValorRow } = await admin
      .from('nfe_entradas').select('id, valor_total, chave_nfe')
      .eq('avaliacao_id', avaliacaoId).eq('operacao', 'transferencia_saida').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    saidaNfIdParaEntrada = saidaValorRow?.id ?? null;
    // Só dígitos: achado real 2026-10-01 (SSH9B65) — chave_nfe gravada com o
    // prefixo "NFe" (do atributo Id do XML, não da chave em si) fazia a
    // SEFAZ rejeitar a entrada com [267] "Chave de Acesso referenciada
    // inexistente" (chave de 44 dígitos não bate com string de 47 chars).
    saidaChaveParaEntrada = saidaValorRow?.chave_nfe ? String(saidaValorRow.chave_nfe).replace(/\D/g, '') : null;
    valor = Number(saidaValorRow?.valor_total ?? 0);
  } else if (tipo === 'transferencia_saida_0km') {
    // Valor do PRODUTO na NF-e da montadora (vProd do item, sem ICMS-ST/IPI) —
    // decisão do usuário 2026-10-07. valor_custo passou a ser o total da NF de
    // entrada (custo real), então não serve aqui; só é usado como fallback
    // quando a moto não tem item de NF vinculado (cadastro manual).
    let valorProduto: number | null = null;
    if ((emn0km as any)?.nfe_item_id) {
      const { data: itemNf } = await admin
        .from('nfe_itens').select('valor_total_item').eq('id', (emn0km as any).nfe_item_id).maybeSingle();
      if (itemNf?.valor_total_item != null) valorProduto = Number(itemNf.valor_total_item);
    }
    valor = Number(valorProduto ?? emn0km?.valor_custo ?? emn0km?.valor ?? 0);
  } else if (tipo === 'transferencia_entrada_0km') {
    const { data: saidaValorRow } = await admin
      .from('nfe_entradas').select('id, valor_total, chave_nfe')
      .eq('estoque_moto_nova_id', estoqueMotoNovaIdBody).eq('operacao', 'transferencia_saida_0km').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    saidaNfIdParaEntrada = saidaValorRow?.id ?? null;
    saidaChaveParaEntrada = saidaValorRow?.chave_nfe ? String(saidaValorRow.chave_nfe).replace(/\D/g, '') : null;
    valor = Number(saidaValorRow?.valor_total ?? 0);
  } else if (tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_venda_0km'
    || tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km') {
    // Devolução sempre espelha o MESMO valor da NF original (validarOrigemDevolucao
    // já garantiu que ela existe, está em produção e passou da janela de 24h) —
    // nunca é editável, evita divergir do que a SEFAZ já tem registrado.
    valor = Number(devolucaoOrigemNf?.valor_total ?? 0);
  } else {
    // venda: preco de venda da moto (estoque_motos.valor_venda); 0km cai p/ tabela.
    valor = valorBody
      ?? Number(estoqueMoto?.valor_venda ?? estoqueMoto?.valor_sinal ?? estoqueMoto?.moto_nova?.valor ?? 0);
  }
  if (!valor || valor <= 0) {
    return jsonResponse({ error: 'Valor da NF-e não informado.' }, 409);
  }

  // Natureza + regras fiscais (tudo vem da tabela; nao ha default no codigo)
  // Compra "pós-consignação" (conversão consignação -> compra) é uma natureza
  // fiscal DIFERENTE da compra normal — CFOP e tratamento próprio (ex.: IBS/CBS
  // isento/não incidência, CST 410, em vez do IBS/CBS normal da compra de PF)
  // porque não é uma aquisição nova: só formaliza a titularidade de mercadoria
  // já fisicamente no estabelecimento (recebida em consignação, devolvida
  // simbolicamente). Achado numa NF de referência real da MMATOS — natOp
  // "Compra p/ comerc. de merc. recebida anter. em consignacao" — 2026-09-12,
  // ver docs-fiscal-299 §2.27.
  // Venda de moto que veio de consignação (§2.27/§2.28) — tipo_aquisicao segue
  // 'consignada' pra sempre; viaVendaPosConsignacao (calculado acima, pelo
  // histórico de NF-e de compra pós-devolução) que identifica o caso. Mesma
  // lógica: natureza dedicada, CFOP e natOp próprios, achada numa NF de
  // referência real da MMATOS — "Venda de Mercadoria Recebida Anteriormente
  // Em Consignacao", 2026-09-12.
  const naturezaDescricaoEfetiva = compraDeConsignada
    ? 'Compra p/ comerc. de merc. recebida anter. em consignacao'
    : vendaNaturezaConsignada
      ? 'Venda de Mercadoria Recebida Anteriormente Em Consignacao'
      : cfg.naturezaDescricao;
  // Transferência de estoque (tela de Estoque, transferencia_saida/entrada
  // e variantes 0km): a família de CFOP depende de origem e destino serem a
  // MESMA raiz de CNPJ ("filial", ex. FLORIANÓPOLIS↔PORTO ALEGRE — CFOP 152,
  // padrão) ou raízes DIFERENTES ("empresa diferente", ex. MMATOS↔FLORIANÓPOLIS/
  // PORTO ALEGRE — CFOP 949). Pedido do usuário, 2026-09-28: nunca hardcoded
  // por nome de empresa, sempre pela raiz do CNPJ real das duas pontas.
  let operacaoFiscalTransferencia: OperacaoFiscal = 'transferencia';
  if (ehTransferenciaEstoque || ehTransferenciaEstoque0km) {
    const outroLadoId = origemEmpresaIdTransf === empresaId ? destinoEmpresaIdTransf : origemEmpresaIdTransf;
    const { data: outroLado } = await admin.from('empresas').select('cnpj').eq('id', outroLadoId).maybeSingle();
    const raizCnpj = (v: string | null | undefined) => (v || '').replace(/\D/g, '').slice(0, 8);
    if (outroLado?.cnpj && raizCnpj(outroLado.cnpj) !== raizCnpj(empresa.cnpj)) {
      operacaoFiscalTransferencia = 'transferencia_empresas';
    }
  }
  // Desde 2026-09-24 a natureza é UMA por CFOP no SisFin: a operação define a
  // família de CFOPs e a regra mais específica (UF, NCM da moto, bem usado)
  // decide o CFOP — ver _shared/regras-fiscais.ts.
  const operacaoFiscal: OperacaoFiscal = compraDeConsignada
    ? 'compra_consignada'
    : vendaNaturezaConsignada ? 'venda_consignada'
    : (ehTransferenciaEstoque || ehTransferenciaEstoque0km) ? operacaoFiscalTransferencia
    : cfg.operacaoFiscal;
  let operacaoCarregada = await carregarOperacao(admin, { empresaId, ufEmitente: empresa.uf, operacao: operacaoFiscal });
  if ('erro' in operacaoCarregada) {
    return jsonResponse({ error: `Natureza de operação "${naturezaDescricaoEfetiva}": ${operacaoCarregada.erro}` }, 409);
  }
  // A família de CFOPs "transferencia" tem naturezas de ENTRADA (1152/2152) e
  // de SAÍDA (5152/6152) cadastradas juntas pra mesma empresa — sem filtrar
  // por tipo aqui, escolherRegra poderia casar com o lado errado (o CFOP
  // 2152/6152 "casam" com a mesma UF de destino independente do tipo).
  // Transferência FAG -> MMATOS (tipo 'transferencia') usa a família
  // transferencia_empresas, que também mistura entrada (1949/2912) e saída
  // (5949/6912) — mesmo filtro, sempre saída.
  if (ehTransferenciaEstoque || ehTransferenciaEstoque0km || tipo === 'transferencia') {
    const tipoNatureza = (tipo === 'transferencia' || tipo === 'transferencia_saida' || tipo === 'transferencia_saida_0km') ? 'saida' : 'entrada';
    operacaoCarregada = { ...operacaoCarregada, naturezas: operacaoCarregada.naturezas.filter((n) => n.tipo === tipoNatureza) };
  }
  // Devolução simbólica (venda/conversão de consignada): sempre 5919/6919. A mesma família
  // tem 5918/6918 (devolução da transferência) e, com as duas ativas, o empate de regras
  // pegaria qualquer uma.
  if (tipo === 'devolucao_consignacao') {
    const naturezas919 = operacaoCarregada.naturezas.filter((n) => ['5919', '6919'].includes(String(n.cfop)));
    if (naturezas919.length) operacaoCarregada = { ...operacaoCarregada, naturezas: naturezas919 };
  }
  // Devolução da transferência de consignada: sempre a devolução "de verdade" (5918/6918),
  // como se o cliente tivesse desistido — nunca a simbólica (5919/6919) da venda.
  if (tipo === 'devolucao_consignacao_transf') {
    const naturezas918 = operacaoCarregada.naturezas.filter((n) => ['5918', '6918'].includes(String(n.cfop)));
    if (!naturezas918.length) {
      return jsonResponse({ error: 'Natureza de devolução de consignação (CFOP 5918/6918) não está ativa para esta empresa no SisFin.' }, 409);
    }
    operacaoCarregada = { ...operacaoCarregada, naturezas: naturezas918 };
  }
  // UF fiscal: a do cliente; na retirada presencial, a da empresa (operação interna).
  const ufCliente = (end.uf ?? '').trim().toUpperCase();
  // Cliente do DF na venda: retirada sempre presencial (a tela também trava o checkbox).
  if (ehVenda && ufCliente === 'DF') retiradaPresencial = true;
  const ufDestino = retiradaPresencial ? String(empresa.uf ?? '').trim().toUpperCase() : ufCliente;
  // Grupo <entrega> (endereço da loja) — só quando o cliente é de outra UF (mesmo critério do ofc):
  // sem ele a SEFAZ não tem como casar CFOP interno com destinatário de fora. Sem endereço da
  // empresa cadastrado, bloqueia com mensagem clara em vez de mandar o grupo incompleto.
  const entregaNaLoja = retiradaPresencial && !!ufCliente && ufCliente !== ufDestino;
  if (entregaNaLoja) {
    const faltantesEndereco = ['logradouro', 'numero', 'bairro', 'cidade', 'cep'].filter((c) => !(empresa as Record<string, unknown>)[c]);
    if (faltantesEndereco.length) {
      return jsonResponse({ error: `Retirada presencial: endereço da empresa emitente incompleto (faltando ${faltantesEndereco.join(', ')}) — cadastre em empresas antes de emitir.` }, 409);
    }
  }
  // Moto é sempre NCM do capítulo 8711. Origem: 0km repete a da NF de entrada da moto
  // (origemMoto0km); seminova/usada continua 0.
  const icmsOrigemMoto = (ehVenda0km || ehPor0km)
    ? await origemMoto0km(
        admin,
        ehPor0km ? (estoqueMotoNovaIdBody || null) : (estoqueMoto?.moto_nova_id ?? estoqueMoto?.id ?? null),
        ehPor0km ? (emn0km?.chassi ?? null) : (estoqueMoto?.chassi ?? estoqueMoto?.moto_nova?.chassi ?? null),
      )
    : 0;
  // Bem usado: seminova e a venda de moto que veio de consignação (também usada)
  // — separa as regras do mesmo CFOP e pega a alíquota de veículo usado da
  // tabela de alíquotas (exceção por NCM).
  const itemFiscal = {
    ufDestino,
    ncm: '8711',
    icmsOrigem: icmsOrigemMoto,
    bemUsado: viaVendaPosConsignacao ? true : cfg.bemUsado ?? null,
  };
  const escolhida = escolherRegra(operacaoCarregada, itemFiscal);
  if (!escolhida) {
    return jsonResponse({ error: `Natureza de operação "${naturezaDescricaoEfetiva}": nenhuma regra fiscal ativa pra UF ${ufDestino || '?'} no SisFin.` }, 409);
  }
  // FAG vende seminova desde 2026-11-04 (antes só 0km). Ela é Lucro Real e não
  // tinha regra de venda de bem usado: sem uma regra marcada "bem usado" a
  // venda cairia na regra genérica (tributação de moto nova). Trava até a
  // regra própria da FAG existir no SisFin.
  if (ehVenda && !ehVenda0km && empresaId === FAG_EMPRESA_ID && (escolhida.regra as any)?.bem_usado !== true) {
    return jsonResponse({
      error: `A FAG ainda não tem regra fiscal de venda de moto usada para a UF ${ufDestino || '?'} (natureza "${naturezaDescricaoEfetiva}"). Cadastre a regra "bem usado" no SisFin antes de emitir.`,
    }, 409);
  }
  const linhas = comoRegrasPorImposto(operacaoCarregada, escolhida, itemFiscal);
  // Consumidor final e devolução não são mais configurados na natureza (desde 2026-09-24):
  // consumidor final sai do destinatário pela regra do motor (sem IE real = não contribuinte =
  // consumidor final), e devolução sai do CFOP (descrição do catálogo "Devolução ...").
  const pfDestinatario = (fornecedor.tipo_pessoa ?? 'fisica') === 'fisica';
  const cenarioDestinatario = montarCenario({
    regimeEmitente: empresa.regime_tributario,
    ufEmitente: empresa.uf,
    ufDestinatario: end.uf ?? null,
    retiradaPresencial,
    destinatario: { contribuinteIcms: !pfDestinatario && fornecedor.contribuinte_icms === true, inscricaoEstadual: fornecedor.inscricao_estadual },
  });
  const natureza = {
    ...escolhida.natureza,
    descricao: natOpDe(escolhida),
    consumidor_final: cenarioDestinatario.consumidorFinal === 1,
    operacao_devolucao: /^devolu/i.test(escolhida.natureza.descricao) || operacaoFiscal.startsWith('devolucao'),
  };
  const regraIcms = linhas.icms as unknown as RegraFiscal | null;
  const regraPis = linhas.pis as unknown as RegraFiscal | null;
  const regraCofins = linhas.cofins as unknown as RegraFiscal | null;
  const regraIpi = linhas.ipi as unknown as RegraFiscal | null;
  const regraIbsCbs = linhas.ibscbs as unknown as RegraFiscal | null;
  const faltando: string[] = [];
  // Moto não sai em remessa de bonificação/doação/brinde (decisão do usuário, 2026-09-30): o bpm
  // nunca emite com CFOP 5910/6910, mesmo que alguma regra/natureza case com a operação.
  if (['5910', '6910'].includes(String(regraIcms?.cfop ?? ''))) {
    return jsonResponse({ error: `CFOP ${regraIcms?.cfop} (remessa em bonificação, doação ou brinde) não é permitido para moto no BPM.` }, 409);
  }
  if (!regraIcms?.cfop || !regraIcms?.situacao_tributaria) faltando.push('ICMS (CFOP/CST)');
  if (!regraPis?.situacao_tributaria) faltando.push('PIS');
  if (!regraCofins?.situacao_tributaria) faltando.push('COFINS');
  // Reforma Tributária: emitente CRT 3 precisa do grupo IBS/CBS (SEFAZ rejeita com cStat 1115).
  if (!regraIbsCbs?.situacao_tributaria || !regraIbsCbs?.classificacao_tributaria) {
    faltando.push('IBS/CBS (CST/cClassTrib — Reforma Tributária)');
  }
  // CST 20 (redução de base de ICMS) exige prod/cBenef — sem ele a SEFAZ
  // rejeita com [930] "CST com beneficio fiscal e nao informado o codigo de
  // beneficio fiscal" (achado numa venda MMATOS DF→GO, 2026-09-11 — a regra
  // de ICMS tinha reducao_base_calculo mas codigo_beneficio_fiscal vazio).
  // Bloqueia aqui com erro claro em vez de deixar a SEFAZ rejeitar.
  if (regraIcms?.situacao_tributaria === '20' && Number(regraIcms?.reducao_base_calculo ?? 0) > 0 && !regraIcms?.codigo_beneficio_fiscal?.trim()) {
    faltando.push(`cBenef (CST 20 com redução de base exige o código de benefício fiscal na regra de ICMS — UF ${ufDestino || '?'})`);
  }
  // DIFAL (EC 87/2015): venda interestadual a consumidor final não contribuinte
  // precisa do grupo ICMSUFDest — sem a alíquota interna da UF de destino
  // cadastrada na regra de ICMS, a SEFAZ rejeita com [694] "Nao informado o
  // grupo de ICMS para a UF de destino". Bloqueia aqui com erro claro em vez
  // de deixar a Focus tentar e a SEFAZ rejeitar. Ver docs-fiscal-299/difal-ec87.md.
  if (ehVenda) {
    const pfFornecedor = (fornecedor.tipo_pessoa ?? 'fisica') === 'fisica';
    const indIeDestPreview = indicadorIeDestinatario(pfFornecedor, fornecedor.contribuinte_icms, fornecedor.inscricao_estadual);
    const difalNecessario = difalAplicavel({
      regimeTributarioEmitente: empresa.regime_tributario,
      ufEmitente: empresa.uf,
      ufDestino: ufDestino || null,
      indIeDest: indIeDestPreview,
      consumidorFinal: !!natureza.consumidor_final,
      cstIcms: regraIcms?.situacao_tributaria,
    });
    if (difalNecessario && regraIcms?.aliquota_interna_destino == null) {
      faltando.push(`DIFAL (alíquota interna do ICMS não cadastrada pra UF de destino ${ufDestino || '?'} na regra de ICMS)`);
    }
  }
  if (faltando.length) {
    return jsonResponse(
      { error: `Regras fiscais da natureza "${naturezaDescricaoEfetiva}" incompletas: ${faltando.join(', ')}.` },
      409,
    );
  }

  // Venda 0km com CST 60 em PRODUÇÃO: exige os valores de ICMS-ST retido
  // anteriormente (transcritos da NF de entrada da moto). Sem eles a NF sairia
  // com valor aproximado sobre a venda — não fiel.
  if (ehVenda && ehVenda0km && ambiente === 'producao' && String(regraIcms?.situacao_tributaria) === '60') {
    const mn = estoqueMoto?.moto_nova ?? {};
    const n = (v: unknown) => Number(v ?? 0);
    if (n(mn.icms_st_bc_retido) <= 0 || n(mn.icms_st_valor_substituto) <= 0 || n(mn.icms_st_valor_retido) <= 0) {
      return jsonResponse({
        error: 'Preencha os valores de ICMS-ST retido anteriormente (BC ST retida, ICMS do substituto, ICMS-ST retido), da NF-e de entrada da moto, antes de emitir em produção.',
      }, 409);
    }
  }

  // Specs da moto: entrada vem da avaliacao; venda vem do estoque (avaliacao ou moto_nova).
  let motoData: any;
  if (ehPor0km) {
    // Transferência de moto 0km entre empresas: specs vêm direto do estoque
    // 0km (emn0km), mesmo shape usado na venda 0km acima.
    motoData = {
      marca: emn0km.marca ?? null,
      modelo: emn0km.modelo ?? null,
      ano_fabricacao: emn0km.ano_fabricacao ?? null,
      ano_modelo: emn0km.ano_modelo ?? null,
      cilindrada: emn0km.cilindrada ?? null,
      cor: emn0km.cor ?? null,
      placa: emn0km.placa ?? null,
      chassi: emn0km.chassi ?? null,
      renavam: emn0km.renavam ?? null,
      km: null,
      custo_aquisicao: emn0km.valor_custo != null
        ? Number(emn0km.valor_custo)
        : (emn0km.valor != null ? Number(emn0km.valor) : null),
      ncm: emn0km.ncm ?? null,
      numero_nf_entrada: emn0km.numero_nf_entrada ?? null,
      zero_km: true,
      potencia_motor: emn0km.potencia_motor ?? null,
      peso_liquido: emn0km.peso_liquido ?? null,
      peso_bruto: emn0km.peso_bruto ?? null,
      numero_motor: emn0km.numero_motor ?? null,
      codigo_cor_fabricante: emn0km.codigo_cor_fabricante ?? null,
      codigo_cor_denatran: emn0km.codigo_cor_denatran ?? null,
      codigo_marca_modelo_denatran: emn0km.codigo_marca_modelo_denatran ?? null,
      tipo_operacao: emn0km.tipo_operacao ?? null,
      condicao_veiculo: emn0km.condicao_veiculo ?? null,
      tipo_combustivel: emn0km.tipo_combustivel ?? null,
      especie_veiculo: emn0km.especie_veiculo ?? null,
      tipo_veiculo: emn0km.tipo_veiculo ?? null,
      codigo_vin: emn0km.codigo_vin ?? null,
      restricao_veiculo: emn0km.restricao_veiculo ?? null,
      tipo_pintura: emn0km.tipo_pintura ?? null,
      icms_st_bc_retido: emn0km.icms_st_bc_retido ?? null,
      icms_st_valor_substituto: emn0km.icms_st_valor_substituto ?? null,
      icms_st_valor_retido: emn0km.icms_st_valor_retido ?? null,
    };
  } else if (ehVenda) {
    const mn = estoqueMoto?.moto_nova ?? null;
    const eh0km = !!estoqueMoto?.moto_nova_id && !!mn;
    const mSrc = eh0km ? mn : (estoqueMoto?.avaliacao ?? {});
    motoData = {
      marca: mSrc.marca ?? null,
      modelo: mSrc.modelo ?? null,
      ano_fabricacao: mSrc.ano_fabricacao ?? null,
      ano_modelo: mSrc.ano_modelo ?? null,
      cilindrada: mSrc.cilindrada ?? null,
      cor: mSrc.cor ?? null,
      placa: mSrc.placa ?? null,
      chassi: mSrc.chassi ?? null,
      renavam: mSrc.renavam ?? null,
      km: eh0km ? null : (mSrc.km ?? null),
      // Custo de aquisição da moto seminova — base da margem de PIS/COFINS na
      // revenda de usado (Lei 9.716/98). Prioriza o valor da NF-e de ENTRADA
      // (documento fiscal da compra); cai no valor de fechamento interno quando
      // a NF de entrada foi emitida fora do sistema e não foi registrada.
      custo_aquisicao: eh0km
        ? null
        : (mSrc.valor_nf_entrada != null
            ? Number(mSrc.valor_nf_entrada)
            : (mSrc.valor_fechamento != null ? Number(mSrc.valor_fechamento) : null)),
      ncm: eh0km ? (mn.ncm ?? null) : null,
      // Nº da NF de entrada (fornecedor/fábrica) — só existe pra moto 0km,
      // cadastrado direto no estoque_motos_novas (numero_nf_entrada).
      numero_nf_entrada: eh0km ? (mn.numero_nf_entrada ?? null) : null,
      // Grupo estruturado veicProd (veículo novo) — só 0km. Specs de potência/
      // peso/nº do motor/códigos DENATRAN cadastradas por unidade no estoque 0km
      // (na maioria vindas da NF de entrada da fábrica).
      zero_km: eh0km,
      potencia_motor: eh0km ? ((mn as any).potencia_motor ?? null) : null,
      peso_liquido: eh0km ? ((mn as any).peso_liquido ?? null) : null,
      peso_bruto: eh0km ? ((mn as any).peso_bruto ?? null) : null,
      numero_motor: eh0km ? ((mn as any).numero_motor ?? null) : null,
      codigo_cor_fabricante: eh0km ? ((mn as any).codigo_cor_fabricante ?? null) : null,
      codigo_cor_denatran: eh0km ? ((mn as any).codigo_cor_denatran ?? null) : null,
      codigo_marca_modelo_denatran: eh0km ? ((mn as any).codigo_marca_modelo_denatran ?? null) : null,
      tipo_operacao: eh0km ? ((mn as any).tipo_operacao ?? null) : null,
      condicao_veiculo: eh0km ? ((mn as any).condicao_veiculo ?? null) : null,
      tipo_combustivel: eh0km ? ((mn as any).tipo_combustivel ?? null) : null,
      especie_veiculo: eh0km ? ((mn as any).especie_veiculo ?? null) : null,
      tipo_veiculo: eh0km ? ((mn as any).tipo_veiculo ?? null) : null,
      codigo_vin: eh0km ? ((mn as any).codigo_vin ?? null) : null,
      restricao_veiculo: eh0km ? ((mn as any).restricao_veiculo ?? null) : null,
      tipo_pintura: eh0km ? ((mn as any).tipo_pintura ?? null) : null,
      // ICMS-ST retido anteriormente (grupo <ICMS60>) — transcrito da NF de
      // entrada; sem isso o payload calcula um valor aproximado sobre a venda.
      icms_st_bc_retido: eh0km ? ((mn as any).icms_st_bc_retido ?? null) : null,
      icms_st_valor_substituto: eh0km ? ((mn as any).icms_st_valor_substituto ?? null) : null,
      icms_st_valor_retido: eh0km ? ((mn as any).icms_st_valor_retido ?? null) : null,
    };
  } else {
    motoData = {
      marca: av.marca,
      modelo: av.modelo,
      ano_fabricacao: av.ano_fabricacao,
      ano_modelo: av.ano_modelo,
      cilindrada: av.cilindrada,
      cor: av.cor,
      placa: av.placa,
      chassi: av.chassi,
      renavam: av.renavam,
      km: av.km ?? null,
    };
  }

  // Devolução simbólica: referencia a chave de acesso da NF-e de entrada em
  // consignação (grupo NFref/refNFe — SEFAZ rejeita devolução sem isso).
  let notaReferenciada: string | null = null;
  if (tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf') {
    const { data: nfConsignacao } = await admin
      .from('nfe_entradas').select('chave_nfe')
      .eq('avaliacao_id', avaliacaoId).eq('operacao', 'consignacao').eq('status', 'processada')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    notaReferenciada = (nfConsignacao as any)?.chave_nfe ?? null;
  } else if (tipo === 'transferencia_entrada' || tipo === 'transferencia_entrada_0km') {
    // Entrada referencia a chave da própria NF de saída da transferência
    // (grupo NFref) — mesmo padrão da devolução simbólica de consignação.
    notaReferenciada = saidaChaveParaEntrada;
  } else if (tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_venda_0km'
    || tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km') {
    // Devolução pós-24h referencia a NF-e original (mesmo grupo NFref).
    notaReferenciada = devolucaoOrigemNf?.chave_nfe ?? null;
  }

  const payload = montarPayloadNfeCompra({
    natureza: {
      descricao: natureza.descricao,
      tipo: natureza.tipo,
      // Fallback de cabeçalho — a resolução efetiva (regra de ICMS > regra de IPI >
      // este valor) acontece em montarPayloadNfeCompra, usando o tipo_atendimento
      // já aplicado na escolha da própria regra (ver regraDe() acima).
      indicador_presenca: natureza.indicador_presenca ?? null,
      consumidor_final: !!natureza.consumidor_final,
      operacao_devolucao: !!natureza.operacao_devolucao,
      informacoes_complementares: natureza.informacoes_complementares ?? null,
      informacoes_adicionais_fisco: natureza.informacoes_adicionais_fisco ?? null,
    },
    empresa: {
      cnpj: empresa.cnpj, regime_tributario: empresa.regime_tributario, uf: empresa.uf,
      logradouro: empresa.logradouro, numero: empresa.numero, complemento: empresa.complemento, bairro: empresa.bairro,
      cidade: empresa.cidade, cep: empresa.cep, codigo_municipio_ibge: empresa.codigo_municipio_ibge,
    },
    retiradaPresencial,
    entregaNaLoja,
    fornecedor: {
      nome: fornecedor.nome_razao_social,
      cpf_cnpj: fornecedor.cpf_cnpj,
      tipo_pessoa: fornecedor.tipo_pessoa,
      contribuinte_icms: fornecedor.contribuinte_icms ?? null,
      inscricao_estadual: fornecedor.inscricao_estadual ?? null,
      isento_inscricao_estadual: fornecedor.isento_inscricao_estadual ?? null,
      telefone: fornecedor.telefone || fornecedor.telefone_comercial || null,
      cep: end.cep ?? null,
      logradouro: end.logradouro ?? null,
      numero: end.numero ?? null,
      complemento: end.complemento ?? null,
      bairro: end.bairro ?? null,
      cidade: end.cidade ?? null,
      codigo_municipio_ibge: (end as any).codigo_municipio_ibge ?? null,
      uf: end.uf ?? null,
      rg: fornecedor.rg ?? null,
    },
    moto: motoData,
    valor,
    regraIcms: regraIcms!,
    regraPis: regraPis!,
    regraCofins: regraCofins!,
    regraIpi: regraIpi,
    regraIbsCbs: regraIbsCbs,
    observacoes: typeof body.observacoes === 'string' ? body.observacoes : null,
    vendedorNome,
    formasPagamentoTexto,
    trocaInfoCpl,
    formasPagamento: formasPagamentoEstrut,
    // Venda de moto seminova = bem móvel usado: liga indBemMovelUsado + base de
    // PIS/COFINS pela margem (venda − custo de aquisição).
    bemMovelUsado: tipo === 'venda_seminova',
    notaReferenciada,
    icmsOrigem: icmsOrigemMoto,
    // Sem movimentação financeira real — devolução simbólica e transferência
    // pra MMATOS são as duas "saídas" sem pagamento de verdade do cliente.
    // Devolução da transferência de consignada (5918/6918) também: SEFAZ exige "Sem Pagamento" [871].
    semPagamentoReal: tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf' || tipo === 'transferencia'
      || tipo === 'devolucao_compra' || tipo === 'devolucao_venda_seminova' || tipo === 'devolucao_venda_0km'
      || tipo === 'devolucao_transferencia' || tipo === 'devolucao_transferencia_0km',
  });

  // FKs da nfe_entradas conforme a operacao.
  const nfeFks: Record<string, unknown> = ehPor0km
    ? { avaliacao_id: null, atendimento_id: null, estoque_moto_id: null, estoque_moto_nova_id: estoqueMotoNovaIdBody }
    : ehVenda
    ? {
        avaliacao_id: null,
        atendimento_id: atendimentoId,
        estoque_moto_id: ehVenda0km ? null : (estoqueMoto?.id ?? null),
        estoque_moto_nova_id: ehVenda0km ? (estoqueMoto?.id ?? null) : null,
      }
    : { avaliacao_id: avaliacaoId };

  const dataEmissao = new Date().toISOString();
  const observacoesNf = typeof body.observacoes === 'string' && body.observacoes.trim()
    ? body.observacoes.trim().toUpperCase()
    : null;
  const r = await emitirNfe(base, token, refEmissao, payload);
  let focusBody = r.body;
  let fStatus = focusBody.status as string | undefined;
  let aceito = r.httpStatus === 200 || r.httpStatus === 201 || r.httpStatus === 202;
  const atualizaExistente = !!nfeExistente && !precisaLinhaNova;

  // A Focus e idempotente por `ref`: reemitir sobre um ref que ja tem nota
  // autorizada nao reprocessa, devolve um erro generico ("A nota fiscal ja foi
  // autorizada") em vez do status da nota. Isso acontece quando uma tentativa
  // anterior demorou/expirou do lado do client mas terminou de autorizar na
  // Focus/SEFAZ — a nota EXISTE de verdade. Tratar como falha aqui prende o
  // usuario num loop de "Tentar novamente" que nunca funciona (o ref sempre vai
  // bater no mesmo "ja autorizada"); em vez disso, consulta o ref pra recuperar
  // os dados reais (numero/serie/chave/DANFE) e segue como se tivesse autorizado.
  if (!aceito && fStatus !== 'processando_autorizacao' && fStatus !== 'autorizado' && !focusBody.mensagem_sefaz) {
    // mensagemErroFocus cobre as 3 formas que a Focus usa pra devolver texto de
    // erro (body.mensagem, body.erros[], body.raw) — testar contra ela, nao só
    // contra body.mensagem, pra nao deixar passar essa mesma mensagem vindo por
    // um formato diferente.
    if (/autorizad/i.test(mensagemErroFocus(focusBody))) {
      const consulta = await consultarNfe(base, token, refEmissao);
      if (consulta.body.status) {
        focusBody = consulta.body;
        fStatus = focusBody.status as string | undefined;
        aceito = true;
      }
    }
  }

  if (!aceito && fStatus !== 'processando_autorizacao' && fStatus !== 'autorizado') {
    // Persiste o erro para a tela mostrar "Tentar novamente".
    const errMsg = mensagemErroFocus(focusBody);
    const linhaErro = {
      empresa_id: empresaId,
      ...nfeFks,
      // fornecedorIdAlvo já é o destinatário real resolvido acima (cliente do
      // atendimento p/ compra/venda, empresa de origem/destino p/ transferência).
      fornecedor_id: fornecedorIdAlvo,
      natureza_operacao_id: natureza.id,
      ref_externa: refEmissao,
      ambiente,
      operacao: tipo,
      valor_total: valor,
      departamento,
      observacoes: observacoesNf,
      status: 'erro',
      focus_status: fStatus ?? `http_${r.httpStatus}`,
      erro_mensagem: errMsg,
      ...((tipo === 'transferencia_entrada' || tipo === 'transferencia_entrada_0km') ? { transferencia_par_id: saidaNfIdParaEntrada } : {}),
      ...((ehTransferenciaEstoque || ehTransferenciaEstoque0km || compraDestinoLojaId || consigDestinoLojaId || ((tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf') && destinoLojaIdBody)) ? { transferencia_destino_loja_id: destinoLojaIdBody || compraDestinoLojaId || consigDestinoLojaId || null } : {}),
    };
    if (atualizaExistente) {
      await admin.from('nfe_entradas').update(linhaErro).eq('id', nfeExistente.id);
    } else {
      await admin.from('nfe_entradas').insert(linhaErro);
    }
    return jsonResponse({ error: errMsg }, 422);
  }

  const autorizado = fStatus === 'autorizado';
  const linha: Record<string, unknown> = {
    empresa_id: empresaId,
    ...nfeFks,
    fornecedor_id: fornecedorIdAlvo,
    natureza_operacao_id: natureza.id,
    ref_externa: refEmissao,
    ambiente,
    operacao: tipo,
    valor_total: valor,
    departamento,
    ...((tipo === 'transferencia_entrada' || tipo === 'transferencia_entrada_0km') ? { transferencia_par_id: saidaNfIdParaEntrada } : {}),
    ...((ehTransferenciaEstoque || ehTransferenciaEstoque0km || compraDestinoLojaId || consigDestinoLojaId || ((tipo === 'devolucao_consignacao' || tipo === 'devolucao_consignacao_transf') && destinoLojaIdBody)) ? { transferencia_destino_loja_id: destinoLojaIdBody || compraDestinoLojaId || consigDestinoLojaId || null } : {}),
    observacoes: observacoesNf,
    data_emissao: dataEmissao,
    data_entrada: dataEmissao,
    focus_status: fStatus ?? 'processando_autorizacao',
    status: autorizado ? 'processada' : 'processando_itens',
    erro_mensagem: null,
    numero: (focusBody.numero as string) ?? null,
    serie: (focusBody.serie as string) ?? null,
    // Só dígitos — proteção extra (ver achado 2026-10-01 acima): mesmo que a
    // Focus devolva com algum prefixo, nunca grava a chave suja (ela é usada
    // depois como NFref de outra NF, que a SEFAZ rejeita se não bater 44 dígitos).
    chave_nfe: focusBody.chave_nfe ? String(focusBody.chave_nfe).replace(/\D/g, '') || null : null,
    caminho_danfe: focusBody.caminho_danfe ? `${base}${focusBody.caminho_danfe}` : null,
    xml_raw: focusBody.caminho_xml_nota_fiscal ? `${base}${focusBody.caminho_xml_nota_fiscal}` : null,
  };

  let nfeRow;
  if (atualizaExistente) {
    const { data, error } = await admin.from('nfe_entradas').update(linha).eq('id', nfeExistente.id).select('*').maybeSingle();
    if (error) return jsonResponse({ error: `Falha ao gravar a NF-e (nota autorizada na Focus mas não persistida): ${error.message}` }, 500);
    nfeRow = data;
  } else {
    const { data, error } = await admin.from('nfe_entradas').insert(linha).select('*').maybeSingle();
    if (error) return jsonResponse({ error: `Falha ao gravar a NF-e (nota autorizada na Focus mas não persistida): ${error.message}` }, 500);
    nfeRow = data;
  }

  if (nfeRow?.id) {
    await admin.from('nfe_itens').insert({
      nfe_id: nfeRow.id,
      descricao_nf: (payload.items as Array<Record<string, unknown>>)[0].descricao as string,
      ncm: (payload.items as Array<Record<string, unknown>>)[0].codigo_ncm as string,
      cfop: (payload.items as Array<Record<string, unknown>>)[0].cfop as string,
      cst: String((payload.items as Array<Record<string, unknown>>)[0].icms_situacao_tributaria ?? ''),
      unidade: 'UN',
      quantidade: 1,
      valor_unitario: valor,
      valor_total_item: valor,
      departamento,
    });
  }

  // Só produção autorizada tem efeito no sistema (compromissos, status/etapa,
  // histórico, NPS). Homologação persiste a linha e não dispara mais nada.
  if (autorizado && ambiente === 'producao') {
    // A NF de produção autorizada apaga as NF de homologação (e tentativas de
    // produção com erro) da mesma entidade + relacionamentos.
    await limparNfeHomologacao(admin, cfg, entityId, nfeRow.id, tipo);
    await registrarPosAutorizacao(admin, cfg, {
      entityId,
      operacao: tipo,
      dataEmissao,
      numero: (focusBody.numero as string) ?? null,
      serie: (focusBody.serie as string) ?? null,
      callerId: caller.id,
      callerName,
    });
    if (OPERACOES_SAIDA_TRANSFERENCIA.has(tipo)) {
      await gerarCompromissosTransferenciaEntreEmpresas(admin, nfeRow.id, caller.id);
    }
    if (OPERACOES_ENTRADA_TRANSFERENCIA.has(tipo)) {
      await quitarCompromissosTransferenciaNaEntrada(admin, nfeRow.id);
    }
    if (tipo === 'venda_seminova' || tipo === 'venda_0km') {
      await reconciliarTrocaAposNfVenda(admin, entityId, Number(nfeRow.valor_total ?? 0), String(dataEmissao).slice(0, 10));
    }
    // Efeito de negócio da transferência de estoque: só a ENTRADA (empresa de
    // destino) autorizada em produção reatribui a moto pra loja de destino —
    // a saída sozinha não move nada (a moto continua "fisicamente" da origem
    // até o destino confirmar o recebimento com a própria NF-e dela).
    if (tipo === 'transferencia_entrada' && destinoLojaIdBody) {
      await admin.from('estoque_motos').update({ loja_id: destinoLojaIdBody }).eq('avaliacao_id', avaliacaoId);
    }
    // Nova consignação da transferência de consignada: a moto passa para a loja de destino
    // (continua consignada, agora com a empresa de destino).
    if (tipo === 'consignacao' && consigDestinoLojaId) {
      await admin.from('estoque_motos').update({ loja_id: consigDestinoLojaId }).eq('avaliacao_id', avaliacaoId);
    }
    // Compra da transferência de moto consignada: mesmo efeito da entrada, e a
    // moto passa a ser estoque próprio ('convertida', ver tipoAquisicao.ts).
    if (tipo === 'compra' && compraDestinoLojaId) {
      await admin.from('estoque_motos').update({ loja_id: compraDestinoLojaId }).eq('avaliacao_id', avaliacaoId);
      await admin.from('avaliacoes').update({ tipo_aquisicao: 'convertida' }).eq('id', avaliacaoId);
    }
    if (tipo === 'transferencia_entrada_0km' && destinoLojaIdBody) {
      await admin.from('estoque_motos_novas')
        .update({ loja_id: destinoLojaIdBody, empresa_id: destinoEmpresaIdTransf })
        .eq('id', entityId);
    }
    // Remessa em demonstração (x912): a empresa continua sendo a que enviou.
    if (tipo === 'transferencia_entrada') await recalcularDemonstracao(admin, false, avaliacaoId);
    if (tipo === 'transferencia_entrada_0km') await recalcularDemonstracao(admin, true, entityId);
    // Efeitos de negócio da devolução — mesma função no caminho da consulta
    // (autorização assíncrona), ver aplicarEfeitosDevolucao.
    if (TIPOS_DEVOLUCAO_COM_EFEITO.has(tipo)) {
      parcelasPagasDevolucao = await aplicarEfeitosDevolucao(admin, {
        tipo, entityId, avaliacaoId, atendimentoId, estoqueMoto,
        origemNf: devolucaoOrigemNf, callerId: caller.id, callerName,
      });
    }
  }

  return jsonResponse({
    nfe: nfeRow,
    ...(parcelasPagasDevolucao
      ? { aviso: `Compromisso cancelado. ${parcelasPagasDevolucao} parcela(s) já paga(s) não foram estornadas — acerto manual.` }
      : {}),
  }, 200);
});
