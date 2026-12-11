// deno-lint-ignore-file no-explicit-any
// Importação de extrato OFX pelo WhatsApp (ferramenta importar_ofx), para a Conciliação do SISFIN.
// Mesma regra da tela (sisfin/src/routes/_authenticated/conciliacao.tsx):
//   - a conta bancária é identificada pelo número da conta (ACCTID) e pelo código do banco (BANKID) do arquivo;
//   - só acrescenta lançamentos que ainda não existem (extrato_dedup.ts); linhas já gravadas mantêm status e
//     conciliações e só ganham descrição/documento quando estavam em branco.
// Permissão (a mesma da tela, conferida aqui porque a gravação usa a service role): o número do WhatsApp precisa
// estar vinculado ao login (agente_dados_usuarios.user_roles_id), e esse login, num projeto do SISFIN, precisa ser
// master ou gerente com a aba Conciliação. Gerente só importa nas contas das empresas dele (user_empresas).
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { gravarSemDuplicar } from './extrato_dedup.ts';

/** Projetos do SISFIN (sisfin/src/config/projeto.ts). */
const PROJETOS_SISFIN = ['5e7efbc7-ddec-40dc-bc49-59850f46ef3b', 'f65be5d7-a0a0-4a81-9443-cb77f2deb15b'];
/** Abas do SISFIN (user_roles.abas vazio = todas). */
const ABA_CONCILIACAO = 'conciliacao';

// ---------------------------------------------------------------- leitura do arquivo (cópia de sisfin/src/lib/conciliacao/ofx.ts)
export type OfxConta = { bancoCodigo: string | null; agencia: string | null; conta: string | null };
export type OfxLancamento = { idExterno: string; data: string; valor: number; descricao: string | null; documento: string | null };
export type OfxExtrato = { conta: OfxConta; inicio: string | null; fim: string | null; lancamentos: OfxLancamento[] };

/** Parece OFX? (nome, tipo ou conteúdo) */
export function ehOfx(nome: string, mimetype: string, bytes: Uint8Array): boolean {
  if (/\.ofx$/i.test(nome) || /ofx/i.test(mimetype)) return true;
  const inicio = new TextDecoder('latin1').decode(bytes.slice(0, 2000));
  return /OFXHEADER|<OFX>/i.test(inicio);
}

// O arquivo vem quase sempre em Windows-1252 (cabeçalho CHARSET:1252); OFX 2.x costuma ser UTF-8.
export function textoOfx(bytes: Uint8Array): string {
  const cabecalho = new TextDecoder('latin1').decode(bytes.slice(0, 400));
  const utf8 = /ENCODING:\s*UTF-?8|encoding="utf-?8"|CHARSET:\s*UTF-?8/i.test(cabecalho);
  return new TextDecoder(utf8 ? 'utf-8' : 'windows-1252').decode(bytes);
}

function tag(bloco: string, nome: string): string | null {
  const m = new RegExp(`<${nome}>([^<\\r\\n]*)`, 'i').exec(bloco);
  const v = m?.[1]?.trim();
  return v ? v : null;
}
function dataOfx(v: string | null): string | null {
  const m = v ? /^(\d{4})(\d{2})(\d{2})/.exec(v) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function valorOfx(v: string | null): number | null {
  if (!v) return null;
  let t = v.replace(/\s/g, '');
  if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function parseOfx(texto: string): OfxExtrato {
  if (!/<OFX>/i.test(texto)) throw new Error('O arquivo não parece ser um extrato OFX.');
  const conta: OfxConta = { bancoCodigo: tag(texto, 'BANKID'), agencia: tag(texto, 'BRANCHID'), conta: tag(texto, 'ACCTID') };
  const lancamentos: OfxLancamento[] = [];
  for (const bruto of texto.split(/<STMTTRN>/i).slice(1)) {
    const bloco = bruto.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0];
    const data = dataOfx(tag(bloco, 'DTPOSTED'));
    let valor = valorOfx(tag(bloco, 'TRNAMT'));
    if (!data || valor == null || valor === 0) continue;
    const tipo = (tag(bloco, 'TRNTYPE') ?? '').toUpperCase();
    if (valor > 0 && ['DEBIT', 'PAYMENT', 'CHECK', 'FEE', 'SRVCHG', 'ATM', 'POS'].includes(tipo)) valor = -valor;
    const memo = tag(bloco, 'MEMO');
    const nome = tag(bloco, 'NAME');
    const descricao = [nome, memo].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ') || null;
    const documento = tag(bloco, 'CHECKNUM') ?? tag(bloco, 'REFNUM');
    const fitid = tag(bloco, 'FITID') ?? `${data}|${valor.toFixed(2)}|${descricao ?? ''}|${documento ?? ''}|${lancamentos.length}`;
    lancamentos.push({ idExterno: fitid, data, valor, descricao, documento });
  }
  return { conta, inicio: dataOfx(tag(texto, 'DTSTART')), fim: dataOfx(tag(texto, 'DTEND')), lancamentos };
}

/** Resumo para o modelo (sem os lançamentos, que podem ser milhares). */
export function resumoOfx(e: OfxExtrato) {
  const datas = e.lancamentos.map((l) => l.data).sort();
  const soma = (f: (v: number) => boolean) => Math.round(e.lancamentos.filter((l) => f(l.valor)).reduce((s, l) => s + l.valor, 0) * 100) / 100;
  return {
    banco_codigo: e.conta.bancoCodigo, agencia: e.conta.agencia, conta: e.conta.conta,
    periodo: { de: e.inicio ?? datas[0] ?? null, ate: e.fim ?? datas.at(-1) ?? null },
    lancamentos: e.lancamentos.length, total_entradas: soma((v) => v > 0), total_saidas: soma((v) => v < 0),
  };
}

// ---------------------------------------------------------------- conta de destino
type Conta = { id: string; empresa_id: string; banco: string; banco_codigo: string | null; numero_conta: string; cooperativa: string | null; empresas?: { nome: string } | null };
const digitos = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').replace(/^0+/, '');

/** Mesma busca da tela: do mais exato ao mais solto, usando o primeiro nível que achar alguma conta. */
function contaDoOfx(ofx: OfxConta, contas: Conta[]): Conta {
  const numOfx = digitos(ofx.conta);
  const bancoOfx = digitos(ofx.bancoCodigo);
  if (numOfx.length <= 2) throw new Error('o arquivo não informa o número da conta; importe pela tela de Conciliação, com a conta filtrada');
  const doBanco = contas.filter((c) => !bancoOfx || !digitos(c.banco_codigo) || digitos(c.banco_codigo) === bancoOfx);
  const semDv = (x: string) => x.slice(0, -1);
  const niveis: Array<(n: string) => boolean> = [
    (n) => n === numOfx,
    (n) => semDv(n) === numOfx || n === semDv(numOfx) || semDv(n) === semDv(numOfx),
    (n) => n.length > 2 && (numOfx.includes(semDv(n)) || n.includes(semDv(numOfx))),
  ];
  for (const nivel of niveis) {
    const achadas = doBanco.filter((c) => nivel(digitos(c.numero_conta)));
    if (achadas.length === 1) return achadas[0];
    if (achadas.length > 1) throw new Error(`a conta ${ofx.conta} do arquivo combina com mais de uma conta cadastrada; importe pela tela de Conciliação, com a conta filtrada`);
  }
  throw new Error(`a conta ${ofx.conta} do arquivo não está entre as contas bancárias que você acessa no SISFIN`);
}

// ---------------------------------------------------------------- permissão
/** Contas em que o usuário pode importar, ou o motivo de não poder. */
async function contasPermitidas(db: SupabaseClient, userRolesId: string | null): Promise<Conta[]> {
  if (!userRolesId) throw new Error('este número de WhatsApp não está vinculado a um login do SISFIN; peça ao administrador para fazer o vínculo');
  const { data: ref } = await db.from('user_roles').select('user_id').eq('id', userRolesId).maybeSingle();
  if (!ref?.user_id) throw new Error('o login vinculado a este número não foi encontrado; peça ao administrador para revisar o vínculo');
  const { data: roles } = await db.from('user_roles').select('app_role, abas').eq('user_id', ref.user_id).eq('ativo', true).in('projeto_id', PROJETOS_SISFIN);
  // Com mais de um registro (dois projetos do SISFIN), vale o nível mais alto (como em useAcesso).
  const peso = (r: string) => (r === 'master' ? 2 : r === 'gerente' ? 1 : 0);
  const melhor = (roles ?? []).reduce<{ app_role: string; abas: string[] | null } | null>((a, r: any) => (!a || peso(r.app_role) > peso(a.app_role) ? r : a), null);
  if (!melhor) throw new Error('você não tem acesso ao SISFIN');
  const master = melhor.app_role === 'master';
  const temAba = master || !melhor.abas?.length || melhor.abas.includes(ABA_CONCILIACAO);
  if (!temAba || peso(melhor.app_role) < 1) throw new Error('importar extrato exige acesso de edição à tela de Conciliação do SISFIN');

  let q = db.from('contas_bancarias').select('id, empresa_id, banco, banco_codigo, numero_conta, cooperativa, empresas(nome)').eq('ativo', true);
  if (!master) {
    const { data: emp } = await db.from('user_empresas').select('empresa_id').eq('user_id', ref.user_id);
    const ids = (emp ?? []).map((e: any) => e.empresa_id as string);
    if (!ids.length) throw new Error('nenhuma empresa está liberada para você no SISFIN');
    q = q.in('empresa_id', ids);
  }
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Conta[];
}

// ---------------------------------------------------------------- importação
export async function importarOfx(db: SupabaseClient, opts: { arquivoId: number; chave: string; userRolesId: string | null }) {
  const { data: arq } = await db.from('agente_dados_ofx').select('id, nome_arquivo, conteudo, importado_em, resultado')
    .eq('id', opts.arquivoId).eq('chave_telefone', opts.chave).maybeSingle();
  if (!arq) throw new Error('arquivo OFX não encontrado nesta conversa; peça para o usuário enviar o arquivo de novo');

  const contas = await contasPermitidas(db, opts.userRolesId);
  const extrato = parseOfx(arq.conteudo);
  if (!extrato.lancamentos.length) throw new Error('o arquivo não tem lançamentos');
  const conta = contaDoOfx(extrato.conta, contas);

  const linhas = extrato.lancamentos.map((l) => ({
    conta_bancaria_id: conta.id, data: l.data, valor: l.valor, descricao: l.descricao, documento: l.documento, id_externo: l.idExterno, origem: 'ofx',
  }));
  const { novas, repetidas, casadas } = await gravarSemDuplicar(db, conta.id, linhas);
  let atualizadas = 0;
  for (const { linha, gravada } of casadas) {
    const mudar: Record<string, string> = {};
    if (!gravada.descricao?.trim() && linha.descricao?.trim()) mudar.descricao = linha.descricao;
    if (!gravada.documento?.trim() && linha.documento?.trim()) mudar.documento = linha.documento;
    if (!Object.keys(mudar).length) continue;
    const { error } = await db.from('extrato_lancamentos').update({ ...mudar, updated_at: new Date().toISOString() }).eq('id', gravada.id);
    if (error) throw new Error(error.message);
    atualizadas++;
  }

  const resultado = {
    conta: `${conta.empresas?.nome ?? ''} · ${conta.banco} · ${conta.cooperativa ? `Ag. ${conta.cooperativa} · ` : ''}Conta ${conta.numero_conta}`,
    periodo: resumoOfx(extrato).periodo,
    lancamentos_no_arquivo: linhas.length, novos: novas, ja_existiam: repetidas, completados_com_descricao_ou_documento: atualizadas,
    importado_antes: arq.importado_em ? true : false,
  };
  await db.from('agente_dados_ofx').update({ importado_em: new Date().toISOString(), conta_bancaria_id: conta.id, resultado }).eq('id', arq.id);
  return resultado;
}
