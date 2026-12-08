// deno-lint-ignore-file no-explicit-any
// Ferramenta gerar_folha_ponto: busca os dados de ponto pela porta somente leitura do banco
// (agente_consultar — a alçada do usuário vale igual) e gera o PDF no padrão do HCM
// (folha_ponto.ts, mesmo arquivo do HCM). Uma página por colaborador.
import { montarFolhaPonto, gerarFolhaPontoPdf, nomeArquivoFolhaPonto, type PaginaFolhaPonto } from './folha_ponto.ts';
import { LOGO_299_PNG, DM_SANS_400, DM_SANS_500, DM_SANS_700 } from './manual_assets.ts';
import { DUCATI_PNG } from './folha_ponto_assets.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bytes64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
let recursos: Parameters<typeof gerarFolhaPontoPdf>[1] | null = null;

const feriadosCache: Record<number, { date: string; name: string }[]> = {};
async function feriadosDoAno(ano: number) {
  if (feriadosCache[ano]) return feriadosCache[ano];
  try {
    const res = await fetch(`https://brasilapi.com.br/api/feriados/v1/${ano}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const lista = (await res.json()) as { date: string; name: string }[];
    return (feriadosCache[ano] = lista.map((f) => ({ date: f.date, name: f.name })));
  } catch (e) {
    console.warn('feriados indisponíveis (BrasilAPI):', e);
    return [];
  }
}

export interface ResultadoFolhaPonto {
  paginas: number;
  nomes: string[];
  nome: string;
  bytes?: Uint8Array;
  sql: string;
  aviso?: string;
}

/** `consultar` = consulta pela porta do agente (já com a alçada do usuário). */
export async function gerarFolhasPonto(consultar: (sql: string) => Promise<Record<string, unknown>[]>, inp: any): Promise<ResultadoFolhaPonto> {
  const m = /^(\d{4})-(\d{2})$/.exec(String(inp?.mes ?? ''));
  if (!m || +m[2] < 1 || +m[2] > 12) throw new Error('mes deve ser AAAA-MM');
  const ano = +m[1], mes = +m[2];
  const ids: string[] = [...new Set<string>((Array.isArray(inp?.funcionario_ids) ? inp.funcionario_ids : []).map(String).filter((x: string) => UUID.test(x)))].slice(0, 60);
  if (!ids.length) throw new Error('informe funcionario_ids (uuid de funcionarios_hcm)');

  // Janela operacional do mês: 03:00 SP do dia 1 até 03:00 SP do dia 1 do mês seguinte (mesma regra do HCM).
  const de = new Date(Date.UTC(ano, mes - 1, 1, 6)).toISOString();
  const ate = new Date(Date.UTC(ano, mes, 1, 6)).toISOString();
  const fimISO = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
  // Uma linha por colaborador (batidas agregadas), para não esbarrar no limite de linhas da consulta.
  const sql = `select f.id, f.nome, f.matricula, f.departamento, f.cargo, f.jornada_semana, f.jornada_sabado, f.carga_horaria_semanal,
  (select coalesce(json_agg(json_build_object('registrado_em', p.registrado_em, 'tipo', p.tipo) order by p.registrado_em, p.id), '[]'::json)
     from pontos p where f.usuario_id is not null and p.user_id = f.usuario_id and p.registrado_em >= '${de}' and p.registrado_em < '${ate}') as pontos,
  (select coalesce(json_agg(json_build_object('dados_json', h.dados_json)), '[]'::json) from folhas_ponto_hcm h where h.funcionario_id = f.id) as folhas,
  (select coalesce(json_agg(json_build_object('data_inicio', a.data_inicio, 'data_fim', a.data_fim, 'dia_integral', a.dia_integral, 'hora_inicio', a.hora_inicio, 'hora_fim', a.hora_fim)), '[]'::json)
     from solicitacoes_atestado_hcm a where a.funcionario_id = f.id and a.status <> 'reprovado' and a.data_inicio <= '${fimISO}' and a.data_fim >= '${ano}-${m[2]}-01') as atestados,
  (select coalesce(json_agg(json_build_object('data_inicio', x.data_inicio, 'data_fim', x.data_fim)), '[]'::json)
     from solicitacoes_ferias_hcm x where x.funcionario_id = f.id and x.status in ('aprovado', 'aprovado_dp') and x.data_inicio <= '${fimISO}' and x.data_fim >= '${ano}-${m[2]}-01') as ferias
from funcionarios_hcm f where f.id in (${ids.map((i) => `'${i}'`).join(', ')})`;
  const linhas = await consultar(sql);
  const porId = new Map(linhas.map((l) => [String(l.id), l as any]));
  const faltando = ids.filter((i) => !porId.has(i));
  const aviso = faltando.length ? `${faltando.length} colaborador(es) não encontrado(s) ou fora da alçada do usuário — ficaram de fora.` : undefined;
  if (!porId.size) return { paginas: 0, nomes: [], nome: '', sql, aviso };

  const feriados = await feriadosDoAno(ano);
  const hojeISO = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const paginas: PaginaFolhaPonto[] = ids.filter((i) => porId.has(i)).map((i) => {
    const l = porId.get(i);
    return montarFolhaPonto({
      funcionario: l,
      ano, mes,
      pontos: l.pontos ?? [],
      folhas: l.folhas ?? [],
      atestados: l.atestados ?? [],
      ferias: l.ferias ?? [],
      feriados,
      hojeISO,
    });
  });

  recursos ??= {
    fonte400: bytes64(DM_SANS_400), fonte500: bytes64(DM_SANS_500), fonte700: bytes64(DM_SANS_700),
    logo299: bytes64(LOGO_299_PNG), ducati: bytes64(DUCATI_PNG),
  };
  const bytes = await gerarFolhaPontoPdf(paginas, recursos);
  return { paginas: paginas.length, nomes: paginas.map((p) => p.nome), nome: nomeArquivoFolhaPonto(paginas), bytes, sql, aviso };
}
