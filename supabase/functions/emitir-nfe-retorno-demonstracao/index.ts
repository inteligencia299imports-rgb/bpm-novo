// deno-lint-ignore-file no-explicit-any
// Retorno de moto em demonstração (pedido do usuário, 2026-12-09).
//
// A moto foi para a loja de destino por remessa em demonstração (x912), mas continua sendo da
// empresa que enviou (estoque_*.demonstracao_empresa_id). Não há transferência definitiva: quem
// vende ao cliente final é a dona. Antes da venda, duas NF-e em sequência, pelo valor da remessa:
//   1. a empresa da loja de destino emite o retorno da demonstração (5913/6913) para a dona,
//      referenciando a NF-e da remessa;
//   2. a dona emite a entrada do retorno (1913/2913), referenciando a NF-e do passo 1.
// Com o passo 2 autorizado em produção, grava demonstracao_retorno_nfe_id e a NF-e de venda
// (emitir-nfe-compra) passa a sair pelo CNPJ da dona. A moto continua na loja de destino.
//
// Mesmo motor fiscal, montagem de payload e cliente Focus do emitir-nfe-compra, no molde do
// emitir-nfe-regularizacao. As naturezas 913 seguem inativas no SisFin (montadas pelo id),
// para não entrarem nos fluxos normais.
//
// Corpo: { acao: 'emitir' | 'consultar' | 'cancelar', passo: 1 | 2, ambiente: 'homologacao' | 'producao',
//          fonte: '0km' | 'seminova', estoque_id: string, justificativa?: string }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cancelarNfe, consultarNfe, emitirNfe, focusBaseUrl, mensagemErroFocus, type FocusAmbiente } from '../emitir-nfe-compra/focus.ts';
import { montarPayloadNfeCompra, type RegraFiscal } from '../emitir-nfe-compra/payload.ts';
import { comoRegrasPorImposto, escolherRegra, montarCenario, natOpDe, type OperacaoCarregada } from '../_shared/regras-fiscais.ts';

const BPM_PROJETO_ID = 'd007a2c2-7576-4a60-ba1b-c506a9c4fcac';
const PERFIS = ['master', 'administrativo', 'gerente'];
const OPERACAO = { 1: 'retorno_demonstracao_saida', 2: 'retorno_demonstracao_entrada' } as const;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const nomeCat = (v: any): string | null => (v && typeof v === 'object' ? (v.nome ?? null) : (v ?? null));

function statusDe(focusStatus: string | undefined): string {
  if (focusStatus === 'autorizado') return 'processada';
  if (focusStatus === 'cancelado') return 'cancelada';
  if (focusStatus === 'processando_autorizacao' || focusStatus === 'processando_cancelamento') return 'processando_itens';
  return 'erro';
}

interface Contexto {
  eh0km: boolean;
  estoque: any;           // linha de estoque_motos / estoque_motos_novas
  fkCol: 'estoque_moto_nova_id' | 'avaliacao_id';
  fkVal: string;
  dona: string;           // empresa que enviou (dona fiscal)
  portadora: string;      // empresa da loja onde a moto está
  remessa: any;           // NF-e da remessa em demonstração (saída da dona, produção)
}

/** Moto, empresas e remessa original. */
async function carregarContexto(admin: any, fonte: string, estoqueId: string): Promise<Contexto | { erro: string }> {
  const eh0km = fonte === '0km';
  const { data: estoque } = eh0km
    ? await admin.from('estoque_motos_novas').select('*, marca:marca_id(nome), modelo:modelo_id(nome)').eq('id', estoqueId).maybeSingle()
    : await admin.from('estoque_motos').select(
      '*, avaliacao:avaliacao_id(id, marca:marca_id(nome), modelo:modelo_id(nome), ano_fabricacao, ano_modelo, cilindrada, cor, placa, chassi, renavam, km, valor_nf_entrada, valor_fechamento)',
    ).eq('id', estoqueId).maybeSingle();
  if (!estoque) return { erro: 'Moto não encontrada no estoque.' };
  if (!estoque.demonstracao_empresa_id) return { erro: 'Esta moto não está em demonstração.' };
  const fkCol = eh0km ? 'estoque_moto_nova_id' : 'avaliacao_id';
  const fkVal = eh0km ? estoque.id : estoque.avaliacao_id;
  if (!fkVal) return { erro: 'Moto sem avaliação vinculada.' };
  const { data: loja } = await admin.from('loja_empresas').select('empresa_id').eq('id', estoque.loja_id).maybeSingle();
  if (!loja?.empresa_id) return { erro: 'Loja atual da moto sem empresa vinculada.' };
  if (loja.empresa_id === estoque.demonstracao_empresa_id) return { erro: 'A moto já está numa loja da empresa dona.' };
  const { data: remessa } = await admin.from('nfe_entradas').select('id, numero, serie, chave_nfe, valor_total, created_at')
    .eq(fkCol, fkVal).eq('operacao', eh0km ? 'transferencia_saida_0km' : 'transferencia_saida')
    .eq('empresa_id', estoque.demonstracao_empresa_id).eq('status', 'processada').eq('ambiente', 'producao')
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!remessa || soDigitos(remessa.chave_nfe).length !== 44) return { erro: 'NF-e da remessa em demonstração (produção) não encontrada.' };
  return { eh0km, estoque, fkCol, fkVal, dona: estoque.demonstracao_empresa_id, portadora: loja.empresa_id, remessa };
}

/** Última NF-e do passo no ambiente (posterior à remessa). */
async function ultimaDoPasso(admin: any, ctx: Contexto, passo: 1 | 2, ambiente: FocusAmbiente) {
  const { data } = await admin.from('nfe_entradas').select('*')
    .eq(ctx.fkCol, ctx.fkVal).eq('operacao', OPERACAO[passo]).eq('ambiente', ambiente)
    .gt('created_at', ctx.remessa.created_at)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data as any;
}

async function tokenFocus(admin: any, empresaId: string, ambiente: FocusAmbiente): Promise<string | null> {
  const { data } = await admin.from('empresas_focus_config')
    .select('token_homologacao, token_producao, habilitado').eq('empresa_id', empresaId).maybeSingle();
  if (!data?.habilitado) return null;
  return (ambiente === 'producao' ? data.token_producao : data.token_homologacao) ?? null;
}

/** Origem do ICMS da 0km: a da NF-e de entrada da fábrica (a mais antiga com XML). Usada = 0. */
async function origemIcms(admin: any, ctx: Contexto): Promise<number> {
  if (!ctx.eh0km) return 0;
  const chassi = String(ctx.estoque.chassi ?? '').toUpperCase();
  const { data } = await admin.from('nfe_entradas').select('xml_raw').eq('estoque_moto_nova_id', ctx.estoque.id)
    .like('xml_raw', '<%').order('data_emissao', { ascending: true }).limit(1);
  const xml: string = (data ?? [])[0]?.xml_raw ?? '';
  const dets = xml.split(/<det\b/).slice(1);
  const det = dets.find((d) => chassi && d.toUpperCase().includes(`<CHASSI>${chassi}</CHASSI>`)) || (dets.length === 1 ? dets[0] : null);
  const orig = det?.match(/<orig>(\d)<\/orig>/)?.[1];
  return orig != null ? Number(orig) : 0;
}

/**
 * Natureza 913 do passo e se ela já foi usada em produção. Operação nunca realizada (natureza
 * sem NF-e autorizada em produção) exige a NF-e do passo autorizada antes em homologação, para
 * validar com o contador (pedido do usuário, 2026-12-09).
 */
async function naturezaDoPasso(admin: any, ctx: Contexto, passo: 1 | 2) {
  const emitente = passo === 1 ? ctx.portadora : ctx.dona;
  const contraparte = passo === 1 ? ctx.dona : ctx.portadora;
  const [{ data: e1 }, { data: e2 }] = await Promise.all([
    admin.from('empresas').select('uf').eq('id', emitente).maybeSingle(),
    admin.from('empresas').select('uf').eq('id', contraparte).maybeSingle(),
  ]);
  const interna = String(e1?.uf ?? '').toUpperCase() === String(e2?.uf ?? '').toUpperCase();
  const cfop = passo === 1 ? (interna ? '5913' : '6913') : (interna ? '1913' : '2913');
  const { data: nat } = await admin.from('naturezas_operacao').select('id')
    .eq('empresa_id', emitente).eq('cfop', cfop).order('variacao', { ascending: true }).limit(1).maybeSingle();
  if (!nat) return { cfop, validadaEmProducao: false };
  const { data: usada } = await admin.from('nfe_entradas').select('id')
    .eq('natureza_operacao_id', nat.id).eq('ambiente', 'producao').eq('status', 'processada').limit(1).maybeSingle();
  return { cfop, validadaEmProducao: !!usada };
}

/** Monta o payload do passo (sem enviar). */
async function montar(admin: any, ctx: Contexto, passo: 1 | 2, ambiente: FocusAmbiente) {
  const emitente = passo === 1 ? ctx.portadora : ctx.dona;
  const contraparte = passo === 1 ? ctx.dona : ctx.portadora;

  // NF-e referenciada: a remessa (passo 1) ou o retorno do passo 1 no mesmo ambiente (passo 2).
  let ref: { id: string; numero: string | null; chave: string };
  if (passo === 1) {
    ref = { id: ctx.remessa.id, numero: ctx.remessa.numero, chave: soDigitos(ctx.remessa.chave_nfe) };
  } else {
    const ant = await ultimaDoPasso(admin, ctx, 1, ambiente);
    if (ant?.status !== 'processada' || soDigitos(ant?.chave_nfe).length !== 44) {
      return { erro: `Emita antes o retorno (passo 1) em ${ambiente}.` };
    }
    ref = { id: ant.id, numero: ant.numero, chave: soDigitos(ant.chave_nfe) };
  }

  const [{ data: empresa }, { data: outra }] = await Promise.all([
    admin.from('empresas').select('id, nome, cnpj, razao_social, regime_tributario, uf, logradouro, numero, complemento, bairro, cidade, cep, codigo_municipio_ibge').eq('id', emitente).maybeSingle(),
    admin.from('empresas').select('id, nome, cnpj, razao_social, uf').eq('id', contraparte).maybeSingle(),
  ]);
  if (!empresa || !outra) return { erro: 'Empresa emitente/contraparte não encontrada.' };
  const interna = String(empresa.uf ?? '').toUpperCase() === String(outra.uf ?? '').toUpperCase();
  const cfop = passo === 1 ? (interna ? '5913' : '6913') : (interna ? '1913' : '2913');
  const { data: nat } = await admin.from('naturezas_operacao')
    .select('id, empresa_id, cfop, variacao, operacao, descricao, natop, tipo, regime_tributario, indicador_presenca, faturada, consumidor_final, operacao_devolucao, informacoes_complementares, informacoes_adicionais_fisco')
    .eq('empresa_id', emitente).eq('cfop', cfop).order('variacao', { ascending: true }).limit(1).maybeSingle();
  if (!nat) return { erro: `Natureza ${cfop} não cadastrada para a ${empresa.nome}.` };

  // Destinatário = a outra empresa, pelo cadastro dela em clientes_fornecedores (endereço fiscal).
  const { data: forn } = await admin.from('clientes_fornecedores')
    .select('id, cpf_cnpj, tipo_pessoa, telefone, telefone_comercial, contribuinte_icms, inscricao_estadual, isento_inscricao_estadual, clientes_fornecedores_enderecos(*)')
    .eq('cpf_cnpj', soDigitos(outra.cnpj)).order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (!forn) return { erro: `${outra.nome} não cadastrada como cliente/fornecedor.` };
  const ends = (forn.clientes_fornecedores_enderecos ?? []) as any[];
  const end = ends.find((e) => e.tipo === 'fiscal') || ends[0] || {};
  const ufDestino = String(end.uf ?? outra.uf ?? '').trim().toUpperCase();

  const [{ data: regras }, { data: ufs }, { data: excecoes }] = await Promise.all([
    admin.from('naturezas_operacao_regras_fiscais').select('*').eq('natureza_operacao_id', nat.id).eq('ativo', true).order('ordem'),
    admin.from('icms_uf').select('uf, aliquota_interna, aliquota_fcp'),
    admin.from('icms_uf_ncm').select('uf, ncm, bem_usado, aliquota_interna, aliquota_fcp, mva, reducao_base_calculo, codigo_beneficio_fiscal'),
  ]);
  const op: OperacaoCarregada = {
    operacao: 'retorno_demonstracao',
    cfops: [String(nat.cfop)],
    ufEmitente: String(empresa.uf ?? '').toUpperCase(),
    naturezas: [nat],
    regras: (regras ?? []) as any,
    icmsUf: Object.fromEntries(((ufs ?? []) as any[]).map((u) => [u.uf, { ...u, aliquota_interna: Number(u.aliquota_interna), aliquota_fcp: Number(u.aliquota_fcp) }])),
    excecoes: (excecoes ?? []) as any,
  };
  const icmsOrigem = await origemIcms(admin, ctx);
  const itemFiscal = { ufDestino, ncm: '8711', icmsOrigem, bemUsado: null };
  const escolhida = escolherRegra(op, itemFiscal);
  if (!escolhida) return { erro: `Regra fiscal da natureza ${cfop} da ${empresa.nome} não cadastrada para a UF ${ufDestino}.` };
  const linhas = comoRegrasPorImposto(op, escolhida, itemFiscal);
  const regraIcms = linhas.icms as unknown as RegraFiscal | null;
  if (String(regraIcms?.cfop) !== cfop) return { erro: `CFOP da regra (${regraIcms?.cfop}) diferente do esperado (${cfop}).` };
  if (!linhas.pis || !linhas.cofins || !linhas.ibscbs) return { erro: `Regra da natureza ${cfop} incompleta (PIS/COFINS/IBS-CBS).` };

  const cenario = montarCenario({
    regimeEmitente: empresa.regime_tributario,
    ufEmitente: empresa.uf,
    ufDestinatario: ufDestino,
    destinatario: { contribuinteIcms: forn.contribuinte_icms === true, inscricaoEstadual: forn.inscricao_estadual },
  });
  if (cenario.consumidorFinal !== 0) return { erro: `${outra.nome} saiu como consumidor final (sem IE/contribuinte no cadastro).` };

  const m = ctx.estoque;
  const av = m.avaliacao ?? {};
  const valor = Number(ctx.remessa.valor_total) || 0;
  if (valor <= 0) return { erro: 'Valor da remessa em demonstração não encontrado.' };
  const observacoes = passo === 1
    ? `RETORNO DA MOTO RECEBIDA EM DEMONSTRACAO PELA NF-E ${ctx.remessa.numero ?? '?'} SERIE ${ctx.remessa.serie ?? '?'}`
    : `ENTRADA DO RETORNO DE DEMONSTRACAO (NF-E ${ref.numero ?? '?'} DA REMETENTE) REF. A NF-E ${ctx.remessa.numero ?? '?'} SERIE ${ctx.remessa.serie ?? '?'}`;

  const payload = montarPayloadNfeCompra({
    natureza: {
      descricao: natOpDe(escolhida),
      tipo: nat.tipo,
      indicador_presenca: nat.indicador_presenca ?? null,
      consumidor_final: false,
      operacao_devolucao: false,
      informacoes_complementares: nat.informacoes_complementares ?? null,
      informacoes_adicionais_fisco: nat.informacoes_adicionais_fisco ?? null,
    },
    empresa: {
      cnpj: empresa.cnpj, regime_tributario: empresa.regime_tributario, uf: empresa.uf,
      logradouro: empresa.logradouro, numero: empresa.numero, complemento: empresa.complemento, bairro: empresa.bairro,
      cidade: empresa.cidade, cep: empresa.cep, codigo_municipio_ibge: empresa.codigo_municipio_ibge,
    },
    fornecedor: {
      nome: String(outra.razao_social ?? outra.nome ?? '').toUpperCase(),
      cpf_cnpj: forn.cpf_cnpj,
      tipo_pessoa: forn.tipo_pessoa,
      contribuinte_icms: forn.contribuinte_icms ?? null,
      inscricao_estadual: forn.inscricao_estadual ?? null,
      isento_inscricao_estadual: forn.isento_inscricao_estadual ?? null,
      telefone: forn.telefone || forn.telefone_comercial || null,
      cep: end.cep ?? null,
      logradouro: end.logradouro ?? null,
      numero: end.numero ?? null,
      complemento: end.complemento ?? null,
      bairro: end.bairro ?? null,
      cidade: end.cidade ?? null,
      codigo_municipio_ibge: end.codigo_municipio_ibge ?? null,
      uf: ufDestino || null,
    },
    moto: ctx.eh0km
      ? {
        marca: nomeCat(m.marca), modelo: nomeCat(m.modelo),
        ano_fabricacao: m.ano_fabricacao ?? null, ano_modelo: m.ano_modelo ?? null,
        cilindrada: m.cilindrada ?? null, cor: m.cor ?? null, placa: m.placa ?? null,
        chassi: m.chassi ?? null, renavam: m.renavam ?? null, km: null,
        custo_aquisicao: Number(m.valor_custo) || null, ncm: m.ncm ?? null,
        numero_nf_entrada: m.numero_nf_entrada ?? null, zero_km: true,
        potencia_motor: m.potencia_motor ?? null, peso_liquido: m.peso_liquido ?? null, peso_bruto: m.peso_bruto ?? null,
        numero_motor: m.numero_motor ?? null, codigo_cor_fabricante: m.codigo_cor_fabricante ?? null,
        codigo_cor_denatran: m.codigo_cor_denatran ?? null, codigo_marca_modelo_denatran: m.codigo_marca_modelo_denatran ?? null,
        tipo_operacao: m.tipo_operacao ?? null, condicao_veiculo: m.condicao_veiculo ?? null,
        tipo_combustivel: m.tipo_combustivel ?? null, especie_veiculo: m.especie_veiculo ?? null,
        tipo_veiculo: m.tipo_veiculo ?? null, codigo_vin: m.codigo_vin ?? null,
        restricao_veiculo: m.restricao_veiculo ?? null, tipo_pintura: m.tipo_pintura ?? null,
        icms_st_bc_retido: m.icms_st_bc_retido ?? null, icms_st_valor_substituto: m.icms_st_valor_substituto ?? null,
        icms_st_valor_retido: m.icms_st_valor_retido ?? null,
      }
      : {
        marca: nomeCat(av.marca), modelo: nomeCat(av.modelo),
        ano_fabricacao: av.ano_fabricacao ?? null, ano_modelo: av.ano_modelo ?? null,
        cilindrada: av.cilindrada ?? null, cor: av.cor ?? null, placa: av.placa ?? null,
        chassi: av.chassi ?? null, renavam: av.renavam ?? null, km: av.km ?? null,
        custo_aquisicao: av.valor_nf_entrada != null ? Number(av.valor_nf_entrada) : (av.valor_fechamento != null ? Number(av.valor_fechamento) : null),
        ncm: null, numero_nf_entrada: null, zero_km: false,
      } as any,
    valor,
    regraIcms: regraIcms!,
    regraPis: linhas.pis as unknown as RegraFiscal,
    regraCofins: linhas.cofins as unknown as RegraFiscal,
    regraIpi: (linhas.ipi as unknown as RegraFiscal) ?? null,
    regraIbsCbs: linhas.ibscbs as unknown as RegraFiscal,
    observacoes,
    formasPagamento: [],
    bemMovelUsado: false,
    notaReferenciada: ref.chave,
    icmsOrigem,
    retiradaPresencial: false,
    entregaNaLoja: false,
    semPagamentoReal: true,
  });

  return { payload, ref, emitente, valor, fornecedorId: forn.id as string, naturezaId: nat.id as string };
}

/**
 * Efeito da entrada do retorno (passo 2) em produção: libera a venda pela dona. Na 0km a moto
 * volta fiscalmente para a dona (empresa_id, usado pela NF-e de venda e pelo RENAVE).
 * Cancelada: desfaz.
 */
async function aplicarEfeito(admin: any, ctx: Contexto, linha: any) {
  if (linha?.operacao !== OPERACAO[2] || linha?.ambiente !== 'producao') return;
  const tabela = ctx.eh0km ? 'estoque_motos_novas' : 'estoque_motos';
  if (linha.status === 'processada') {
    await admin.from(tabela).update({
      demonstracao_retorno_nfe_id: linha.id,
      ...(ctx.eh0km ? { empresa_id: ctx.dona } : {}),
    }).eq('id', ctx.estoque.id);
  } else if (linha.status === 'cancelada' && ctx.estoque.demonstracao_retorno_nfe_id === linha.id) {
    await admin.from(tabela).update({
      demonstracao_retorno_nfe_id: null,
      ...(ctx.eh0km ? { empresa_id: ctx.portadora } : {}),
    }).eq('id', ctx.estoque.id);
  }
}

/** Consulta a Focus e grava o resultado na linha. */
async function atualizar(admin: any, linha: any, base: string, token: string) {
  const r = await consultarNfe(base, token, linha.ref_externa);
  const fStatus = r.body.status as string | undefined;
  const patch: Record<string, unknown> = { focus_status: fStatus ?? `http_${r.httpStatus}`, status: statusDe(fStatus) };
  if (fStatus === 'autorizado') {
    patch.numero = (r.body.numero as string) ?? linha.numero;
    patch.serie = (r.body.serie as string) ?? linha.serie;
    patch.chave_nfe = soDigitos(r.body.chave_nfe) || linha.chave_nfe;
    patch.caminho_danfe = r.body.caminho_danfe ? `${base}${r.body.caminho_danfe}` : linha.caminho_danfe;
    patch.xml_raw = r.body.caminho_xml_nota_fiscal ? `${base}${r.body.caminho_xml_nota_fiscal}` : linha.xml_raw;
    patch.erro_mensagem = null;
  } else if (fStatus === 'cancelado') {
    patch.erro_mensagem = null;
  } else if (statusDe(fStatus) === 'erro') {
    patch.erro_mensagem = mensagemErroFocus(r.body);
  }
  const { data } = await admin.from('nfe_entradas').update(patch).eq('id', linha.id).select('*').maybeSingle();
  return data ?? { ...linha, ...patch };
}

const resumo = (l: any) => l && ({
  id: l.id, operacao: l.operacao, ambiente: l.ambiente, status: l.status, focus_status: l.focus_status,
  numero: l.numero, serie: l.serie, chave_nfe: l.chave_nfe, caminho_danfe: l.caminho_danfe, erro_mensagem: l.erro_mensagem,
  created_at: l.created_at,
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Missing authorization header' }, 401);

  const admin: any = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user: caller }, error: authError } = await asUser.auth.getUser();
  if (authError || !caller) return json({ error: 'Unauthorized' }, 401);
  const { data: roleData } = await admin.from('user_roles').select('app_role, nome')
    .eq('user_id', caller.id).eq('projeto_id', BPM_PROJETO_ID).eq('ativo', true).maybeSingle();
  if (!roleData) return json({ error: 'Forbidden: usuário sem acesso a este sistema' }, 403);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'JSON inválido.' }, 400); }
  const acao = String(body.acao ?? '');
  const passo = Number(body.passo) as 1 | 2;
  if (passo !== 1 && passo !== 2) return json({ error: 'passo deve ser 1 ou 2.' }, 400);
  if (body.ambiente !== 'producao' && body.ambiente !== 'homologacao') return json({ error: 'ambiente obrigatório.' }, 400);
  const ambiente: FocusAmbiente = body.ambiente;
  if ((acao === 'emitir' || acao === 'cancelar') && !PERFIS.includes(roleData.app_role)) {
    return json({ error: 'Só o administrativo, o gerente ou o master emitem o retorno da demonstração.' }, 403);
  }

  const ctx = await carregarContexto(admin, String(body.fonte ?? ''), String(body.estoque_id ?? ''));
  if ('erro' in ctx) return json({ error: ctx.erro }, 409);
  const emitente = passo === 1 ? ctx.portadora : ctx.dona;
  const base = focusBaseUrl(ambiente);
  const token = await tokenFocus(admin, emitente, ambiente);

  if (acao === 'consultar') {
    const linha = await ultimaDoPasso(admin, ctx, passo, ambiente);
    const exige_homologacao = !(await naturezaDoPasso(admin, ctx, passo)).validadaEmProducao;
    if (!linha) return json({ nfe: null, exige_homologacao });
    // Só consulta a Focus enquanto a SEFAZ processa; autorizada/cancelada/erro já estão gravadas.
    if (!token || !linha.ref_externa || linha.status !== 'processando_itens') return json({ nfe: resumo(linha), exige_homologacao });
    const antes = linha.status;
    const atual = await atualizar(admin, linha, base, token);
    if (atual.status !== antes) await aplicarEfeito(admin, ctx, atual);
    return json({ nfe: resumo(atual), exige_homologacao });
  }

  if (!token) return json({ error: `Focus sem token de ${ambiente} (ou desabilitada) para a empresa emitente.` }, 409);

  if (acao === 'cancelar') {
    const linha = await ultimaDoPasso(admin, ctx, passo, ambiente);
    if (linha?.status !== 'processada') return json({ error: 'Não há NF-e autorizada deste passo para cancelar.' }, 409);
    if (passo === 1) {
      const entrada = await ultimaDoPasso(admin, ctx, 2, ambiente);
      if (entrada?.status === 'processada') return json({ error: 'Cancele antes a entrada do retorno (passo 2).' }, 409);
    }
    if (passo === 2 && ambiente === 'producao') {
      const { data: venda } = await admin.from('nfe_entradas').select('id')
        .eq('operacao', ctx.eh0km ? 'venda_0km' : 'venda_seminova').eq('status', 'processada').eq('ambiente', 'producao')
        .eq('atendimento_id', ctx.estoque.atendimento_venda_id ?? '00000000-0000-0000-0000-000000000000').limit(1).maybeSingle();
      if (venda) return json({ error: 'A moto já tem NF-e de venda autorizada; o retorno não pode ser cancelado.' }, 409);
    }
    const justificativa = String(body.justificativa ?? '').trim();
    if (justificativa.length < 15 || justificativa.length > 255) return json({ error: 'A justificativa deve ter de 15 a 255 caracteres.' }, 400);
    const c = await cancelarNfe(base, token, linha.ref_externa, justificativa);
    if (c.httpStatus >= 400 && c.body.status !== 'cancelado') return json({ error: mensagemErroFocus(c.body) }, 422);
    const atual = await atualizar(admin, linha, base, token);
    await admin.from('nfe_entradas').update({ cancelamento_justificativa: justificativa, cancelada_em: new Date().toISOString() }).eq('id', linha.id);
    await aplicarEfeito(admin, ctx, atual);
    return json({ nfe: resumo(atual) });
  }

  if (acao !== 'emitir') return json({ error: 'acao inválida.' }, 400);

  const existente = await ultimaDoPasso(admin, ctx, passo, ambiente);
  if (existente && (existente.status === 'processada' || existente.status === 'processando_itens')) {
    return json({ error: `Este passo já tem NF-e ${existente.status === 'processada' ? 'autorizada' : 'em processamento'} em ${ambiente}.`, nfe: resumo(existente) }, 409);
  }
  if (ambiente === 'producao') {
    const nat = await naturezaDoPasso(admin, ctx, passo);
    if (!nat.validadaEmProducao) {
      const hom = await ultimaDoPasso(admin, ctx, passo, 'homologacao');
      if (hom?.status !== 'processada') {
        return json({ error: `Operação ${nat.cfop} ainda não realizada em produção: emita antes em homologação e valide com o contador.` }, 409);
      }
    }
  }
  const m = await montar(admin, ctx, passo, ambiente);
  if ('erro' in m) return json({ error: m.erro }, 409);

  const refEmissao = `retorno-demo-p${passo}-${ctx.estoque.id.slice(0, 8)}-${ambiente === 'producao' ? 'prod' : 'hom'}-${Date.now()}`;
  const r = await emitirNfe(base, token, refEmissao, m.payload);
  const fStatus = r.body.status as string | undefined;
  const aceito = r.httpStatus >= 200 && r.httpStatus < 300;
  const agora = new Date().toISOString();
  const { data: linha, error: insErr } = await admin.from('nfe_entradas').insert({
    empresa_id: m.emitente,
    [ctx.fkCol]: ctx.fkVal,
    ...(ctx.eh0km ? {} : { estoque_moto_id: ctx.estoque.id }),
    fornecedor_id: m.fornecedorId,
    natureza_operacao_id: m.naturezaId,
    ref_externa: refEmissao,
    ambiente,
    operacao: OPERACAO[passo],
    valor_total: m.valor,
    departamento: ctx.eh0km ? 'motos' : 'motos_seminovas',
    observacoes: `RETORNO DE DEMONSTRACAO - PASSO ${passo}/2 (remessa NF-e ${ctx.remessa.numero ?? '?'})`,
    transferencia_par_id: m.ref.id,
    data_emissao: agora,
    data_entrada: agora,
    focus_status: fStatus ?? `http_${r.httpStatus}`,
    status: aceito ? statusDe(fStatus ?? 'processando_autorizacao') : 'erro',
    erro_mensagem: aceito ? null : mensagemErroFocus(r.body),
  }).select('*').maybeSingle();
  if (insErr) return json({ error: `NF-e enviada (ref ${refEmissao}), mas a linha não foi gravada: ${insErr.message}` }, 500);
  if (!aceito) return json({ error: mensagemErroFocus(r.body), nfe: resumo(linha) }, 422);

  // Aguarda a SEFAZ por até ~30 s.
  let atual = linha;
  for (let i = 0; i < 10 && (atual.status === 'processando_itens' || (atual.status === 'processada' && !atual.chave_nfe)); i++) {
    if (atual.status === 'processando_itens') await new Promise((res) => setTimeout(res, 3000));
    atual = await atualizar(admin, atual, base, token);
  }
  await aplicarEfeito(admin, ctx, atual);
  return json({ nfe: resumo(atual) });
});
