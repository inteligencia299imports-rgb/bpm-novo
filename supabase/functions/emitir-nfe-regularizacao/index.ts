// deno-lint-ignore-file no-explicit-any
// Regularização PONTUAL (2026-12-08) da Ducati 0km chassi 95V7G00AATM000027.
//
// A transferência FAG (DF) -> FLN (SC) saiu como remessa em demonstração (NF-e 3947, CFOP 6912;
// entrada NF-e 120, 2912), mas a FLN vendeu a moto. A regularização, definida pelo usuário e
// validada com o contador, são 4 NF-e em sequência, pelo custo da moto (R$ 140.853,00):
//   1. FLN emite o retorno da demonstração (6913), referenciando a NF-e 3947;
//   2. FAG emite a entrada do retorno (2913), referenciando a NF-e do passo 1;
//   3. FAG vende a moto para a FLN (6404 — FLN é contribuinte, não consumidor final);
//   4. FLN emite a entrada da compra (2403), referenciando a NF-e do passo 3.
//
// Não é um fluxo do BPM: emitentes, naturezas, moto e valor estão fixos aqui, e as naturezas
// continuam INATIVAS no SisFin (a operação é montada pelo id de cada uma), para a 6404 não
// entrar na venda normal da FAG. Reusa o mesmo motor fiscal, montagem de payload e cliente Focus
// do emitir-nfe-compra. As notas ficam em nfe_entradas (operacao "regularizacao_p<passo>_<cfop>").
//
// Acesso: header x-regularizacao-token = secret REGULARIZACAO_TOKEN (função sem JWT).
// Corpo: { acao: 'previa' | 'emitir' | 'consultar' | 'cancelar', passo: 1..4,
//          ambiente: 'homologacao' | 'producao', confirmar?: 'PRODUCAO', justificativa?: string }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cancelarNfe, consultarNfe, emitirNfe, focusBaseUrl, mensagemErroFocus, type FocusAmbiente } from '../emitir-nfe-compra/focus.ts';
import { montarPayloadNfeCompra, type RegraFiscal } from '../emitir-nfe-compra/payload.ts';
import { comoRegrasPorImposto, escolherRegra, montarCenario, natOpDe, type OperacaoCarregada } from '../_shared/regras-fiscais.ts';

const FLN = 'ae6edb42-e3ac-4390-baae-269844701031';
const FAG = '30496c3b-721f-4795-98fd-2785d3821f3b';
const MOTO = 'cb936eb4-a01c-4d23-b219-c85f08afa7ef';
const CHASSI = '95V7G00AATM000027';
const NF_DEMONSTRACAO_ID = '78b5a22b-3d83-49a3-97aa-b2abc6a8c920'; // NF-e 3947 (FAG, 6912)
const VALOR = 140853.0;

interface Passo {
  emitente: string;
  contraparte: string;
  natureza: string;
  cfop: string;
  /** NF-e referenciada (grupo NFref): uma NF já existente ou a de um passo anterior. */
  referencia: { nfeId: string } | { passo: number } | null;
  semPagamento: boolean;
  observacoes: (ref: { numero: string | null } | null) => string | null;
}

const PASSOS: Record<number, Passo> = {
  1: {
    emitente: FLN, contraparte: FAG, natureza: '26fcf67b-dcd9-440e-8c6c-321662cca118', cfop: '6913',
    referencia: { nfeId: NF_DEMONSTRACAO_ID }, semPagamento: true,
    observacoes: () => 'RETORNO DA MOTO RECEBIDA EM DEMONSTRACAO PELA NF-E 3947 SERIE 1',
  },
  2: {
    emitente: FAG, contraparte: FLN, natureza: '2ac26ebd-3423-4840-9291-89dd94705467', cfop: '2913',
    referencia: { passo: 1 }, semPagamento: true,
    observacoes: (ref) => `ENTRADA DO RETORNO DE DEMONSTRACAO (NF-E ${ref?.numero ?? '?'} DA REMETENTE) REF. A NF-E 3947 SERIE 1`,
  },
  3: {
    emitente: FAG, contraparte: FLN, natureza: 'a86f3eb8-5478-4d57-ab6a-534108af4f31', cfop: '6404',
    referencia: null, semPagamento: false,
    observacoes: () => null,
  },
  4: {
    emitente: FLN, contraparte: FAG, natureza: 'ff44007c-e603-4b34-a940-4ba9270c38a3', cfop: '2403',
    referencia: { passo: 3 }, semPagamento: true,
    observacoes: (ref) => `ENTRADA DA COMPRA - NF-E ${ref?.numero ?? '?'} DA REMETENTE`,
  },
};

const operacaoDo = (passo: number) => `regularizacao_p${passo}_${PASSOS[passo].cfop}`;
const soDigitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const nomeCat = (v: any): string | null => (v && typeof v === 'object' ? (v.nome ?? null) : (v ?? null));

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function statusDe(focusStatus: string | undefined): string {
  if (focusStatus === 'autorizado') return 'processada';
  if (focusStatus === 'cancelado') return 'cancelada';
  if (focusStatus === 'processando_autorizacao' || focusStatus === 'processando_cancelamento') return 'processando_itens';
  return 'erro';
}

/** Origem do ICMS da moto: a da NF-e de entrada da fábrica (mesma regra do emitir-nfe-compra). */
async function origemMoto(admin: any): Promise<number> {
  const { data } = await admin.from('nfe_entradas').select('xml_raw').eq('estoque_moto_nova_id', MOTO)
    .like('xml_raw', '<%').order('data_emissao', { ascending: true }).limit(1);
  const xml: string = (data ?? [])[0]?.xml_raw ?? '';
  const dets = xml.split(/<det\b/).slice(1);
  const det = dets.find((d) => d.toUpperCase().includes(`<CHASSI>${CHASSI}</CHASSI>`)) || (dets.length === 1 ? dets[0] : null);
  const orig = det?.match(/<orig>(\d)<\/orig>/)?.[1];
  return orig != null ? Number(orig) : 0;
}

/** Última NF-e do passo no ambiente. */
async function ultimaDoPasso(admin: any, passo: number, ambiente: FocusAmbiente) {
  const { data } = await admin.from('nfe_entradas').select('*')
    .eq('estoque_moto_nova_id', MOTO).eq('operacao', operacaoDo(passo)).eq('ambiente', ambiente)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data as any;
}

async function tokenFocus(admin: any, empresaId: string, ambiente: FocusAmbiente): Promise<string | null> {
  const { data } = await admin.from('empresas_focus_config')
    .select('token_homologacao, token_producao, habilitado').eq('empresa_id', empresaId).maybeSingle();
  if (!data?.habilitado) return null;
  return (ambiente === 'producao' ? data.token_producao : data.token_homologacao) ?? null;
}

/** Monta o payload do passo (sem enviar). */
async function montar(admin: any, passo: number, ambiente: FocusAmbiente) {
  const p = PASSOS[passo];

  // NF-e referenciada: precisa estar autorizada (no mesmo ambiente, quando é de um passo anterior).
  let ref: { id: string; numero: string | null; chave: string } | null = null;
  if (p.referencia && 'nfeId' in p.referencia) {
    const { data } = await admin.from('nfe_entradas').select('id, numero, chave_nfe, status').eq('id', p.referencia.nfeId).maybeSingle();
    if (data?.status !== 'processada' || soDigitos(data?.chave_nfe).length !== 44) return { erro: 'NF-e 3947 (demonstração) não encontrada ou sem chave válida.' };
    ref = { id: data.id, numero: data.numero, chave: soDigitos(data.chave_nfe) };
  } else if (p.referencia && 'passo' in p.referencia) {
    const ant = await ultimaDoPasso(admin, p.referencia.passo, ambiente);
    if (ant?.status !== 'processada' || soDigitos(ant?.chave_nfe).length !== 44) {
      return { erro: `O passo ${p.referencia.passo} ainda não tem NF-e autorizada em ${ambiente}.` };
    }
    ref = { id: ant.id, numero: ant.numero, chave: soDigitos(ant.chave_nfe) };
  }
  // A ordem vale também sem NFref (o passo 3 só depois do retorno, passo 2).
  if (passo > 1) {
    const ant = await ultimaDoPasso(admin, passo - 1, ambiente);
    if (ant?.status !== 'processada') return { erro: `O passo ${passo - 1} ainda não tem NF-e autorizada em ${ambiente}.` };
  }

  const [{ data: empresa }, { data: outra }, { data: nat }, { data: moto }] = await Promise.all([
    admin.from('empresas').select('id, cnpj, razao_social, regime_tributario, uf, logradouro, numero, complemento, bairro, cidade, cep, codigo_municipio_ibge').eq('id', p.emitente).maybeSingle(),
    admin.from('empresas').select('id, cnpj, razao_social').eq('id', p.contraparte).maybeSingle(),
    admin.from('naturezas_operacao')
      .select('id, empresa_id, cfop, variacao, operacao, descricao, natop, tipo, regime_tributario, indicador_presenca, faturada, consumidor_final, operacao_devolucao, informacoes_complementares, informacoes_adicionais_fisco')
      .eq('id', p.natureza).maybeSingle(),
    admin.from('estoque_motos_novas')
      .select(
        'id, chassi, placa, renavam, ncm, valor_custo, numero_nf_entrada, ano_fabricacao, ano_modelo, cilindrada, cor, ' +
          'marca:marca_id(nome), modelo:modelo_id(nome), potencia_motor, peso_liquido, peso_bruto, numero_motor, ' +
          'codigo_cor_fabricante, codigo_cor_denatran, codigo_marca_modelo_denatran, icms_st_bc_retido, ' +
          'icms_st_valor_substituto, icms_st_valor_retido, tipo_operacao, condicao_veiculo, tipo_combustivel, ' +
          'especie_veiculo, tipo_veiculo, codigo_vin, restricao_veiculo, tipo_pintura',
      )
      .eq('id', MOTO).maybeSingle(),
  ]);
  if (!empresa || !outra) return { erro: 'Empresa emitente/contraparte não encontrada.' };
  if (!nat || nat.empresa_id !== p.emitente || String(nat.cfop) !== p.cfop) return { erro: `Natureza ${p.cfop} não encontrada para o emitente.` };
  if (!moto || String(moto.chassi).toUpperCase() !== CHASSI) return { erro: 'Moto não encontrada.' };
  if (Number(moto.valor_custo) !== VALOR) return { erro: `Custo da moto mudou (R$ ${moto.valor_custo}); revisar antes de emitir.` };

  // Destinatário = a outra empresa, pelo cadastro dela em clientes_fornecedores (endereço fiscal);
  // nome = razão social da tabela empresas (o cadastro da FAG lá está só como "FAG").
  const { data: forn } = await admin.from('clientes_fornecedores')
    .select('id, cpf_cnpj, tipo_pessoa, telefone, telefone_comercial, contribuinte_icms, inscricao_estadual, isento_inscricao_estadual, clientes_fornecedores_enderecos(*)')
    .eq('cpf_cnpj', soDigitos(outra.cnpj)).order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (!forn) return { erro: 'Contraparte não cadastrada como cliente/fornecedor.' };
  const ends = (forn.clientes_fornecedores_enderecos ?? []) as any[];
  const end = ends.find((e) => e.tipo === 'fiscal') || ends[0] || {};
  const ufDestino = String(end.uf ?? '').trim().toUpperCase();

  // Operação montada só com esta natureza e as regras ativas dela.
  const [{ data: regras }, { data: ufs }, { data: excecoes }] = await Promise.all([
    admin.from('naturezas_operacao_regras_fiscais').select('*').eq('natureza_operacao_id', nat.id).eq('ativo', true).order('ordem'),
    admin.from('icms_uf').select('uf, aliquota_interna, aliquota_fcp'),
    admin.from('icms_uf_ncm').select('uf, ncm, bem_usado, aliquota_interna, aliquota_fcp, mva, reducao_base_calculo, codigo_beneficio_fiscal'),
  ]);
  const op: OperacaoCarregada = {
    operacao: 'regularizacao',
    cfops: [String(nat.cfop)],
    ufEmitente: String(empresa.uf ?? '').toUpperCase(),
    naturezas: [nat],
    regras: (regras ?? []) as any,
    icmsUf: Object.fromEntries(((ufs ?? []) as any[]).map((u) => [u.uf, { ...u, aliquota_interna: Number(u.aliquota_interna), aliquota_fcp: Number(u.aliquota_fcp) }])),
    excecoes: (excecoes ?? []) as any,
  };
  const icmsOrigem = await origemMoto(admin);
  const itemFiscal = { ufDestino, ncm: '8711', icmsOrigem, bemUsado: null };
  const escolhida = escolherRegra(op, itemFiscal);
  if (!escolhida) return { erro: `Nenhuma regra ativa da natureza ${p.cfop} casa com a UF ${ufDestino}.` };
  const linhas = comoRegrasPorImposto(op, escolhida, itemFiscal);
  const regraIcms = linhas.icms as unknown as RegraFiscal | null;
  if (String(regraIcms?.cfop) !== p.cfop) return { erro: `CFOP da regra (${regraIcms?.cfop}) diferente do esperado (${p.cfop}).` };
  if (!linhas.pis || !linhas.cofins || !linhas.ibscbs) return { erro: `Regra da natureza ${p.cfop} incompleta (PIS/COFINS/IBS-CBS).` };

  const cenario = montarCenario({
    regimeEmitente: empresa.regime_tributario,
    ufEmitente: empresa.uf,
    ufDestinatario: ufDestino,
    destinatario: { contribuinteIcms: forn.contribuinte_icms === true, inscricaoEstadual: forn.inscricao_estadual },
  });
  // As duas pontas são contribuintes do ICMS: nunca consumidor final.
  if (cenario.consumidorFinal !== 0) return { erro: 'Contraparte saiu como consumidor final (sem IE/contribuinte no cadastro).' };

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
      nome: String(outra.razao_social ?? '').toUpperCase(),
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
    moto: {
      marca: nomeCat(moto.marca), modelo: nomeCat(moto.modelo),
      ano_fabricacao: moto.ano_fabricacao ?? null, ano_modelo: moto.ano_modelo ?? null,
      cilindrada: moto.cilindrada ?? null, cor: moto.cor ?? null, placa: moto.placa ?? null,
      chassi: moto.chassi ?? null, renavam: moto.renavam ?? null, km: null,
      custo_aquisicao: Number(moto.valor_custo), ncm: moto.ncm ?? null,
      numero_nf_entrada: moto.numero_nf_entrada ?? null, zero_km: true,
      potencia_motor: moto.potencia_motor ?? null, peso_liquido: moto.peso_liquido ?? null, peso_bruto: moto.peso_bruto ?? null,
      numero_motor: moto.numero_motor ?? null, codigo_cor_fabricante: moto.codigo_cor_fabricante ?? null,
      codigo_cor_denatran: moto.codigo_cor_denatran ?? null, codigo_marca_modelo_denatran: moto.codigo_marca_modelo_denatran ?? null,
      tipo_operacao: moto.tipo_operacao ?? null, condicao_veiculo: moto.condicao_veiculo ?? null,
      tipo_combustivel: moto.tipo_combustivel ?? null, especie_veiculo: moto.especie_veiculo ?? null,
      tipo_veiculo: moto.tipo_veiculo ?? null, codigo_vin: moto.codigo_vin ?? null,
      restricao_veiculo: moto.restricao_veiculo ?? null, tipo_pintura: moto.tipo_pintura ?? null,
      icms_st_bc_retido: moto.icms_st_bc_retido ?? null, icms_st_valor_substituto: moto.icms_st_valor_substituto ?? null,
      icms_st_valor_retido: moto.icms_st_valor_retido ?? null,
    },
    valor: VALOR,
    regraIcms: regraIcms!,
    regraPis: linhas.pis as unknown as RegraFiscal,
    regraCofins: linhas.cofins as unknown as RegraFiscal,
    regraIpi: (linhas.ipi as unknown as RegraFiscal) ?? null,
    regraIbsCbs: linhas.ibscbs as unknown as RegraFiscal,
    observacoes: p.observacoes(ref),
    formasPagamento: [],
    bemMovelUsado: false,
    notaReferenciada: ref?.chave ?? null,
    icmsOrigem,
    retiradaPresencial: false,
    entregaNaLoja: false,
    semPagamentoReal: p.semPagamento,
  });

  return { payload, ref, fornecedorId: forn.id as string, naturezaId: nat.id as string };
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
  id: l.id, passo_operacao: l.operacao, ambiente: l.ambiente, status: l.status, focus_status: l.focus_status,
  numero: l.numero, serie: l.serie, chave_nfe: l.chave_nfe, danfe: l.caminho_danfe, erro: l.erro_mensagem, ref: l.ref_externa,
});

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);
  const segredo = Deno.env.get('REGULARIZACAO_TOKEN') ?? '';
  if (segredo.length < 32 || req.headers.get('x-regularizacao-token') !== segredo) return json({ error: 'Unauthorized' }, 401);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'JSON inválido.' }, 400); }
  const acao = String(body.acao ?? '');
  const passo = Number(body.passo);
  const ambiente: FocusAmbiente = body.ambiente === 'producao' ? 'producao' : 'homologacao';
  if (!PASSOS[passo]) return json({ error: 'passo deve ser 1, 2, 3 ou 4.' }, 400);
  if (body.ambiente !== 'producao' && body.ambiente !== 'homologacao') return json({ error: 'ambiente obrigatório.' }, 400);
  if (ambiente === 'producao' && (acao === 'emitir' || acao === 'cancelar') && body.confirmar !== 'PRODUCAO') {
    return json({ error: 'Em produção, envie confirmar: "PRODUCAO".' }, 400);
  }

  const admin: any = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const p = PASSOS[passo];
  const base = focusBaseUrl(ambiente);
  const token = await tokenFocus(admin, p.emitente, ambiente);
  if (!token && acao !== 'previa') return json({ error: `Focus sem token de ${ambiente} (ou desabilitada) para o emitente.` }, 409);

  if (acao === 'previa') {
    const m = await montar(admin, passo, ambiente);
    return 'erro' in m ? json({ error: m.erro }, 409) : json({ payload: m.payload, referencia: m.ref });
  }

  if (acao === 'consultar') {
    const linha = await ultimaDoPasso(admin, passo, ambiente);
    if (!linha) return json({ nfe: null });
    return json({ nfe: resumo(await atualizar(admin, linha, base, token!)) });
  }

  if (acao === 'cancelar') {
    const linha = await ultimaDoPasso(admin, passo, ambiente);
    if (linha?.status !== 'processada') return json({ error: 'Não há NF-e autorizada deste passo para cancelar.' }, 409);
    // Só a última da cadeia: cancelar uma do meio deixaria as seguintes sem base.
    const seguinte = PASSOS[passo + 1] ? await ultimaDoPasso(admin, passo + 1, ambiente) : null;
    if (seguinte && seguinte.status === 'processada') return json({ error: `Cancele antes o passo ${passo + 1}.` }, 409);
    const justificativa = String(body.justificativa ?? '').trim();
    if (justificativa.length < 15) return json({ error: 'Justificativa com pelo menos 15 caracteres.' }, 400);
    const c = await cancelarNfe(base, token!, linha.ref_externa, justificativa);
    if (c.httpStatus >= 400 && c.body.status !== 'cancelado') return json({ error: mensagemErroFocus(c.body) }, 422);
    return json({ nfe: resumo(await atualizar(admin, linha, base, token!)) });
  }

  if (acao !== 'emitir') return json({ error: 'acao inválida.' }, 400);

  const existente = await ultimaDoPasso(admin, passo, ambiente);
  if (existente && (existente.status === 'processada' || existente.status === 'processando_itens')) {
    return json({ error: `O passo ${passo} já tem NF-e ${existente.status} em ${ambiente} (use consultar).`, nfe: resumo(existente) }, 409);
  }
  const m = await montar(admin, passo, ambiente);
  if ('erro' in m) return json({ error: m.erro }, 409);

  const refEmissao = `reg-ducati27-p${passo}-${ambiente === 'producao' ? 'prod' : 'hom'}-${Date.now()}`;
  const r = await emitirNfe(base, token!, refEmissao, m.payload);
  const fStatus = r.body.status as string | undefined;
  const aceito = r.httpStatus >= 200 && r.httpStatus < 300;
  const agora = new Date().toISOString();
  const { data: linha, error: insErr } = await admin.from('nfe_entradas').insert({
    empresa_id: p.emitente,
    estoque_moto_nova_id: MOTO,
    fornecedor_id: m.fornecedorId,
    natureza_operacao_id: m.naturezaId,
    ref_externa: refEmissao,
    ambiente,
    operacao: operacaoDo(passo),
    valor_total: VALOR,
    departamento: 'motos',
    observacoes: `REGULARIZACAO DA TRANSFERENCIA FAG-FLN (DEMONSTRACAO NF-E 3947) - PASSO ${passo}/4`,
    ...(m.ref && PASSOS[passo].referencia && 'passo' in PASSOS[passo].referencia! ? { transferencia_par_id: m.ref.id } : {}),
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
    atual = await atualizar(admin, atual, base, token!);
  }
  return json({ nfe: resumo(atual) });
});
