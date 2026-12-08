// deno-lint-ignore-file no-explicit-any
/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Folha de ponto mensal — padrão visual dos manuais do Setor de Inteligência
 * (A4, DM Sans, faixa azul-marinho com logos 299 + Ducati, KPIs, tabela do mês,
 * nota "Como ler." e assinaturas). Uma página por colaborador; vários
 * colaboradores saem em páginas separadas do mesmo PDF.
 *
 * O MESMO arquivo existe no HCM (src/lib/folhaPonto.ts) e no agente Cérebro
 * (supabase/functions/agente-dados/folha_ponto.ts) — só muda o import do
 * pdf-lib. Ao alterar um, copie para o outro.
 *
 * As regras de cálculo são as do relatório de ponto do HCM
 * (montarRelatorioPonto / pontosParaMarcacoes): dia operacional SP -3h,
 * merge com a folha importada do Dixi, férias, atestados, atraso > 15 min.
 */
import { PDFDocument, PDFFont, PDFPage, rgb, setCharacterSpacing } from 'npm:pdf-lib@1.17.1';
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';

// ================================================================ entrada
export interface FuncionarioFolha {
  id?: string;
  nome: string;
  matricula?: string | null;
  departamento?: string | null;
  cargo?: string | null;
  jornada_semana?: string | null;
  jornada_sabado?: string | null;
  carga_horaria_semanal?: number | null;
}
export interface PontoBruto { registrado_em: string; tipo: string }
export interface FolhaImportada { dados_json: unknown }
export interface AtestadoFolha { data_inicio: string | null; data_fim: string | null; dia_integral: boolean | null; hora_inicio: string | null; hora_fim: string | null }
export interface FeriasFolha { data_inicio: string | null; data_fim: string | null }
export interface FeriadoFolha { date: string; name: string }

export interface DadosFolhaPonto {
  funcionario: FuncionarioFolha;
  ano: number;
  /** 1–12 */
  mes: number;
  /** linhas de folhas_ponto_hcm (histórico importado do Dixi) */
  folhas?: FolhaImportada[];
  /** linhas de pontos do usuário (app novo), qualquer ordem */
  pontos?: PontoBruto[];
  /** solicitacoes_atestado_hcm com status <> reprovado */
  atestados?: AtestadoFolha[];
  /** solicitacoes_ferias_hcm aprovadas (aprovado / aprovado_dp) */
  ferias?: FeriasFolha[];
  /** feriados nacionais (BrasilAPI) do ano */
  feriados?: FeriadoFolha[];
  /** hoje (AAAA-MM-DD, fuso SP); dias depois disso ficam em branco */
  hojeISO?: string;
}

// ================================================================ saída do cálculo
export type TipoTag = 'ok' | 'okl' | 'warn' | 'bad' | 'sis' | 'neu';
export interface DiaFolha {
  dataISO: string;
  dia: number;
  dow: number;
  marcacoes: string[];
  trabalhadas: string;
  carga: string;
  tag: { texto: string; tipo: TipoTag } | null;
  /** off = fim de semana/feriado/ausência; miss = dia útil sem batida; bad = batida incompleta/falta */
  classe: '' | 'off' | 'miss' | 'bad';
}
export interface PaginaFolhaPonto {
  nome: string;
  cargo: string;
  matricula: string;
  departamento: string;
  jornadaSemana: string;
  jornadaSabado: string;
  ano: number;
  mes: number;
  fromISO: string;
  toISO: string;
  dias: DiaFolha[];
  kpis: {
    diasTrabalhados: number;
    diasContrato: number;
    horasTrabalhadas: string;
    extras: string;
    saldo: string;
    atrasos: number;
    incompletas: number;
  };
}

// ================================================================ utilidades de horário
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const SP_OFFSET_MS = 3 * 60 * 60 * 1000;
const pad = (n: number) => String(n).padStart(2, '0');
const dowISO = (iso: string) => new Date(iso + 'T12:00:00Z').getUTCDay();
const toMin = (s?: string | null) => { const m = /^(\d+):(\d+)$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : null; };
const hhmm = (min: number) => `${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.round(Math.abs(min) % 60))}`;
const br = (iso: string) => iso.split('-').reverse().join('/');

/** "HH:MM - HH:MM" → carga diária líquida em minutos (desconta intervalo CLT). Igual ao HCM. */
export function parseJornadaCargaMin(texto?: string | null): number | null {
  if (!texto) return null;
  const m = texto.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const inicio = +m[1] * 60 + +m[2];
  let fim = +m[3] * 60 + +m[4];
  if (fim <= inicio) fim += 24 * 60;
  const span = fim - inicio;
  const intervalo = span > 360 ? 60 : span > 240 ? 15 : 0;
  return Math.max(0, span - intervalo);
}
const cargaDiariaPelaSemanal = (s: number) => (s <= 40 ? s / 5 : 8);

/** Dia operacional: SP (-03:00) com 3 h de tolerância noturna — mesma regra do índice da tabela pontos. */
function diaOperacionalISO(registradoEm: string) {
  return new Date(new Date(registradoEm).getTime() - 2 * SP_OFFSET_MS).toISOString().slice(0, 10);
}
function horaSP(registradoEm: string) {
  const d = new Date(new Date(registradoEm).getTime() - SP_OFFSET_MS);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
function calcularTrabalhadas(marcacoes: string[]): string {
  if (marcacoes.length < 2) return '—';
  let total = 0;
  for (let i = 0; i < marcacoes.length - 1; i += 2) total += toMin(marcacoes[i + 1])! - toMin(marcacoes[i])!;
  return total <= 0 ? '—' : hhmm(total);
}

interface Marc { marcacoes: string[]; trabalhadas: string; ocorrencias: string }
function pontosParaMarcacoes(pontos: PontoBruto[]): Map<string, Marc> {
  const porDia = new Map<string, Record<string, PontoBruto>>();
  for (const p of pontos) {
    const dia = diaOperacionalISO(p.registrado_em);
    const g = porDia.get(dia) ?? {};
    if (['entrada', 'intervalo', 'retorno', 'saida'].includes(p.tipo)) g[p.tipo] = p;
    porDia.set(dia, g);
  }
  const out = new Map<string, Marc>();
  for (const [dia, g] of porDia) {
    const marcacoes = ['entrada', 'intervalo', 'retorno', 'saida'].filter((t) => g[t]).map((t) => horaSP(g[t].registrado_em));
    const trabalhadas = calcularTrabalhadas(marcacoes);
    out.set(dia, { marcacoes, trabalhadas, ocorrencias: trabalhadas === '—' ? 'Marcação incompleta' : '' });
  }
  return out;
}

/** Nomes dos feriados nacionais como aparecem na folha (a BrasilAPI devolve alguns em minúsculas). */
const NOME_FERIADO: Record<string, string> = {
  'confraternização mundial': 'Confraternização Universal', 'carnaval': 'Carnaval', 'sexta-feira santa': 'Sexta-feira Santa',
  'tiradentes': 'Tiradentes', 'dia do trabalho': 'Dia do Trabalho', 'corpus christi': 'Corpus Christi',
  'independência do brasil': 'Independência do Brasil', 'nossa senhora aparecida': 'Nossa Senhora Aparecida',
  'finados': 'Finados', 'proclamação da república': 'Proclamação da República', 'dia da consciência negra': 'Consciência Negra', 'natal': 'Natal',
};
const nomeFeriado = (n: string) => NOME_FERIADO[n.trim().toLowerCase()] ?? n;

const noPeriodo = (iso: string, a: string | null, b: string | null) => !!a && !!b && iso >= a.slice(0, 10) && iso <= b.slice(0, 10);

/** Mesma regra de calcularLinha do HCM. */
function ocorrenciaDoDia(iso: string, m: Marc, carga: string, atestados: AtestadoFolha[], ferias: FeriasFolha[]): Marc & { carga: string } {
  const base = { marcacoes: m.marcacoes || [], trabalhadas: m.trabalhadas, carga };
  if (ferias.some((f) => noPeriodo(iso, f.data_inicio, f.data_fim))) return { ...base, carga: '00:00', trabalhadas: '—', marcacoes: [], ocorrencias: 'Férias' };
  const at = atestados.find((a) => noPeriodo(iso, a.data_inicio, a.data_fim));
  if (at) {
    if (at.dia_integral) return { ...base, trabalhadas: carga, ocorrencias: 'Atestado Médico (Integral)' };
    return { ...base, ocorrencias: `Atestado Médico (${at.hora_inicio}–${at.hora_fim})` };
  }
  if (m.ocorrencias && m.ocorrencias.includes('incompleta')) return { ...base, ocorrencias: m.ocorrencias };
  if (!m.trabalhadas || m.trabalhadas === '—') return { ...base, ocorrencias: 'Falta' };
  const t = toMin(m.trabalhadas), c = toMin(carga);
  if (t == null || c == null) return { ...base, ocorrencias: 'Marcação incompleta' };
  const diff = t - c;
  if (diff > 0) return { ...base, ocorrencias: `Hora extra ${hhmm(diff)}` };
  if (diff < -15) return { ...base, ocorrencias: `Atraso ${Math.abs(diff)}min` };
  return { ...base, ocorrencias: '' };
}

// ================================================================ cálculo da página
export function montarFolhaPonto(d: DadosFolhaPonto): PaginaFolhaPonto {
  const { ano, mes, funcionario: f } = d;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const fromISO = `${ano}-${pad(mes)}-01`, toISO = `${ano}-${pad(mes)}-${pad(ultimo)}`;
  const hojeISO = d.hojeISO ?? new Date(Date.now() - SP_OFFSET_MS).toISOString().slice(0, 10);
  const atestados = d.atestados ?? [], ferias = d.ferias ?? [];
  const feriados = new Map((d.feriados ?? []).map((x) => [x.date, nomeFeriado(x.name)]));

  const cargaSemanaMin = parseJornadaCargaMin(f.jornada_semana) ?? cargaDiariaPelaSemanal(f.carga_horaria_semanal ?? 44) * 60;
  const cargaSabadoMin = parseJornadaCargaMin(f.jornada_sabado);

  // folha importada (Dixi) + batidas ao vivo (prioridade para as batidas)
  const merged = new Map<string, Marc>();
  for (const fo of d.folhas ?? []) {
    for (const m of Array.isArray(fo.dados_json) ? (fo.dados_json as any[]) : []) {
      if (m?.dataISO >= fromISO && m?.dataISO <= toISO) merged.set(m.dataISO, { marcacoes: m.marcacoes || [], trabalhadas: m.trabalhadas, ocorrencias: m.ocorrencias || '' });
    }
  }
  for (const [dia, m] of pontosParaMarcacoes(d.pontos ?? [])) if (dia >= fromISO && dia <= toISO) merged.set(dia, m);

  let atrasos = 0, incompletas = 0, extrasMin = 0, debitoMin = 0, diasContrato = 0, diasTrab = 0, totalTrab = 0;
  const dias: DiaFolha[] = [];
  for (let dia = 1; dia <= ultimo; dia++) {
    const iso = `${ano}-${pad(mes)}-${pad(dia)}`;
    const dow = dowISO(iso);
    if (dow !== 0 && !feriados.has(iso)) diasContrato++;
    const bruto = merged.get(iso);

    // linha calculada (mesmas regras do relatório do HCM)
    let l: (Marc & { carga: string }) | null = null;
    if (bruto) {
      if (dow === 0) l = { marcacoes: [], trabalhadas: '—', carga: 'Folga', ocorrencias: 'Folga' };
      else if (dow === 6 && cargaSabadoMin === null) l = { marcacoes: bruto.marcacoes || [], trabalhadas: bruto.trabalhadas, carga: 'Folga', ocorrencias: 'Folga (sem jornada de sábado cadastrada)' };
      else l = ocorrenciaDoDia(iso, bruto, hhmm(dow === 6 ? cargaSabadoMin! : cargaSemanaMin), atestados, ferias);
    }

    // KPIs (iguais ao HCM)
    if (l && !/Folga|Atestado|Férias/.test(l.ocorrencias)) {
      if (l.ocorrencias.includes('Atraso')) atrasos++;
      if (l.ocorrencias.includes('incompleta') || l.ocorrencias === 'Falta') incompletas++;
      if (l.ocorrencias.includes('extra')) { const x = toMin(/(\d{2}:\d{2})/.exec(l.ocorrencias)?.[1]); if (x) extrasMin += x; }
      const t = toMin(l.trabalhadas), c = toMin(l.carga);
      if (t != null && c != null && t < c) debitoMin += c - t;
    }

    const marc = ['', '', '', ''];
    let trab = '—', carga = '—', tag: DiaFolha['tag'] = null, classe: DiaFolha['classe'] = '';
    const ausencia = !bruto ? (ferias.some((x) => noPeriodo(iso, x.data_inicio, x.data_fim)) ? 'Férias'
      : atestados.some((x) => noPeriodo(iso, x.data_inicio, x.data_fim)) ? 'Atestado Médico' : '') : '';
    if (l && l.marcacoes.length) {
      l.marcacoes.slice(0, 4).forEach((m, i) => (marc[i] = m));
      trab = l.trabalhadas; carga = l.carga;
      const t = toMin(trab);
      if (t != null) { totalTrab += t; diasTrab++; }
      const oc = l.ocorrencias || '';
      if (oc.includes('extra')) tag = { texto: oc.replace('Hora extra', 'Extra +'), tipo: 'ok' };
      else if (oc.includes('Atraso')) tag = { texto: oc, tipo: 'warn' };
      else if (oc.includes('incompleta') || oc === 'Falta') { tag = { texto: oc, tipo: 'bad' }; classe = 'bad'; }
      else if (oc.startsWith('Folga (sem jornada')) tag = { texto: 'Sábado · sem jornada', tipo: 'neu' };
      else if (oc) tag = { texto: oc, tipo: 'neu' };
      else tag = { texto: 'Regular', tipo: 'okl' };
    } else if (l && /Férias|Atestado/.test(l.ocorrencias)) { tag = { texto: l.ocorrencias, tipo: 'sis' }; classe = 'off'; }
    else if (ausencia) { tag = { texto: ausencia, tipo: 'sis' }; classe = 'off'; }
    else if (feriados.has(iso)) { tag = { texto: `Feriado · ${feriados.get(iso)}`, tipo: 'sis' }; classe = 'off'; }
    else if (dow === 0 || (dow === 6 && cargaSabadoMin === null)) { tag = { texto: dow === 0 ? 'Folga' : 'Sábado · sem jornada', tipo: 'neu' }; classe = 'off'; }
    else if (iso >= hojeISO) classe = 'off'; // hoje (ainda em andamento) e dias futuros ficam em branco
    else { tag = { texto: 'Sem marcação', tipo: 'bad' }; classe = 'miss'; }
    dias.push({ dataISO: iso, dia, dow, marcacoes: marc, trabalhadas: trab, carga, tag, classe });
  }

  return {
    nome: f.nome,
    cargo: f.cargo || '',
    matricula: f.matricula || '—',
    departamento: f.departamento || '—',
    jornadaSemana: f.jornada_semana || `${hhmm(cargaSemanaMin)} (derivado da carga semanal)`,
    jornadaSabado: f.jornada_sabado || '—',
    ano, mes, fromISO, toISO, dias,
    kpis: {
      diasTrabalhados: diasTrab,
      diasContrato,
      horasTrabalhadas: hhmm(totalTrab),
      extras: hhmm(extrasMin),
      saldo: debitoMin > 0 ? `-${hhmm(debitoMin)}` : '00:00',
      atrasos,
      incompletas,
    },
  };
}

// ================================================================ desenho (A4; medidas em mm tiradas do HTML de referência)
export interface RecursosFolhaPonto {
  /** DM Sans 400 / 500 / 700 (TTF) */
  fonte400: Uint8Array;
  fonte500: Uint8Array;
  fonte700: Uint8Array;
  /** logo 299 IMPORTS (PNG transparente, para fundo escuro) */
  logo299: Uint8Array;
  /** escudo Ducati (PNG transparente) */
  ducati: Uint8Array;
}

const PT = 72 / 25.4;              // mm → pt
const PW = 595.28, PH = 841.89;    // A4
const Z = 0.92;                    // o HTML de referência é impresso com zoom .92
const fs = (cssPt: number) => cssPt * Z;
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  navy: hex('#232838'), creme: hex('#F1EFEA'), alt: hex('#EBE6E0'), laranja: hex('#C8551E'), laranjaClaro: hex('#E99A5C'),
  chip: hex('#2E3346'), chipTexto: hex('#E6E6EA'), branco: hex('#FFFFFF'), tituloHero: hex('#F3F1EC'), sub: hex('#C9CBD3'),
  sep: hex('#4A5068'), borda: hex('#E4DFD6'), kl: hex('#6A6A72'), mut: hex('#8A8A92'), pos: hex('#23824A'), neg: hex('#B5521D'),
  th: hex('#3A3D48'), linha: hex('#F0ECE6'), offBg: hex('#FAF8F5'), offTxt: hex('#A3A099'), offData: hex('#8A8780'), missBg: hex('#FDF1EC'),
  nota: hex('#3A3D48'), assinatura: hex('#8A8780'), assTxt: hex('#5B5D66'), rodape: hex('#9A968F'),
};
const TAGS: Record<TipoTag, { bg: any; fg: any; peso: 'b' | 'b6' }> = {
  ok: { bg: hex('#DDF1E3'), fg: hex('#23824A'), peso: 'b' },
  okl: { bg: hex('#EEF6F0'), fg: hex('#5B8C6B'), peso: 'b6' },
  warn: { bg: hex('#FBE3D4'), fg: hex('#B5521D'), peso: 'b' },
  bad: { bg: hex('#F9DCD6'), fg: hex('#B3261E'), peso: 'b' },
  sis: { bg: hex('#E3E9F6'), fg: hex('#2F55A4'), peso: 'b' },
  neu: { bg: hex('#ECECEE'), fg: hex('#6B6E78'), peso: 'b6' },
};
const PX = 0.2646 * Z;             // 1px do CSS em mm (com zoom)
const ESQ = 12.89, LARG = 184.39;  // margem esquerda e largura útil (mm)
const COLS = [8, 7, 10, 10, 10, 10, 9, 9, 27];
const TH = ['Data', 'Dia', 'Entrada', 'Intervalo', 'Retorno', 'Saída', 'Trab.', 'Carga', 'Ocorrência'];
const LINHAS_REF = 145.6;          // altura das 30 linhas do mês de referência (mm)
const ROW_REF = 4.853;
// O DM Sans do navegador (eixo opsz) fica mais justo no título grande; -0.048em reproduz a largura do HTML (-0.02em).
const LS_H1 = -0.048;

interface Ctx { n: PDFFont; m: PDFFont; b: PDFFont; b6: PDFFont }

/** Linha de base para centralizar o texto numa caixa de linha (top/h em mm, tamanho em pt) → y do PDF. */
function base(f: PDFFont, size: number, topMM: number, hMM: number) {
  const asc = f.heightAtSize(size, { descender: false });
  const tot = f.heightAtSize(size);
  return PH - (topMM * PT + (hMM * PT - tot) / 2 + asc);
}
const larg = (f: PDFFont, s: string, size: number, ls = 0) => f.widthOfTextAtSize(s, size) + ls * size * [...s].length;
function texto(page: PDFPage, s: string, xMM: number, y: number, size: number, f: PDFFont, cor: any, ls = 0) {
  if (!s) return;
  if (ls) page.pushOperators(setCharacterSpacing(ls * size));
  page.drawText(s, { x: xMM * PT, y, size, font: f, color: cor });
  if (ls) page.pushOperators(setCharacterSpacing(0));
}
/** Retângulo com raios por canto (mm), coordenadas a partir do topo. */
function caixa(page: PDFPage, x: number, y: number, w: number, h: number, r: number | [number, number, number, number], cor?: any, borda?: any) {
  const [tl, tr, brr, bl] = (Array.isArray(r) ? r : [r, r, r, r]).map((v) => Math.max(0, Math.min(v, w / 2, h / 2)) * PT);
  let X = x * PT, Y = y * PT, W = w * PT, H = h * PT;
  if (borda) { const i = (PX * PT) / 2; X += i; Y += i; W -= 2 * i; H -= 2 * i; }
  const p = `M ${X + tl} ${Y} H ${X + W - tr} ${tr ? `A ${tr} ${tr} 0 0 1 ${X + W} ${Y + tr}` : ''} V ${Y + H - brr} ${brr ? `A ${brr} ${brr} 0 0 1 ${X + W - brr} ${Y + H}` : ''} H ${X + bl} ${bl ? `A ${bl} ${bl} 0 0 1 ${X} ${Y + H - bl}` : ''} V ${Y + tl} ${tl ? `A ${tl} ${tl} 0 0 1 ${X + tl} ${Y}` : ''} Z`;
  const o: any = { x: 0, y: PH };
  if (cor) o.color = cor;
  if (borda) { o.borderColor = borda; o.borderWidth = PX * PT; }
  page.drawSvgPath(p, o);
}
const retangulo = (page: PDFPage, x: number, y: number, w: number, h: number, cor: any) =>
  page.drawRectangle({ x: x * PT, y: PH - (y + h) * PT, width: w * PT, height: h * PT, color: cor });

/** Quebra simples por palavras, com trechos em **negrito** (cor própria). */
function quebrar(ctx: Ctx, partes: { t: string; f: PDFFont; cor: any }[], size: number, maxMM: number) {
  const linhas: { t: string; f: PDFFont; cor: any; x: number }[][] = [[]];
  let w = 0;
  const esp = ctx.n.widthOfTextAtSize(' ', size);
  for (const p of partes) {
    for (const pal of p.t.split(/ +/).filter(Boolean)) {
      const wp = p.f.widthOfTextAtSize(pal, size);
      const atual = linhas[linhas.length - 1];
      const x = atual.length ? w + esp : 0;
      if (atual.length && x + wp > maxMM * PT) { linhas.push([{ ...p, t: pal, x: 0 }]); w = wp; }
      else { atual.push({ ...p, t: pal, x }); w = x + wp; }
    }
  }
  return linhas;
}

function desenharPagina(pdf: PDFDocument, ctx: Ctx, imgs: { l299: any; duc: any }, pg: PaginaFolhaPonto, geradoEm: string) {
  const page = pdf.addPage([PW, PH]);
  retangulo(page, 0, 0, 210, 297, C.creme);

  // ---------------- faixa (hero)
  const chips: { label: string; valor?: string }[] = [];
  if (pg.cargo) chips.push({ label: pg.cargo });
  chips.push({ label: 'Matrícula', valor: pg.matricula || '—' });
  chips.push({ label: 'Departamento', valor: pg.departamento || '—' });
  chips.push({ label: 'Seg–Sex', valor: pg.jornadaSemana });
  chips.push({ label: 'Sábado', valor: !pg.jornadaSabado || pg.jornadaSabado.startsWith('Sem') ? '—' : pg.jornadaSabado });
  const sChip = fs(8.5), padChip = 3.6 * Z, gapChip = 2.2 * Z, hChip = 6.39;
  const larguraChip = (c: typeof chips[number]) => (larg(ctx.n, c.label, sChip) + (c.valor ? larg(ctx.n, ' ', sChip) + larg(ctx.b6, c.valor, sChip) : 0)) / PT + 2 * padChip;
  const posChips: { c: typeof chips[number]; x: number; y: number; w: number }[] = [];
  let cx = ESQ, cy = 35.1;
  for (const c of chips) {
    const w = larguraChip(c);
    if (cx > ESQ && cx + w > ESQ + LARG) { cx = ESQ; cy += hChip + gapChip; }
    posChips.push({ c, x: cx, y: cy, w });
    cx += w + gapChip;
  }
  const dy = cy - 35.1;               // linhas extras de chips empurram o resto para baixo
  const heroH = 47.93 + dy;
  retangulo(page, 0, 0, 210, heroH, C.navy);

  // logos: 299 | escudo Ducati
  page.drawImage(imgs.l299, { x: 153.08 * PT, y: PH - (7.36 + 17.9) * PT, width: 24.86 * PT, height: 17.9 * PT });
  retangulo(page, 182.08, 11.25, PX, 10.12, C.sep);
  const ducH = 11.51, ducW = ducH * (imgs.duc.width / imgs.duc.height);
  page.drawImage(imgs.duc, { x: 186.46 * PT, y: PH - (10.56 + ducH) * PT, width: ducW * PT, height: ducH * PT });

  texto(page, 'DEPARTAMENTO PESSOAL · FOLHA DE PONTO', ESQ, base(ctx.b, fs(8.5), 7.82, 3.44), fs(8.5), ctx.b, C.laranjaClaro, 0.22);
  let sH1 = fs(25);
  const maxH1 = (153.08 - 5 - ESQ) * PT;
  while (sH1 > 12 && larg(ctx.b, pg.nome, sH1, LS_H1) > maxH1) sH1 -= 0.5;
  texto(page, pg.nome, ESQ, base(ctx.b, sH1, 14.03, 10.59), sH1, ctx.b, C.tituloHero, LS_H1);
  texto(page, `Espelho de ponto de ${MESES[pg.mes - 1]} de ${pg.ano} · ${br(pg.fromISO)} a ${br(pg.toISO)}`, ESQ, base(ctx.n, fs(10.5), 26.46, 4.5), fs(10.5), ctx.n, C.sub);
  for (const { c, x, y, w } of posChips) {
    caixa(page, x, y, w, hChip, hChip / 2, C.chip);
    const yb = base(ctx.n, sChip, y, hChip);
    texto(page, c.label, x + padChip, yb, sChip, ctx.n, C.chipTexto);
    if (c.valor) texto(page, c.valor, x + padChip + (larg(ctx.n, c.label + ' ', sChip)) / PT, yb, sChip, ctx.b6, C.branco);
  }

  // ---------------- indicadores
  const sSec = fs(8);
  texto(page, 'INDICADORES DO MÊS', ESQ, base(ctx.b, sSec, 52.53 + dy, 3.44), sSec, ctx.b, C.laranja, 0.22);
  const k = pg.kpis;
  const kpis: { v: string; extra?: string; cor?: any; l: [string, string] }[] = [
    { v: String(k.diasTrabalhados), extra: ` / ${k.diasContrato}`, l: ['Dias trabalhados', '/ dias de contrato'] },
    { v: k.horasTrabalhadas, l: ['Horas trabalhadas', 'no período'] },
    { v: `+${k.extras}`, cor: C.pos, l: ['Horas extras', 'no período'] },
    { v: k.saldo, cor: k.saldo.startsWith('-') ? C.neg : undefined, l: ['Horas abaixo', 'da carga (saldo BH)'] },
    { v: `${k.atrasos} `, extra: `/ ${k.incompletas}`, l: ['Atrasos / marcações', 'incompletas'] },
  ];
  const sV = fs(15), sVx = fs(10), sL = fs(7.4), lhL = 7.4 * Z * 1.3 / PT;
  kpis.forEach((kp, i) => {
    const x = ESQ + i * 37.43, y = 58.74 + dy;
    caixa(page, x, y, 34.67, 18.83, 10 * PX, C.branco, C.borda);
    const xi = x + 3.39, yb = base(ctx.b, sV, 61.39 + dy, 6.36);
    texto(page, kp.v, xi, yb, sV, ctx.b, kp.cor ?? C.navy, -0.01);
    if (kp.extra) texto(page, kp.extra, xi + larg(ctx.b, kp.v, sV, -0.01) / PT, yb, sVx, ctx.b, C.mut);
    kp.l.forEach((t, j) => texto(page, t, xi, base(ctx.n, sL, 68.67 + dy + j * lhL, lhL), sL, ctx.n, C.kl));
  });

  // ---------------- tabela
  texto(page, 'BATIDAS DO PERÍODO', ESQ, base(ctx.b, sSec, 82.17 + dy, 3.44), sSec, ctx.b, C.laranja, 0.22);
  const n = pg.dias.length;
  const rowH = Math.min(ROW_REF, (LINHAS_REF - dy) / n);
  const cardY = 88.37 + dy, inX = ESQ + PX, inW = LARG - 2 * PX, thY = cardY + PX, thH = 7.73;
  const cardH = 2 * PX + thH + n * rowH;
  const rIn = 12 * PX - PX;
  caixa(page, ESQ, cardY, LARG, cardH, 12 * PX, C.branco);
  caixa(page, inX, thY, inW, thH, [rIn, rIn, 0, 0], C.alt);
  const colX: number[] = [];
  let acc = inX;
  for (const p of COLS) { colX.push(acc); acc += (inW * p) / 100; }
  const colW = (i: number) => (inW * COLS[i]) / 100;
  const padCel = 2 * Z;
  const sTh = fs(7.6), sTd = fs(8.1), sTag = fs(6.8);
  TH.forEach((t, i) => {
    const yb = base(ctx.b, sTh, thY, thH);
    const centro = i >= 2 && i <= 7;
    const x = centro ? colX[i] + (colW(i) - larg(ctx.b, t, sTh) / PT) / 2 : colX[i] + padCel;
    texto(page, t, x, yb, sTh, ctx.b, C.th);
  });
  pg.dias.forEach((d, i) => {
    const y = thY + thH + i * rowH;
    const ultima = i === n - 1;
    const bg = d.classe === 'off' ? C.offBg : d.classe === 'miss' ? C.missBg : null;
    if (bg) caixa(page, inX, y, inW, rowH, ultima ? [0, 0, rIn, rIn] : 0, bg);
    retangulo(page, inX, y, inW, PX, C.linha);
    const yb = base(ctx.n, sTd, y + PX, rowH - PX);
    const off = d.classe === 'off';
    const vazio = !!d.classe;
    texto(page, `${pad(d.dia)}/${pad(pg.mes)}`, colX[0] + padCel, yb, sTd, ctx.b, off ? C.offData : C.navy);
    texto(page, DIAS[d.dow], colX[1] + padCel, yb, sTd, ctx.n, off ? C.offTxt : C.kl);
    const centro = (s: string, ci: number, f: PDFFont, cor: any) => texto(page, s, colX[ci] + (colW(ci) - larg(f, s, sTd) / PT) / 2, yb, sTd, f, cor);
    d.marcacoes.forEach((m, j) => centro(m || (vazio ? '' : '—'), 2 + j, ctx.n, C.navy));
    if (!vazio) { centro(d.trabalhadas, 6, ctx.b6, C.navy); centro(d.carga, 7, ctx.m, C.mut); }
    if (d.tag) {
      const tg = TAGS[d.tag.tipo];
      const f = ctx[tg.peso];
      let sT = sTag;
      while (sT > 4.5 && larg(f, d.tag.texto, sT) / PT + 4 * Z > colW(8) - 2 * padCel) sT -= 0.25; // texto longo: reduz a fonte para caber
      const tw = larg(f, d.tag.texto, sT) / PT + 4 * Z;
      const th = 3.74, ty = y + PX + (rowH - PX - th) / 2;
      caixa(page, colX[8] + padCel, ty, tw, th, 4 * PX, tg.bg);
      texto(page, d.tag.texto, colX[8] + padCel + 2 * Z, base(f, sT, ty, th), sT, f, tg.fg);
    }
  });
  caixa(page, ESQ, cardY, LARG, cardH, 12 * PX, undefined, C.borda);

  // ---------------- nota "Como ler."
  const notaY = cardY + cardH + 4 * Z;
  const sN = fs(8.2), lhN = (8.2 * Z * 1.55) / PT, padNY = 3 * Z, padNX = 4 * Z, bordaN = 3 * PX;
  const linhasNota = quebrar(ctx, [
    { t: 'Como ler.', f: ctx.b, cor: C.laranja },
    { t: 'Horas trabalhadas já descontam o intervalo de almoço. Diferenças de até 15 minutos abaixo da carga não contam como atraso. Linhas em vermelho-claro são dias úteis sem nenhuma batida registrada.', f: ctx.n, cor: C.nota },
  ], sN, LARG - bordaN - 2 * padNX);
  const notaH = linhasNota.length * lhN + 2 * padNY;
  caixa(page, ESQ, notaY, LARG, notaH, 3 * PX, C.branco);
  caixa(page, ESQ, notaY, bordaN, notaH, [3 * PX, 0, 0, 3 * PX], C.laranja);
  linhasNota.forEach((ln, j) => {
    const yb = base(ctx.n, sN, notaY + padNY + j * lhN, lhN);
    for (const p of ln) page.drawText(p.t, { x: (ESQ + bordaN + padNX) * PT + p.x, y: yb, size: sN, font: p.f, color: p.cor });
  });

  // ---------------- assinaturas
  const signY = notaY + notaH + 15 * Z, signW = 85.75, lhNome = (8.6 * Z * 1.5) / PT, lhCargo = (8 * Z * 1.5) / PT;
  [[pg.nome, 'Colaborador', ESQ], ['', 'Gestor responsável', ESQ + LARG - signW]].forEach(([nome, papel, x]) => {
    retangulo(page, x as number, signY, signW, PX, C.assinatura);
    const top = signY + PX + 2.5 * Z;
    texto(page, nome as string, x as number, base(ctx.b, fs(8.6), top, lhNome), fs(8.6), ctx.b, C.navy);
    texto(page, papel as string, x as number, base(ctx.n, fs(8), top + lhNome, lhCargo), fs(8), ctx.n, C.assTxt);
  });

  // ---------------- rodapé
  const sR = fs(7.4), ybR = base(ctx.n, sR, 287.38, 3.18);
  texto(page, '299 Imports · Setor de Inteligência', ESQ, ybR, sR, ctx.n, C.rodape);
  const dir = `Gerado pelo HCM em ${geradoEm}`;
  texto(page, dir, ESQ + LARG - larg(ctx.n, dir, sR) / PT, ybR, sR, ctx.n, C.rodape);
}

/** Gera o PDF: uma página por item de `paginas` (um colaborador/mês por página). */
export async function gerarFolhaPontoPdf(paginas: PaginaFolhaPonto[], r: RecursosFolhaPonto, geradoEm = new Date()): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const n = await pdf.embedFont(r.fonte400, { subset: true });
  const m = await pdf.embedFont(r.fonte500, { subset: true });
  const b = await pdf.embedFont(r.fonte700, { subset: true });
  const ctx: Ctx = { n, m, b, b6: b };
  const imgs = { l299: await pdf.embedPng(r.logo299), duc: await pdf.embedPng(r.ducati) };
  const sp = new Date(geradoEm.getTime() - SP_OFFSET_MS);
  const data = `${pad(sp.getUTCDate())}/${pad(sp.getUTCMonth() + 1)}/${sp.getUTCFullYear()}`;
  pdf.setTitle(paginas.length === 1 ? `Folha de ponto · ${paginas[0].nome}` : 'Folhas de ponto');
  pdf.setAuthor('299 Imports · Setor de Inteligência');
  for (const pg of paginas) desenharPagina(pdf, ctx, imgs, pg, data);
  return await pdf.save();
}

/** Nome de arquivo sugerido. */
export function nomeArquivoFolhaPonto(paginas: PaginaFolhaPonto[]): string {
  if (!paginas.length) return 'Folha_Ponto.pdf';
  const cap = (pg: PaginaFolhaPonto) => { const m = MESES[pg.mes - 1]; return `${m[0].toUpperCase()}${m.slice(1)}_${pg.ano}`; };
  const meses = [...new Set(paginas.map(cap))];
  const periodo = meses.length === 1 ? meses[0] : `${meses[0]}_a_${meses[meses.length - 1]}`;
  const pessoas = [...new Set(paginas.map((p) => p.nome))];
  const quem = pessoas.length === 1
    ? pessoas[0].normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '_').replace(/^_|_$/g, '')
    : `${pessoas.length}_colaboradores`;
  return `Folha_Ponto_${quem}_${periodo}.pdf`;
}
