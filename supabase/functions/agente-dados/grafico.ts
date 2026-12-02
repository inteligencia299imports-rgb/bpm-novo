// Gráficos de dados do agente (barras, barras horizontais, linha e rosca) em SVG.
// Os números vêm SEMPRE do resultado de uma consulta ao banco (nunca digitados pelo modelo).
// Sem dependências: o SVG vira PNG em grafico_png.ts.

export type TipoGrafico = 'barras' | 'barras_horizontais' | 'linha' | 'pizza';
export type FormatoValor = 'moeda' | 'numero' | 'percentual';
export type SistemaTema = 'bpm' | 'crm' | 'ofc' | 'sisfin' | 'mini' | 'hcm' | 'ponto' | 'cerebro';

export interface GraficoSpec {
  titulo: string;
  subtitulo?: string;
  tipo: TipoGrafico;
  /** Coluna do resultado com as categorias (eixo X, ou fatias da pizza). */
  coluna_rotulo: string;
  /** 1 a 4 colunas numéricas (séries). Pizza usa só a primeira. */
  colunas_valor: string[];
  /** Nomes de exibição das séries (opcional; padrão = nome da coluna). */
  nomes_series?: string[];
  formato?: FormatoValor;
  /** Tema visual: o do sistema de onde vêm os dados; vários sistemas (ou dúvida) = "cerebro". */
  sistema?: SistemaTema;
}

type Linha = Record<string, unknown>;

export const MAX_PONTOS = 40;
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

// ---------- temas: cores e fonte de cada sistema (valores de src/index.css / styles.css de cada repo)
interface Tema { rotulo: string; fonte: 'Inter' | 'Nunito'; fundo: string; card: string; borda: string; fg: string; suave: string; primaria: string; paleta: string[] }

/** "h s% l%" (formato dos tokens CSS dos sistemas) → #rrggbb. */
function hsl(h: number, s: number, l: number): string {
  s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, '0');
  return `#${f(0)}${f(8)}${f(4)}`;
}
// Tokens comuns aos sistemas (BPM/CRM/OFC/SisFin): foreground 215 28% 17%, border 214 32% 91%, muted 220 9% 46%.
const COMUM = { card: '#FFFFFF', borda: hsl(214, 32, 91), fg: hsl(215, 28, 17), suave: hsl(220, 9, 46) };
const SUCESSO = hsl(150, 76, 35), AVISO = hsl(22, 76, 49), ERRO = hsl(4, 100, 59), INFO = hsl(196, 70, 45), ROXO = '#7B3FA4', CINZA = '#8A8D96';
// Sistemas de cor própria: a 1ª cor da paleta é a primária do sistema; as demais ficam distinguíveis dela.
const TEMAS: Record<string, Tema> = {
  bpm: { ...COMUM, rotulo: 'BPM · Motos', fonte: 'Nunito', fundo: hsl(216, 25, 97), primaria: hsl(193, 47, 35), paleta: [hsl(193, 47, 35), AVISO, SUCESSO, ROXO, hsl(215, 60, 45), ERRO, hsl(196, 45, 55), CINZA] },
  crm: { ...COMUM, rotulo: 'CRM · Equipamentos', fonte: 'Inter', fundo: hsl(210, 20, 97), primaria: hsl(145, 56, 36), paleta: [hsl(145, 56, 36), hsl(215, 60, 45), AVISO, ROXO, INFO, ERRO, hsl(145, 40, 60), CINZA] },
  ofc: { ...COMUM, rotulo: 'OFC · Oficina', fonte: 'Inter', fundo: hsl(210, 20, 97), primaria: hsl(25, 75, 50), paleta: [hsl(25, 75, 50), hsl(215, 60, 45), SUCESSO, ROXO, INFO, ERRO, hsl(25, 65, 70), CINZA] },
  sisfin: { ...COMUM, rotulo: 'SisFin · Financeiro', fonte: 'Inter', fundo: hsl(210, 20, 97), primaria: hsl(215, 69, 14), paleta: [hsl(215, 69, 14), hsl(215, 60, 45), SUCESSO, AVISO, ROXO, ERRO, hsl(215, 55, 70), CINZA] },
  mini: { ...COMUM, rotulo: 'MINI · Minimotos', fonte: 'Inter', fundo: '#F6F7F9', primaria: '#171717', paleta: ['#171717', hsl(215, 60, 45), SUCESSO, AVISO, ROXO, ERRO, INFO, CINZA] },
  hcm: { ...COMUM, rotulo: 'HCM · RH', fonte: 'Inter', fundo: hsl(220, 20, 96), fg: hsl(222, 47, 11), primaria: hsl(222, 47, 11), paleta: [hsl(222, 47, 11), hsl(215, 60, 45), SUCESSO, AVISO, ROXO, ERRO, INFO, CINZA] },
  ponto: { ...COMUM, rotulo: 'PONTO · Ponto', fonte: 'Inter', fundo: '#F5F5F5', primaria: '#262626', paleta: ['#262626', hsl(215, 60, 45), SUCESSO, AVISO, ROXO, ERRO, INFO, CINZA] },
  cerebro: { ...COMUM, rotulo: 'Cérebro · Inteligência', fonte: 'Inter', fundo: hsl(216, 25, 97), primaria: '#171717', paleta: ['#171717', hsl(215, 60, 45), SUCESSO, AVISO, ROXO, ERRO, INFO, CINZA] },
};
let TM: Tema = TEMAS.cerebro; // tema do gráfico em montagem (montarSvg é síncrono)
const TXT_PESO = (p: number) => (TM.fonte === 'Nunito' && p === 500 ? 600 : p);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const corta = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1)).trimEnd()}…` : s);
const larg = (s: string, tam: number) => s.length * tam * 0.56;
const casas = (v: number, c: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: c });

/** Valor formatado. `compacto` = rótulos curtos (mil/mi) para eixos e barras. */
export function formatar(v: number, formato: FormatoValor, compacto: boolean): string {
  const a = Math.abs(v), sinal = v < 0 ? '-' : '';
  if (formato === 'percentual') return `${sinal}${casas(a, a < 10 ? 1 : 0)}%`;
  const pre = formato === 'moeda' ? 'R$ ' : '';
  if (compacto && a >= 1e6) return `${sinal}${pre}${casas(a / 1e6, 1)} mi`;
  if (compacto && formato === 'moeda' && a >= 1e3) return `${sinal}${pre}${casas(a / 1e3, a >= 1e4 ? 0 : 1)} mil`;
  const dec = formato === 'moeda' ? (a >= 100 || Number.isInteger(a) ? 0 : 2) : (Number.isInteger(a) ? 0 : 2);
  return `${sinal}${pre}${casas(a, dec)}`;
}

/** Datas ISO e meses viram rótulos legíveis (dd/mm/aaaa, mmm/aa). */
function rotulos(brutos: unknown[]): string[] {
  const txt = brutos.map((v) => (v === null || v === undefined || v === '' ? '(vazio)' : String(v)));
  const iso = txt.map((t) => /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(t));
  if (iso.every(Boolean)) {
    const mensal = iso.every((m) => m![3] === '01');
    return iso.map((m) => (mensal ? `${MESES[Number(m![2]) - 1]}/${m![1].slice(2)}` : `${m![3]}/${m![2]}/${m![1]}`));
  }
  const mes = txt.map((t) => /^(\d{4})-(\d{2})$/.exec(t));
  if (mes.every(Boolean)) return mes.map((m) => `${MESES[Number(m![2]) - 1]}/${m![1].slice(2)}`);
  return txt;
}

function escala(min: number, max: number, n = 5) {
  if (min === max) max = min + 1;
  const bruto = (max - min) / n;
  const mag = 10 ** Math.floor(Math.log10(bruto));
  const f = bruto / mag;
  const passo = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  const ini = Math.floor(min / passo + 1e-9) * passo;
  const fim = Math.ceil(max / passo - 1e-9) * passo;
  const ticks: number[] = [];
  for (let v = ini; v <= fim + passo / 2; v += passo) ticks.push(Math.round(v / passo) * passo);
  return { ini, fim, ticks };
}

const t = (x: number, y: number, s: string, o: { tam?: number; cor?: string; peso?: number; ancora?: 'start' | 'middle' | 'end'; rot?: number } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${TM.fonte}, sans-serif" font-size="${o.tam ?? 14}" font-weight="${TXT_PESO(o.peso ?? 400)}" fill="${o.cor ?? TM.suave}" text-anchor="${o.ancora ?? 'start'}"${o.rot ? ` transform="rotate(${o.rot} ${x.toFixed(1)} ${y.toFixed(1)})"` : ''}>${esc(s)}</text>`;

const retang = (x: number, y: number, w: number, h: number, cor: string, r = 3) =>
  `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="${r}" fill="${cor}"/>`;

/** Valor numérico de uma célula (aceita número, texto numérico e vírgula decimal). */
function numero(v: unknown, col: string): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(`a coluna "${col}" tem valor não numérico ("${String(v).slice(0, 30)}"); use uma coluna numérica`);
  return n;
}

export function montarSvg(spec: GraficoSpec, linhas: Linha[]): { svg: string; largura: number; altura: number; pontos: number } {
  const formato: FormatoValor = spec.formato ?? 'numero';
  const colunas = (spec.colunas_valor ?? []).slice(0, 4);
  if (!colunas.length) throw new Error('informe ao menos uma coluna de valor');
  if (!linhas.length) throw new Error('a consulta não retornou dados');
  const chaves = Object.keys(linhas[0]);
  for (const c of [spec.coluna_rotulo, ...colunas]) {
    if (!chaves.includes(c)) throw new Error(`coluna "${c}" não existe no resultado (colunas: ${chaves.join(', ')})`);
  }
  let cats = rotulos(linhas.map((l) => l[spec.coluna_rotulo]));
  let series = colunas.map((c, i) => ({
    nome: (spec.nomes_series?.[i] ?? c).replace(/_/g, ' '),
    valores: linhas.map((l) => numero(l[c], c)),
  }));

  // Pizza: só a 1ª série, sem negativos; o que passa de 7 fatias vira "Outros".
  if (spec.tipo === 'pizza') {
    series = [series[0]];
    if (series[0].valores.some((v) => v < 0)) throw new Error('gráfico de pizza não aceita valores negativos; use barras');
    let pares = cats.map((c, i) => ({ c, v: series[0].valores[i] })).filter((p) => p.v > 0).sort((a, b) => b.v - a.v);
    if (pares.length > 8) {
      const resto = pares.slice(7).reduce((s, p) => s + p.v, 0);
      pares = [...pares.slice(0, 7), { c: 'Outros', v: resto }];
    }
    if (!pares.length) throw new Error('todos os valores são zero; não há o que mostrar');
    cats = pares.map((p) => p.c);
    series = [{ nome: series[0].nome, valores: pares.map((p) => p.v) }];
  }
  const n = cats.length;
  if (n > MAX_PONTOS) throw new Error(`o resultado tem ${n} categorias (máximo ${MAX_PONTOS}); agrupe ou limite a consulta (ex.: top 15)`);
  const ns = series.length;

  TM = TEMAS[spec.sistema ?? 'cerebro'] ?? TEMAS.cerebro;
  const W = 1200;
  const horizontal = spec.tipo === 'barras_horizontais';
  const linhaH = n > 14 ? 38 : 46;
  const H = horizontal ? Math.max(500, 230 + n * linhaH + (ns > 1 ? 24 : 0)) : 700;
  const partes: string[] = [];
  // Fundo da página + cartão branco arredondado com sombra leve (como os cartões dos sistemas).
  partes.push(`<rect width="${W}" height="${H}" fill="${TM.fundo}"/>`);
  partes.push(`<rect x="26" y="28" width="${W - 52}" height="${H - 52}" rx="18" fill="#0F172A" fill-opacity="0.05"/>`);
  partes.push(`<rect x="24" y="24" width="${W - 48}" height="${H - 48}" rx="18" fill="${TM.card}" stroke="${TM.borda}" stroke-width="1.5"/>`);
  // Selo do sistema (badge) no canto superior direito.
  const selo = TM.rotulo.toUpperCase(), seloW = larg(selo, 12.5) + 0.12 * selo.length * 12.5 + 28;
  partes.push(`<rect x="${(W - 56 - seloW).toFixed(1)}" y="50" width="${seloW.toFixed(1)}" height="28" rx="14" fill="${TM.primaria}" fill-opacity="0.09"/>`);
  partes.push(`<text x="${(W - 56 - seloW / 2).toFixed(1)}" y="69" font-family="${TM.fonte}, sans-serif" font-size="12.5" font-weight="${TXT_PESO(700)}" letter-spacing="1.4" fill="${TM.primaria}" text-anchor="middle">${esc(selo)}</text>`);
  const maxTit = Math.floor((W - 112 - seloW - 24) / (28 * 0.58));
  partes.push(t(56, 82, corta(spec.titulo, maxTit), { tam: 28, peso: 700, cor: TM.fg }));
  let topo = 104;
  if (spec.subtitulo) { partes.push(t(56, 110, corta(spec.subtitulo, 115), { tam: 16, cor: TM.suave })); topo = 130; }

  // Legenda das séries (mais de uma).
  if (ns > 1) {
    let x = 56;
    series.forEach((s, i) => {
      partes.push(retang(x, topo + 6, 14, 14, TM.paleta[i % TM.paleta.length], 4));
      const nome = corta(s.nome, 26);
      partes.push(t(x + 22, topo + 19, nome, { tam: 15, cor: TM.fg }));
      x += 22 + larg(nome, 15) + 30;
    });
    topo += 34;
  }
  topo += 18;
  const base = H - 84; // fim da área do gráfico (rodapé abaixo)
  const data = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  partes.push(`<line x1="56" y1="${H - 66}" x2="${W - 56}" y2="${H - 66}" stroke="${TM.borda}" stroke-width="1"/>`);
  partes.push(t(56, H - 42, `Cérebro 299 · gerado em ${data}`, { tam: 13, cor: TM.suave }));

  if (spec.tipo === 'pizza') {
    const v = series[0].valores, total = v.reduce((a, b) => a + b, 0);
    const cx = 320, cy = (topo + base) / 2, R = Math.min(200, (base - topo) / 2), r = R * 0.58;
    let ang = -Math.PI / 2;
    v.forEach((val, i) => {
      const cor = cats[i] === 'Outros' ? '#C9CBD1' : TM.paleta[i % TM.paleta.length];
      const frac = val / total;
      if (frac >= 0.9999) {
        partes.push(`<circle cx="${cx}" cy="${cy}" r="${((R + r) / 2).toFixed(1)}" fill="none" stroke="${cor}" stroke-width="${(R - r).toFixed(1)}"/>`);
      } else {
        const a2 = ang + frac * Math.PI * 2, grande = frac > 0.5 ? 1 : 0;
        const p = (rad: number, a: number) => `${(cx + rad * Math.cos(a)).toFixed(2)} ${(cy + rad * Math.sin(a)).toFixed(2)}`;
        partes.push(`<path d="M ${p(R, ang)} A ${R} ${R} 0 ${grande} 1 ${p(R, a2)} L ${p(r, a2)} A ${r} ${r} 0 ${grande} 0 ${p(r, ang)} Z" fill="${cor}" stroke="#FFFFFF" stroke-width="2"/>`);
      }
      ang += frac * Math.PI * 2;
    });
    partes.push(t(cx, cy - 4, formatar(total, formato, true), { tam: 30, peso: 700, cor: TM.fg, ancora: 'middle' }));
    partes.push(t(cx, cy + 22, 'total', { tam: 15, cor: TM.suave, ancora: 'middle' }));
    const passo = Math.min(50, (base - topo) / n), y0 = (topo + base) / 2 - (passo * (n - 1)) / 2;
    cats.forEach((c, i) => {
      const y = y0 + i * passo;
      partes.push(retang(620, y - 8, 16, 16, c === 'Outros' ? '#C9CBD1' : TM.paleta[i % TM.paleta.length], 4));
      partes.push(t(648, y + 6, corta(c, 28), { tam: 18, cor: TM.fg }));
      partes.push(t(1144, y + 6, `${formatar(v[i], formato, false)}  ·  ${casas((v[i] / total) * 100, 1)}%`, { tam: 18, cor: TM.suave, ancora: 'end' }));
    });
    return { svg: envolver(W, H, partes), largura: W, altura: H, pontos: n };
  }

  // ----- eixos (barras e linha)
  const todos = series.flatMap((s) => s.valores);
  let lo = Math.min(...todos), hi = Math.max(...todos);
  if (spec.tipo !== 'linha' || (lo >= 0 && lo < hi * 0.6)) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  if (lo === 0 && hi === 0) hi = 1;
  const esc5 = escala(lo, hi);
  const fmtTick = (v: number) => formatar(v, formato, true);
  const larguraTick = Math.max(...esc5.ticks.map((v) => larg(fmtTick(v), 14)));

  if (horizontal) {
    const rotMax = Math.max(...cats.map((c) => Math.min(c.length, 30)));
    const x0 = 56 + Math.min(300, rotMax * 14.5 * 0.56 + 16), x1 = W - 150;
    const y0 = topo, y1 = base - 28;
    const px = (v: number) => x0 + ((v - esc5.ini) / (esc5.fim - esc5.ini)) * (x1 - x0);
    for (const v of esc5.ticks) {
      partes.push(`<line x1="${px(v).toFixed(1)}" y1="${y0}" x2="${px(v).toFixed(1)}" y2="${y1}" stroke="${v === 0 ? TM.suave : TM.borda}" stroke-width="${v === 0 ? 1.2 : 1}"${v === 0 ? '' : ' stroke-dasharray="4 4"'}/>`);
      partes.push(t(px(v), y1 + 22, fmtTick(v), { tam: 14, ancora: 'middle' }));
    }
    const faixa = (y1 - y0) / n, espessura = Math.min(34, (faixa * 0.74) / ns);
    cats.forEach((c, i) => {
      const yc = y0 + faixa * (i + 0.5);
      partes.push(t(x0 - 12, yc + 5, corta(c, 30), { tam: 15, cor: TM.fg, ancora: 'end' }));
      series.forEach((s, k) => {
        const v = s.valores[i], yb = yc - (espessura * ns) / 2 + k * espessura;
        const xa = px(Math.min(0, v)), xb = px(Math.max(0, v));
        partes.push(retang(xa, yb + 1, Math.max(1.5, xb - xa), espessura - 2, TM.paleta[k % TM.paleta.length], 5));
        const lado = v >= 0 ? xb + 8 : xa - 8;
        partes.push(t(lado, yb + espessura / 2 + 5, formatar(v, formato, true), { tam: 14, cor: TM.fg, peso: 500, ancora: v >= 0 ? 'start' : 'end' }));
      });
    });
    return { svg: envolver(W, H, partes), largura: W, altura: H, pontos: n };
  }

  // vertical (barras / linha)
  const x0 = 56 + larguraTick + 14, x1 = W - 44;
  const banda = (x1 - x0) / n;
  const girar = banda < 62 || cats.some((c) => larg(corta(c, Math.floor(banda / 7.5)), 14) > banda - 6) && banda < 100;
  const maxCh = girar ? 18 : Math.max(5, Math.floor(banda / 7.8));
  const baixoRot = girar ? Math.min(110, Math.max(...cats.map((c) => larg(corta(c, maxCh), 14))) * 0.72 + 12) : 26;
  const y0 = topo, y1 = base - baixoRot;
  const py = (v: number) => y1 - ((v - esc5.ini) / (esc5.fim - esc5.ini)) * (y1 - y0);
  for (const v of esc5.ticks) {
    partes.push(`<line x1="${x0}" y1="${py(v).toFixed(1)}" x2="${x1}" y2="${py(v).toFixed(1)}" stroke="${v === 0 ? TM.suave : TM.borda}" stroke-width="${v === 0 ? 1.2 : 1}"${v === 0 ? '' : ' stroke-dasharray="4 4"'}/>`);
    partes.push(t(x0 - 10, py(v) + 5, fmtTick(v), { tam: 14, ancora: 'end' }));
  }
  const cada = Math.max(1, Math.ceil(n / (girar ? 30 : 16)));
  cats.forEach((c, i) => {
    if (i % cada) return;
    const xc = x0 + banda * (i + 0.5);
    if (girar) partes.push(t(xc + 4, y1 + 20, corta(c, maxCh), { tam: 14, cor: TM.suave, ancora: 'end', rot: -40 }));
    else partes.push(t(xc, y1 + 22, corta(c, maxCh), { tam: 14, cor: TM.suave, ancora: 'middle' }));
  });
  const baseZero = py(Math.max(esc5.ini, Math.min(esc5.fim, 0)));

  if (spec.tipo === 'barras') {
    const grupo = Math.min(banda * 0.72, 90 * ns), bw = grupo / ns;
    const tamRot = banda / ns > 70 ? 15 : 13;
    const maxRot = Math.max(...series.flatMap((s) => s.valores.map((v) => larg(formatar(v, formato, true), tamRot))));
    const rotular = bw >= maxRot + 6 && n * ns <= 40; // só rotula quando o valor cabe na largura da barra
    cats.forEach((_, i) => {
      const xi = x0 + banda * (i + 0.5) - grupo / 2;
      series.forEach((s, k) => {
        const v = s.valores[i], yv = py(v);
        const topoB = Math.min(yv, baseZero), alt = Math.max(1.5, Math.abs(yv - baseZero));
        partes.push(retang(xi + k * bw + 1, topoB, bw - 2, alt, TM.paleta[k % TM.paleta.length], 5));
        if (rotular) partes.push(t(xi + k * bw + bw / 2, v >= 0 ? topoB - 8 : topoB + alt + 17, formatar(v, formato, true), { tam: tamRot, cor: TM.fg, peso: 500, ancora: 'middle' }));
      });
    });
  } else {
    series.forEach((s, k) => {
      const cor = TM.paleta[k % TM.paleta.length];
      const pts = s.valores.map((v, i) => [x0 + banda * (i + 0.5), py(v)] as const);
      if (ns === 1 && n > 1) {
        const area = `M ${pts[0][0].toFixed(1)} ${baseZero.toFixed(1)} ${pts.map((p) => `L ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ')} L ${pts[n - 1][0].toFixed(1)} ${baseZero.toFixed(1)} Z`;
        partes.push(`<path d="${area}" fill="${cor}" fill-opacity="0.10"/>`);
      }
      partes.push(`<polyline points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${cor}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`);
      if (n <= 40) pts.forEach((p) => partes.push(`<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${n > 24 ? 3 : 5.5}" fill="#FFFFFF" stroke="${cor}" stroke-width="3"/>`));
      if (ns === 1 && n <= 12) pts.forEach((p, i) => partes.push(t(p[0], p[1] - 14, formatar(s.valores[i], formato, true), { tam: 14, cor: TM.fg, peso: 500, ancora: 'middle' })));
      else if (n > 1) {
        // várias séries / muitos pontos: só o último valor de cada série
        const u = pts[n - 1];
        partes.push(t(Math.min(u[0], x1 - 4), u[1] - 12, formatar(s.valores[n - 1], formato, true), { tam: 14, cor, peso: 700, ancora: 'end' }));
      }
    });
  }
  return { svg: envolver(W, H, partes), largura: W, altura: H, pontos: n };
}

function envolver(w: number, h: number, partes: string[]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${partes.join('')}</svg>`;
}
