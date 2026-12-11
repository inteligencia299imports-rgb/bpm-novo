// CÓPIA de sisfin/supabase/functions/_shared/extrato-dedup.ts (mesma regra da tela de Conciliação e das
// functions sicoob/bb/santander). Ao mudar lá, copie para cá.
// deno-lint-ignore-file no-explicit-any
// Deduplicação do extrato bancário, usada pela importação de OFX (tela de Conciliação) e pela sincronização
// pela API (functions sicoob, bb e santander). Código puro, sem imports: roda no Deno e no navegador.
//
// A mesma movimentação pode chegar pelo OFX e pela API, cada uma com um id_externo diferente (FITID x id do
// banco), então o índice único (conta_bancaria_id, id_externo) não basta. Uma linha nova é considerada já
// gravada quando, na mesma conta:
//   1. tem o mesmo id_externo; ou
//   2. tem a mesma data e o mesmo valor de uma linha gravada; ou
//   3. vem de outra origem (OFX x API) com o mesmo valor e 1 dia de diferença (bancos datam diferente).
// Cada linha gravada casa com no máximo uma linha nova: dois lançamentos iguais no mesmo dia continuam
// sendo dois. Linhas gravadas nunca são apagadas nem têm status/conciliação alterados.

export type LinhaNova = { data: string; valor: number; id_externo: string; origem: string; descricao?: string | null; documento?: string | null };
export type LinhaGravada = LinhaNova & { id: string };

const chave = (data: string, valor: number) => `${data}|${Number(valor).toFixed(2)}`;
const somaDia = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Separa as linhas a inserir das que já estão gravadas (casadas, com a linha gravada correspondente). */
export function separarNovas<T extends LinhaNova>(novas: T[], gravadas: LinhaGravada[]) {
  const usadas = new Set<string>();
  const casadas: Array<{ linha: T; gravada: LinhaGravada }> = [];
  let resto: T[] = [];

  // 1. mesmo id_externo
  const porId = new Map(gravadas.map((g) => [g.id_externo, g]));
  for (const l of novas) {
    const g = porId.get(l.id_externo);
    if (g && !usadas.has(g.id)) { usadas.add(g.id); casadas.push({ linha: l, gravada: g }); } else resto.push(l);
  }

  // 2. mesma data e valor; 3. outra origem, mesmo valor, ±1 dia
  const porChave = new Map<string, LinhaGravada[]>();
  for (const g of gravadas) {
    const k = chave(g.data, g.valor);
    porChave.set(k, [...(porChave.get(k) ?? []), g]);
  }
  const pegar = (k: string, ok: (g: LinhaGravada) => boolean) => (porChave.get(k) ?? []).find((g) => !usadas.has(g.id) && ok(g));
  for (const passo of [0, 1]) {
    const sobra: T[] = [];
    for (const l of resto) {
      const g = passo === 0
        ? pegar(chave(l.data, l.valor), () => true)
        : pegar(chave(somaDia(l.data, -1), l.valor), (x) => x.origem !== l.origem) ?? pegar(chave(somaDia(l.data, 1), l.valor), (x) => x.origem !== l.origem);
      if (g) { usadas.add(g.id); casadas.push({ linha: l, gravada: g }); } else sobra.push(l);
    }
    resto = sobra;
  }
  return { inserir: resto, casadas };
}

/** Linhas gravadas da conta no período das linhas novas (com 1 dia de folga de cada lado). */
export async function buscarGravadas(db: any, contaId: string, novas: LinhaNova[]): Promise<LinhaGravada[]> {
  if (!novas.length) return [];
  const datas = novas.map((l) => l.data).sort();
  const de = somaDia(datas[0], -1);
  const ate = somaDia(datas[datas.length - 1], 1);
  const todas: LinhaGravada[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('extrato_lancamentos')
      .select('id, data, valor, id_externo, origem, descricao, documento')
      .eq('conta_bancaria_id', contaId)
      .gte('data', de)
      .lte('data', ate)
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    todas.push(...(data ?? []).map((g: any) => ({ ...g, valor: Number(g.valor) })));
    if ((data ?? []).length < 1000) break;
  }
  return todas;
}

/** Grava só as linhas que ainda não existem. Devolve quantas entraram, quantas já existiam e as casadas. */
export async function gravarSemDuplicar<T extends LinhaNova & { conta_bancaria_id: string }>(db: any, contaId: string, linhas: T[]) {
  const { inserir, casadas } = separarNovas(linhas, await buscarGravadas(db, contaId, linhas));
  let novas = 0;
  for (let i = 0; i < inserir.length; i += 500) {
    const { data, error } = await db
      .from('extrato_lancamentos')
      .upsert(inserir.slice(i, i + 500), { onConflict: 'conta_bancaria_id,id_externo', ignoreDuplicates: true })
      .select('id');
    if (error) throw new Error(error.message);
    novas += data?.length ?? 0;
  }
  return { novas, repetidas: linhas.length - novas, casadas };
}
