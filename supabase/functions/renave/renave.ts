// Cliente do RENAVE-WS (SERPRO) — Registro Nacional de Veículos em Estoque.
// Grupo "Estabelecimento (Concessionária ou Revenda)".
//
// Auth: mTLS com certificado ICP-Brasil e-CNPJ do estabelecimento. Em
// HOMOLOGAÇÃO o SERPRO oferece um "cliente padrão de teste" — basta NÃO enviar
// certificado. Por isso, sem RENAVE_CERT_PEM/RENAVE_KEY_PEM configurados, o
// cliente usa fetch normal (homolog).
//
// ATENÇÃO — achado 2026-09-14: "estaleiro" é o nome da PLATAFORMA do SERPRO,
// não é sinônimo de homologação — os dois ambientes vivem sob esse domínio.
// O que diferencia é o prefixo `hom.`:
//   • Homologação (teste, sem certificado): hom.renave.estaleiro.serpro.gov.br
//   • Produção (mTLS obrigatório):          renave.estaleiro.serpro.gov.br
// Confirmado batendo em /api/cliente-autenticado sem certificado: o host SEM
// `hom.` respondeu 401 Unauthorized (produção); o host COM `hom.` respondeu
// 200 com "Estabelecimento padrão de teste" (homologação). O código já teve
// isso invertido — DEFAULT_BASE apontava pro host de PRODUÇÃO.
//
// Base URL: RENAVE_BASE_URL (default: homologação). Setar RENAVE_BASE_URL
// pra `https://renave.estaleiro.serpro.gov.br/renave-ws` (sem `hom.`) —
// junto com pelo menos um par de certificado (ver "Múltiplos
// estabelecimentos (CNPJs)" abaixo) — liga produção (ver buildClient).
//
// Cada chamada é logada em `renave_chamadas` (best-effort — falha ao logar
// nunca derruba a chamada real ao RENAVE) quando o chamador passa `ctx`
// (admin client + chassi/estoque_moto_nova_id/operação/usuário). Ver
// docs no README — tabela usada pra auditoria por moto (chassi).
//
// Múltiplos estabelecimentos (CNPJs) — achado 2026-09-14: a SERPRO
// identifica "quem está chamando" pelo CNPJ do certificado mTLS, não por um
// campo no payload — usar o certificado errado pra um CNPJ gera rejeição
// "CNPJ do estabelecimento solicitante é divergente do CNPJ informado pela
// montadora no pré-cadastro". Como o grupo opera com vários CNPJs (cada um
// com seu próprio e-CNPJ), cada um precisa do PRÓPRIO par de secrets:
//   - Slot "principal" (sem sufixo, já configurado — FAG): RENAVE_CNPJ,
//     RENAVE_CERT_PEM, RENAVE_KEY_PEM.
//   - Slots adicionais (2, 3, 4...): RENAVE_CNPJ_2/RENAVE_CERT_PEM_2/
//     RENAVE_KEY_PEM_2, RENAVE_CNPJ_3/..., etc. — um trio por CNPJ novo.
// `RENAVE_CNPJ*` é só texto (14 dígitos, com ou sem máscara — não é
// sensível); o certificado (.pfx) e a senha de importação NUNCA vão pro
// código nem pra este arquivo — só os secrets PEM já convertidos.
// `buildClient()` escolhe o par certo comparando o CNPJ da empresa dona da
// moto (resolvido em index.ts a partir de estoque_motos_novas.empresa_id)
// contra os `RENAVE_CNPJ*` configurados. CNPJ sem par configurado = chamada
// sai sem certificado (SERPRO rejeita com 401 em produção — falha segura,
// nunca usa o certificado de outro CNPJ por engano).

import { X509Certificate } from 'node:crypto';

const DEFAULT_BASE ='https://hom.renave.estaleiro.serpro.gov.br/renave-ws';
const MAX_CNPJ_SLOTS = 20;

export interface RenaveResp {
  status: number;
  body: any;
}

/** Contexto pra log em `renave_chamadas` — opcional; sem `admin`, não loga. */
export interface RenaveLogCtx {
  admin?: any;
  chassi?: string | null;
  estoqueMotoNovaId?: string | null;
  /** Moto seminova (entrada de veículo próprio) — mutuamente exclusivo com estoqueMotoNovaId. */
  avaliacaoId?: string | null;
  operacao: string;
  usuarioId?: string | null;
  /** CNPJ (só dígitos) do estabelecimento dono da moto — escolhe o certificado certo em buildClient(). */
  cnpjEstabelecimento?: string | null;
}

interface ParCertificado { cnpj: string; cert: string; key: string }

// Achado 2026-09-15: gravar PEM (com quebras de linha) como secret via CLI é
// frágil — tanto `--env-file` com "\n" escapado quanto passar o valor direto
// como argumento (`NAME=$(cat arquivo)`) já geraram secret corrompido em
// produção ("Unable to decode certificate"), mesmo com o PEM validado
// localmente. Pra não depender de acertar a codificação de quebra de linha
// pela CLI/shell, secrets novos podem ser gravados em **base64** do PEM
// (sem quebra de linha nenhuma — imune a esse tipo de problema); aceita as
// duas formas pra não quebrar os slots antigos já configurados como PEM cru.
function decodeCertSecret(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('-----BEGIN')) return raw; // já é PEM
  try {
    const decoded = atob(trimmed);
    return decoded.trim().startsWith('-----BEGIN') ? decoded : raw;
  } catch {
    return raw;
  }
}

function candidatosCertificados(): ParCertificado[] {
  const out: ParCertificado[] = [];
  const push = (cnpjRaw: string | undefined, cert: string | undefined, key: string | undefined) => {
    if (cnpjRaw && cert && key) out.push({ cnpj: cnpjRaw.replace(/\D/g, ''), cert: decodeCertSecret(cert), key: decodeCertSecret(key) });
  };
  push(Deno.env.get('RENAVE_CNPJ'), Deno.env.get('RENAVE_CERT_PEM'), Deno.env.get('RENAVE_KEY_PEM'));
  for (let i = 2; i <= MAX_CNPJ_SLOTS; i++) {
    push(Deno.env.get(`RENAVE_CNPJ_${i}`), Deno.env.get(`RENAVE_CERT_PEM_${i}`), Deno.env.get(`RENAVE_KEY_PEM_${i}`));
  }
  return out;
}

function buildClient(cnpjEstabelecimento?: string | null): { client: unknown | undefined; base: string } {
  const baseUrlSecret = Deno.env.get('RENAVE_BASE_URL');
  const base = (baseUrlSecret || DEFAULT_BASE).replace(/\/+$/, '');
  let client: unknown | undefined;
  // O certificado só é anexado quando RENAVE_BASE_URL aponta pra produção —
  // em homologação (base default, host `hom.`) o SERPRO espera o "cliente
  // padrão de teste" sem certificado. Isso evita usar um certificado real de
  // produção contra a homologação por engano (os secrets podem estar
  // configurados de antemão, sem que isso já ligue produção sozinho).
  if (baseUrlSecret) {
    const candidatos = candidatosCertificados();
    const cnpjDigits = cnpjEstabelecimento ? cnpjEstabelecimento.replace(/\D/g, '') : null;
    // Com CNPJ definido, só usa o par exato daquele CNPJ (nunca cai pra outro
    // por engano). Sem CNPJ (ex.: 'cliente'/'pendentes' fora de um contexto
    // de moto/empresa), usa o primeiro configurado como padrão.
    const alvo = cnpjDigits ? candidatos.find((c) => c.cnpj === cnpjDigits) : candidatos[0];
    if (alvo) client = (Deno as any).createHttpClient({ cert: alvo.cert, key: alvo.key });
  }
  return { client, base };
}

function fmtCnpj(d: string): string {
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d;
}

/** Titular e validade do certificado (1º do PEM), pra diagnóstico — nunca expõe a chave. */
function descreverCertificado(certPem: string): { titular: string; validoAte: Date | null } | null {
  try {
    const m = certPem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
    if (!m) return null;
    const x = new X509Certificate(m[0]);
    const cn = /CN=([^\n,]+)/.exec(x.subject)?.[1]?.trim() ?? x.subject.replace(/\n/g, ', ');
    const validoAte = x.validTo ? new Date(x.validTo) : null;
    return { titular: cn, validoAte: validoAte && !isNaN(validoAte.getTime()) ? validoAte : null };
  } catch (e) {
    console.warn('renave: não foi possível ler o certificado', e);
    return null;
  }
}

function mensagem401(cnpjEstabelecimento: string | null | undefined, comCertificado: boolean): string {
  const cnpj = cnpjEstabelecimento ? cnpjEstabelecimento.replace(/\D/g, '') : '';
  const quem = cnpj ? `do CNPJ ${fmtCnpj(cnpj)}` : 'padrão';
  if (!comCertificado) {
    return `RENAVE recusou a autenticação (401): não há certificado digital configurado ${quem}. Cadastre o e-CNPJ desse estabelecimento nos secrets RENAVE_CNPJ_n/RENAVE_CERT_PEM_n/RENAVE_KEY_PEM_n.`;
  }
  const par = cnpj ? candidatosCertificados().find((c) => c.cnpj === cnpj) : candidatosCertificados()[0];
  const info = par ? descreverCertificado(par.cert) : null;
  let detalhe = '';
  if (info) {
    const venc = info.validoAte ? info.validoAte.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '?';
    const vencido = info.validoAte && info.validoAte.getTime() < Date.now() ? ' — VENCIDO' : '';
    const outroCnpj = cnpj && !info.titular.replace(/\D/g, '').includes(cnpj) ? ' — o titular NÃO corresponde a esse CNPJ' : '';
    detalhe = ` Certificado usado: "${info.titular}", válido até ${venc}${vencido}${outroCnpj}.`;
  }
  return `RENAVE recusou o certificado digital ${quem} (401 — vencido, de outro CNPJ ou não habilitado na SERPRO).${detalhe} Atualize o e-CNPJ correto desse estabelecimento nos secrets do RENAVE.`;
}

async function registrarChamada(
  ctx: RenaveLogCtx | undefined,
  info: { endpoint: string; metodo: string; requestBody: unknown; status: number; responseBody: unknown; erro: string | null },
) {
  if (!ctx?.admin) return;
  const sucesso = info.status >= 200 && info.status < 300;
  try {
    // Sucesso: acumula pra sempre (é a linha do tempo real da moto). Falha:
    // mantém só a última tentativa desse MESMO endpoint — sem isso, cada
    // retry (comum enquanto se ajusta CFOP/CST/alíquota) empilhava uma linha
    // nova, poluindo o histórico com erros já superados. Filtra por endpoint
    // além de operacao (achado real 2026-09-28, chassi 95V5D00AATM000086):
    // uma mesma "operacao" (ex. 'entrada') pode chamar VÁRIOS endpoints
    // diferentes no resync (pendentesEntrada, listarEstoques,
    // consultarVeiculoPorChassi) -- sem o filtro por endpoint, a falha de um
    // apagava a falha do outro na mesma tentativa, escondendo o diagnóstico.
    if (!sucesso) {
      let del = ctx.admin.from('renave_chamadas').delete().eq('operacao', ctx.operacao).eq('endpoint', info.endpoint).eq('sucesso', false);
      del = ctx.estoqueMotoNovaId ? del.eq('estoque_moto_nova_id', ctx.estoqueMotoNovaId)
        : ctx.avaliacaoId ? del.eq('avaliacao_id', ctx.avaliacaoId)
        : ctx.chassi ? del.eq('chassi', ctx.chassi)
        : del.is('estoque_moto_nova_id', null).is('avaliacao_id', null).is('chassi', null);
      await del;
    }
    await ctx.admin.from('renave_chamadas').insert({
      chassi: ctx.chassi ? String(ctx.chassi).toUpperCase().replace(/\s/g, '') : null,
      estoque_moto_nova_id: ctx.estoqueMotoNovaId || null,
      avaliacao_id: ctx.avaliacaoId || null,
      operacao: ctx.operacao,
      endpoint: info.endpoint,
      metodo: info.metodo,
      request_body: info.requestBody ?? null,
      status_http: info.status,
      sucesso,
      response_body: info.responseBody ?? null,
      erro_mensagem: info.erro,
      usuario_id: ctx.usuarioId || null,
    });
  } catch (e) {
    // Log é best-effort — nunca deixa a chamada real ao RENAVE falhar por isso.
    console.warn('renave_chamadas insert falhou:', e);
  }
}

async function call(
  method: string,
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown; ctx?: RenaveLogCtx } = {},
): Promise<RenaveResp> {
  const { client, base } = buildClient(opts.ctx?.cnpjEstabelecimento);
  const qs = opts.query
    ? '?' + Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&')
    : '';
  const init: RequestInit & { client?: unknown } = {
    method,
    headers: { 'Accept': 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  };
  if (client) init.client = client;
  const res = await fetch(`${base}${path}${qs}`, init as RequestInit);
  const text = await res.text();
  let body: any = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  // Achado real 2026-11-26 (FLN, chassi 95V6A04AASM000538): 401 da SERPRO vem
  // só com "No message available" — o usuário não tem como saber que o
  // problema é o certificado. Troca por uma mensagem que diz qual
  // certificado foi usado (titular e validade; nunca a chave).
  if (res.status === 401 && body && typeof body === 'object' && !Array.isArray(body)) {
    body = { ...body, mensagemParaUsuarioFinal: mensagem401(opts.ctx?.cnpjEstabelecimento, !!client) };
  }
  const resp: RenaveResp = { status: res.status, body };
  await registrarChamada(opts.ctx, {
    endpoint: path,
    metodo: method,
    requestBody: opts.query ? { ...opts.query, ...(opts.body as any ?? {}) } : opts.body,
    status: resp.status,
    responseBody: resp.body,
    erro: resp.status >= 400 ? erroRenave(resp) : null,
  });
  return resp;
}

/**
 * Mensagem de erro legível de uma resposta do RENAVE. O formato real de erro
 * da SERPRO (confirmado em produção/homologação) é
 * `{ titulo, detalhe, mensagemParaUsuarioFinal, dataHora }` — prioriza
 * `mensagemParaUsuarioFinal` (é literalmente pra isso que o campo existe),
 * depois `detalhe`, depois `titulo`. Mantém os formatos antigos (message/
 * errors/mensagens/raw) como fallback pra outros endpoints que não sigam
 * esse padrão, e só cai no HTTP genérico se nada disso vier preenchido.
 */
export function erroRenave(r: RenaveResp): string {
  const b = r.body || {};
  if (typeof b.mensagemParaUsuarioFinal === 'string' && b.mensagemParaUsuarioFinal) return b.mensagemParaUsuarioFinal;
  if (typeof b.detalhe === 'string' && b.detalhe) return b.detalhe;
  if (typeof b.titulo === 'string' && b.titulo) return b.titulo;
  if (typeof b.message === 'string' && b.message) return b.message;
  if (Array.isArray(b.errors) && b.errors.length) {
    return b.errors.map((e: any) => (typeof e === 'string' ? e : (e.message || e.mensagem || JSON.stringify(e)))).join(' | ');
  }
  if (Array.isArray(b.mensagens) && b.mensagens.length) return b.mensagens.join(' | ');
  if (typeof b.raw === 'string' && b.raw) return b.raw.slice(0, 500);
  return `RENAVE HTTP ${r.status}`;
}

// --- Operações ------------------------------------------------------------
// Todas aceitam um `ctx` opcional (último parâmetro) pra logar em
// renave_chamadas — sem ele, chamam o RENAVE normalmente, sem logar.

export const clienteAutenticado = (ctx?: RenaveLogCtx) => call('GET', '/api/cliente-autenticado', { ctx });

export const pendentesEntrada = (chassi?: string, ctx?: RenaveLogCtx) =>
  call('GET', '/api/veiculos-zero-km-pendentes-entrada-estoque', { query: { chassi }, ctx });

export interface EntradaZeroKm {
  chassi: string;
  chaveNotaFiscal: string;
  valorCompra: number;
  dataEntradaEstoque: string;          // ISO
  dataHoraMedicaoHodometro: string;    // ISO
  quilometragemHodometro: number;
  cpfOperadorResponsavel?: string;
}
export const entrarEstoqueZeroKm = (e: EntradaZeroKm, ctx?: RenaveLogCtx) =>
  call('POST', '/api/entradas-estoque-zero-km', { body: e, ctx });

// Entrada de moto SEMINOVA (usada) em estoque. Achado 2026-09-23, confirmado
// no manual oficial da SERPRO (renave.estaleiro.serpro.gov.br/renave-ws/
// manual/solicitar-entrada-estoque): existem DOIS endpoints de entrada, pra
// cenários diferentes —
//   • /api/solicitacoes-entrada-estoque-veiculo-proprio (EntradaVeiculoProprio,
//     abaixo): SÓ quando o estabelecimento JÁ é o proprietário registrado no
//     CRV (ex.: moto de outra filial). "Caso seja um estoque de veículo
//     próprio, não é necessário enviar assinatura de ATPV" — não serve pra
//     comprar de particular, rejeita com "Proprietário deve ser um CNPJ"
//     (achado real 2026-09-23, essa mesma moto).
//   • /api/solicitacoes-entrada-estoque (EntradaEstoque, logo abaixo): o
//     CERTO pra comprar de particular — exige que o vendedor NÃO seja o
//     estabelecimento ("Vendedor deve ser o proprietário do veículo... /
//     Estabelecimento não pode ser o proprietário"). A propriedade só
//     transfere DEPOIS, quando a assinatura do ATPV é enviada em sequência
//     (ver enviarAssinaturaAtpv) — é esse o fluxo que a Pós-Compra usa.
export interface EntradaVeiculoProprio {
  cpfOperadorResponsavel: string;
  dataEntradaEstoque: string; // YYYY-MM-DD
  veiculo: {
    codigoSegurancaCrv: string;       // 11 dígitos — "código de segurança do CLA/CRV"
    dataHoraMedicaoHodometro: string; // ISO date-time
    quilometragemHodometro: number;
    tipoCrv: 'AZUL' | 'VERDE' | 'BRANCO' | 'DIGITAL';
    numeroCrv?: string;   // 12 dígitos
    placa?: string;
    renavam?: string;     // 11 dígitos
  };
}
export const entrarEstoqueVeiculoProprio = (e: EntradaVeiculoProprio, ctx?: RenaveLogCtx) =>
  call('POST', '/api/solicitacoes-entrada-estoque-veiculo-proprio', { body: e, ctx });

// Schema confirmado no OpenAPI oficial (definição SolicitacaoEntradaEstoque /
// VeiculoEntradaEstoque). `dataCompra` é date puro (YYYY-MM-DD);
// `documentoProprietarioAtual` é o CPF/CNPJ de quem vende a moto pro
// estabelecimento — NUNCA o CNPJ do próprio estabelecimento (é rejeitado).
export interface EntradaEstoque {
  cpfOperadorResponsavel?: string;
  dataCompra: string;     // YYYY-MM-DD
  valorCompra: number;
  emailEstabelecimento?: string;
  // Opcional no schema do OpenAPI, mas a SERPRO rejeita em produção sem ele
  // ("E-mail do vendedor é obrigatório" — achado real 2026-09-23). Na
  // prática, sempre enviar.
  emailVendedor?: string;
  veiculo: {
    codigoSegurancaCrv: string;       // 11 dígitos
    dataHoraMedicaoHodometro: string; // ISO date-time
    quilometragemHodometro: number;
    tipoCrv: 'AZUL' | 'VERDE' | 'BRANCO' | 'DIGITAL';
    documentoProprietarioAtual: string;      // CPF (11) ou CNPJ (14) do vendedor
    tipoDocumentoProprietarioAtual: 'CPF' | 'CNPJ';
    numeroCrv?: string;   // 12 dígitos
    placa?: string;
    renavam?: string;     // 11 dígitos
  };
}
export const entrarEstoque = (e: EntradaEstoque, ctx?: RenaveLogCtx) =>
  call('POST', '/api/solicitacoes-entrada-estoque', { body: e, ctx });

// Achado real 2026-09-22 (chassi 95VHA00AAHM000135): uma entrada pode ficar
// "órfã" em estoque SOLICITADO com a intenção de venda associada cancelada
// do lado da SERPRO (ver diagrama oficial "Ciclo de vida da intenção de
// venda" -- só ATPV-e disponível nos estados 1-Registrada/2-Venda comunicada;
// fora disso, mesmo com o estoque ainda SOLICITADO, o download falha com
// "Não existe intenção de venda disponível..."). Esse endpoint (schema
// SolicitacaoCancelamentoEstoque, confirmado no OpenAPI oficial) cancela o
// estoque travado pra permitir refazer a entrada do zero (o que gera uma
// intenção de venda nova).
export interface CancelamentoEstoque {
  dataCancelamentoEstoque: string; // YYYY-MM-DD
  // Opcional no schema do OpenAPI, mas a SERPRO rejeita em produção sem ele
  // ("CPF do operador responsável é obrigatório" — achado real 2026-09-22).
  // Na prática, sempre enviar.
  cpfOperadorResponsavel?: string;
  // codigoSegurancaCrv NÃO aparece no schema oficial do OpenAPI (só
  // chassi/placa/renavam/numeroCrv documentados), mas a SERPRO rejeita com
  // 400 "Código de segurança do CRV é obrigatório" sem ele (achado real
  // 2026-09-22) -- na prática, sempre enviar.
  veiculo?: { chassi?: string; placa?: string; renavam?: string; numeroCrv?: string; codigoSegurancaCrv?: string };
}
export const cancelarEstoque = (c: CancelamentoEstoque, ctx?: RenaveLogCtx) =>
  call('POST', '/api/solicitacoes-cancelamento-estoque', { body: c, ctx });

export const enviarNotaFiscal = (chaveNotaFiscal: string, evento: 'COMPRA' | 'VENDA', idEstoque: number, ctx?: RenaveLogCtx) =>
  call('POST', '/api/notas-fiscais', { body: { chaveNotaFiscal, evento, idEstoque }, ctx });

export const consultarEstoque = (id: number, ctx?: RenaveLogCtx) => call('GET', `/api/estoques/${id}`, { ctx });

// Catálogo #1 "Consultar aptidão entrada/saída" — só leitura: diz se o
// estabelecimento (CNPJ do certificado) pode dar entrada/saída daquele veículo
// no RENAVE. Usado pra diagnosticar credenciamento de usados (2026-10-21).
export const aptidaoVeiculoEstoque = (
  p: { numeroCrv: string; placa: string; renavam: string; tipoCrv: string },
  ctx?: RenaveLogCtx,
) => call('GET', '/api/aptidao-veiculo-estoque', { query: p, ctx });

// Achado real 2026-09-22 (chassi 95VHA00AAHM000135): `consultarVeiculoPorChassi`
// (/api/veiculos) exige que o estoque já esteja CONFIRMADO -- rejeita com
// "Estoque do veículo encontra-se no estado de Solicitado... Veículo deve
// estar em estoque (CONFIRMADO)" pra estoque ainda em SOLICITADO/TRANSFERIDO.
// Esse endpoint (confirmado no OpenAPI oficial) é o certo pra recuperar o
// idEstoque nesses estados -- lista o estoque do PRÓPRIO estabelecimento
// (não exige CONFIRMADO), filtrando por chassi/placa/estadoEstoque.
export const listarEstoques = (
  params: { chassi?: string; placa?: string; estadoEstoque?: 'SOLICITADO' | 'TRANSFERIDO' | 'CONFIRMADO' | 'FINALIZADO' },
  ctx?: RenaveLogCtx,
) => call('GET', '/api/estoques', { query: params, ctx });

// Achado 2026-09-22: o retorno da entrada em estoque (entrarEstoque acima)
// só traz `numeroTermoEntradaEstoque` -- um número de protocolo, sem PDF. O
// documento em si vem de um endpoint separado (confirmado no OpenAPI oficial,
// operação "Consultar Termo de Entrada em Estoque"), que devolve JSON com o
// PDF em base64.
export const termoEntradaEstoque = (idEstoque: number, ctx?: RenaveLogCtx) =>
  call('GET', `/api/estoques/${idEstoque}/termo-entrada-estoque`, { ctx });

// Achado 2026-09-15 (chassi 95V4F00AAPM000003): quando a SERPRO recusa a
// entrada dizendo que o chassi "possui um estoque ativo", `pendentesEntrada`
// NÃO ajuda a recuperar o idEstoque -- por definição, "pendentes" lista só
// quem AINDA NÃO deu entrada, e um chassi com estoque ativo já passou dessa
// fase (nunca aparece lá). Catálogo #66 "Consultar Veículo" (`GET
// /api/veiculos`) foi testado em produção contra esse chassi real: o
// endpoint existe e aceita `chassi` como filtro (200 OK), MAS a resposta não
// tem `id`/`idEstoque` nenhum -- só confirma a restrição de estoque ativo
// (`{ placa: "", renavam: "00000000000", restricoes: [{ codigoTipo: "86" }] }`).
// Ou seja, não resolve o resync sozinho; mantido aqui só como diagnóstico
// (confirma o estado) -- quem chama já sabe que pode não achar `idRecuperado`
// e cai no fallback de erro pedindo verificação manual.
export const consultarVeiculoPorChassi = (chassi: string, ctx?: RenaveLogCtx) =>
  call('GET', '/api/veiculos', { query: { chassi }, ctx });

// Achado 2026-09-15: a busca por nome do SERPRO é sensível a acento — "BRASÍLIA"
// devolve [] (vazio), só "BRASILIA" (sem acento) acha o município (confirmado
// em renave_chamadas). Sem acento aqui na consulta, não só no match local da
// resposta.
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

export const municipios = (nome: string, uf: string, ctx?: RenaveLogCtx) =>
  call('GET', '/api/municipios', { query: { nome: semAcento(nome), uf }, ctx });

export interface SaidaZeroKm {
  idEstoque: number;
  dataVenda: string;          // ISO
  valorVenda: number;
  chaveNotaFiscal?: string;
  cpfOperadorResponsavel?: string;
  emailEstabelecimento?: string;
  comprador: {
    tipoDocumento: 'CPF' | 'CNPJ';
    numeroDocumento: string;
    nome?: string;
    email?: string;
    endereco?: {
      codigoMunicipio: number;
      cep?: string;
      logradouro?: string;
      numero?: string;
      bairro?: string;
      complemento?: string;
    };
  };
}
export const sairEstoqueZeroKm = (s: SaidaZeroKm, ctx?: RenaveLogCtx) =>
  call('POST', '/api/saidas-estoque-veiculo-zero-km', { body: s, ctx });

// Transferência de 0km ENTRE ESTABELECIMENTOS DO MESMO GRUPO (catálogo #22 +
// #29) — achado 2026-09-28 (chassi 95V5D00AATM000086): diferente de
// sairEstoqueZeroKm (que é uma VENDA de verdade pra um comprador final,
// exige CPF/CNPJ+endereço do comprador), esse é o par certo pra mover
// estoque 0km entre duas empresas do grupo sem fingir uma venda pra elas
// mesmas. Fluxo em 2 passos, confirmado no manual oficial
// (renave.estaleiro.serpro.gov.br/renave-ws/manual/):
//   1. `autorizarTransferenciaZeroKm` — invocada pelo ESTABELECIMENTO DE
//      ORIGEM (dono atual do veículo). Cria uma "autorização" com estado
//      inicial "Criada".
//   2. `transferirEntreEstabelecimentosZeroKm` — invocada pelo
//      ESTABELECIMENTO DE DESTINO (quem vai receber). Exige a autorização
//      already "Criada" e a chave de uma NF-e válida (a NF-e de
//      transferência que o emitir-nfe-compra já emite, CFOP 152/949) —
//      resultado: "o veículo sairá do estoque da origem e entrará no
//      estoque do estabelecimento solicitante".
// Achado real 2026-09-28 (chassi 95V5D00AATM000086): a primeira tentativa
// com `chassi` no lugar de `idEstoque` voltou "ID do estoque não pode estar
// em branco" — igual a `SaidaZeroKm`, a SERPRO identifica o veículo pelo
// idEstoque (registro ativo no estabelecimento de ORIGEM), não pelo chassi.
// Quem chama precisa descobrir esse id antes (ex.: `listarEstoques` sob o
// certificado da origem) e passar aqui.
// Achado real 2026-09-28: também exige cpfOperadorResponsavel ("CPF do
// operador responsável é obrigatório"), mesmo campo já usado em
// EntradaZeroKm/SaidaZeroKm.
export interface AutorizacaoTransferenciaZeroKm {
  idEstoque: number;
  cnpjEstabelecimentoDestino: string;
  valorVenda: number;
  dataTransferencia: string; // ISO
  cpfOperadorResponsavel?: string;
}
export const autorizarTransferenciaZeroKm = (a: AutorizacaoTransferenciaZeroKm, ctx?: RenaveLogCtx) =>
  call('POST', '/api/autorizacoes-transferencias-veiculo-zero-km', { body: a, ctx });

// Achado real 2026-09-28: numa segunda tentativa (ex.: depois de corrigir um
// campo faltante num passo seguinte), a SERPRO recusa criar outra autorização
// pro mesmo chassi ("já possui autorização de transferência cadastrada").
// Não existe um GET dedicado documentado pro 0km — catálogo #52 (genérico,
// documentado só pro fluxo seminova) é o candidato mais próximo; best-effort,
// ajustar path/params conforme a resposta real caso não sirva pro 0km.
export const consultarAutorizacoesTransferencia = (params: { chassi?: string }, ctx?: RenaveLogCtx) =>
  call('GET', '/api/autorizacoes-transferencias', { query: params, ctx });

// Achado real 2026-09-28: além de `dataTransferencia`, exige também
// `dataEntradaEstoque` ("Data da entrada em estoque é obrigatória") e
// `quilometragemHodometro` ("Quilometragem do hodômetro é obrigatória") —
// mesmos nomes de campo já usados em EntradaZeroKm, faz sentido já que esse
// passo cria o novo registro de estoque no destino. 0km sem hodômetro
// rodado, mesmo padrão do `entrada` normal (RenaveDialog): quilometragem 0.
// Achado real 2026-09-28: `idAutorizacaoTransferencia` também não foi
// reconhecido ("Id da autorização de transferência é obrigatória" mesmo
// preenchido) — troca pra `idAutorizacao`, nome curto (mesmo padrão de
// `idEstoque` em vez de `idEstoqueOrigem`/algo mais descritivo). Confirmado:
// já funcionou na tentativa seguinte (renave_chamadas 23:20:50).
// Achado real 2026-09-28: exige também `valorCompra` ("Valor da compra é
// obrigatório") -- mesmo nome de campo de EntradaZeroKm, faz sentido já que
// o destino está "comprando" (entrando em estoque) o veículo.
// Achado real 2026-09-28: `dataTransferencia` não é reconhecido NESTE passo
// (na autorização é) — aqui o campo é `dataTransferenciaEstoque` ("Data da
// transferência de estoque é obrigatória"), mesmo padrão de sufixo
// "Estoque" de `dataEntradaEstoque`.
export interface TransferenciaEntreEstabelecimentosZeroKm {
  chassi: string;
  idAutorizacao: number;
  chaveNotaFiscal: string;
  dataTransferenciaEstoque: string; // ISO
  dataEntradaEstoque: string; // ISO
  dataHoraMedicaoHodometro: string; // ISO
  quilometragemHodometro: number;
  valorCompra: number;
  cpfOperadorResponsavel?: string;
}
export const transferirEntreEstabelecimentosZeroKm = (t: TransferenciaEntreEstabelecimentosZeroKm, ctx?: RenaveLogCtx) =>
  call('POST', '/api/transferencias-entre-estabelecimentos-veiculo-zero-km', { body: t, ctx });

// Saída de moto SEMINOVA (emplacada) do estoque, na venda. Schema confirmado
// 2026-09-23 no OpenAPI oficial (SolicitacaoSaidaEstoque) e no manual
// (renave-ws/manual/solicitar-saida-estoque): diferente do 0km, não leva
// idEstoque -- o veículo é identificado pelo CRV (placa/renavam/numeroCrv +
// codigoSegurancaCrv obrigatório). Pré-requisitos da SERPRO: estoque
// CONFIRMADO pelo Detran, NF de entrada e assinatura do ATPV do vendedor já
// enviadas. A saída gera uma intenção de venda sistêmica com o ATPV-e
// "Documento gerado pelo RENAVE" -- dispensa assinaturas (Contran 797/2020).
// `dataVenda` é date puro (YYYY-MM-DD) e vira a data de transferência da
// responsabilidade pro comprador.
export interface SaidaEstoque {
  dataVenda: string; // YYYY-MM-DD
  valorVenda: number;
  cpfOperadorResponsavel?: string;
  emailEstabelecimento?: string;
  comprador: SaidaZeroKm['comprador'];
  veiculo: {
    codigoSegurancaCrv: string; // 11 dígitos -- do CRV ATUAL (já no nome do estabelecimento)
    numeroCrv?: string;
    placa?: string;
    renavam?: string;
  };
}
export const sairEstoque = (s: SaidaEstoque, ctx?: RenaveLogCtx) =>
  call('POST', '/api/solicitacoes-saida-estoque', { body: s, ctx });

// Termo de Saída (TermoSaidaEstoqueJson: numeroTermoSaidaEstoque + pdfBase64).
// O manual avisa que o documento "deve ser extinto em breve, estando ainda
// disponível apenas em caráter de transição" -- por isso é opcional na tela.
export const termoSaidaEstoque = (idEstoque: number, ctx?: RenaveLogCtx) =>
  call('GET', `/api/estoques/${idEstoque}/termo-saida-estoque`, { ctx });

// Cancelamento de saída (SolicitacaoCancelamentoDeSaida). Só enquanto o Detran
// não transferiu pro comprador. A SERPRO gera um NOVO estoque CONFIRMADO com
// os mesmos dados (novo idEstoque) -- quem chama precisa trocar o id salvo.
export interface CancelamentoSaida {
  idEstoque: number;
  dataCancelamentoSaidaEstoque: string; // YYYY-MM-DD
  cpfOperadorResponsavel?: string;
}
export const cancelarSaidaEstoque = (c: CancelamentoSaida, ctx?: RenaveLogCtx) =>
  call('POST', '/api/solicitacoes-cancelamento-saida-estoque', { body: c, ctx });

// Cancelamento de saída de 0km (catálogo #24): endpoint PRÓPRIO do zero km — o de seminova
// (/api/solicitacoes-cancelamento-saida-estoque) responde 401 "No message available" pra 0km.
// Corpo igual ao da seminova (best-effort: ajustar pelo erro real da SERPRO na 1ª chamada).
export const cancelarSaidaEstoqueZeroKm = (c: CancelamentoSaida, ctx?: RenaveLogCtx) =>
  call('POST', '/api/cancelamentos-saida-estoque-zero-km', { body: c, ctx });

export const pdfAtpvPorChassi = (chassi: string, ctx?: RenaveLogCtx) =>
  call('GET', '/api/pdf-atpv', { query: { chassi }, ctx });

// Entrada de seminova (veículo próprio) — passo 2 da sequência real da
// SERPRO: enviar a assinatura do VENDEDOR sobre o ATPV-e, confirmado no
// OpenAPI oficial (schema EnvioAssinaturaAtvp). É essa chamada que efetiva a
// transferência de propriedade no RENAVAM pro CNPJ do estabelecimento —
// sem ela, o "Termo de entrada do estoque" (passo 3) é rejeitado com
// "Proprietário do veículo deve ser um CNPJ ... diferente do estabelecimento
// solicitante" (achado real 2026-09-23). 4 formatos aceitos pela SERPRO,
// mutuamente exclusivos -- o caller manda só um.
export interface EnvioAssinaturaAtpv {
  idEstoque?: number;
  envioAssinaturaProprioPunhoAtpvPapelMoeda?: { fotoAtpvPapelMoedaAssinadoBase64: string };
  envioAssinaturaProprioPunhoAtpve?: { fotoAtpveAssinadoDeProprioPunhoBase64: string };
  envioAssinaturaQualificadaP7sSobreFotoAtpvPapelMoeda?: { assinaturaQualificadaP7sBase64: string };
  envioAssinaturaQualificadaP7sSobreXmlAtpve?: { assinaturaQualificadaP7sBase64: string };
}
export const enviarAssinaturaAtpv = (e: EnvioAssinaturaAtpv, ctx?: RenaveLogCtx) =>
  call('POST', '/api/atpv-assinatura-vendedor', { body: e, ctx });

// Passo 5 — Download do CRLV-e (documento já com a empresa como
// proprietária). Resposta (CrlveJson) já traz também
// `pdfCodigoSegurancaCrvBase64` — o PDF só com o código de segurança do CRV,
// fonte mais confiável que o OCR do documento anexado pelo usuário.
export const consultarCrlve = (placa: string, renavam: string, ctx?: RenaveLogCtx) =>
  call('GET', `/api/crlve/${placa}/${renavam}`, { ctx });
