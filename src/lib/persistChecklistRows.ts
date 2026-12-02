import { supabase } from '@/lib/supabase';

type ChecklistTable = 'pos_compra_processos' | 'pos_venda_processos' | 'consignacao_processos';

type ChecklistRow = {
  id?: string;
  etapa: string;
  concluida: boolean;
  data_conclusao: string | null;
} & Record<string, string | boolean | null | undefined>;

/**
 * Registro no Histórico (status_history) de cada marcação de etapa: quem marcou e quando.
 * Compara o que está salvo no banco com o que está sendo gravado.
 */
interface HistoricoEtapas {
  entityType: 'pos_venda' | 'pos_compra' | 'consignacao';
  entityId: string;
  userId?: string | null;
  userName?: string | null;
  /** Etapas dirigidas por estado externo (ex.: emissão de NF-e): têm histórico próprio, não entram. */
  ignorarEtapas?: string[];
}

interface PersistChecklistRowsParams<T extends ChecklistRow> {
  table: ChecklistTable;
  rows: T[];
  historico?: HistoricoEtapas;
}

const fmtDataHora = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
    : '—';

export const persistChecklistRows = async <T extends ChecklistRow>({
  table,
  rows,
  historico,
}: PersistChecklistRowsParams<T>) => {
  // Estado salvo antes da gravação (base da comparação do histórico).
  const antes = new Map<string, { concluida: boolean; data_conclusao: string | null }>();
  if (historico) {
    const ids = rows.map((r) => r.id).filter((id): id is string => Boolean(id));
    if (ids.length > 0) {
      const { data } = await supabase.from(table as any).select('id, etapa, concluida, data_conclusao').in('id', ids);
      for (const d of (data as any[]) || []) antes.set(d.etapa, { concluida: !!d.concluida, data_conclusao: d.data_conclusao ?? null });
    }
  }

  const rowsToUpdate = rows.filter((row): row is T & { id: string } => Boolean(row.id));
  const rowsToInsert = rows
    .filter((row) => !row.id)
    .map(({ id, ...row }) => row);

  if (rowsToUpdate.length > 0) {
    const updateResults = await Promise.all(
      rowsToUpdate.map(({ id, ...row }) =>
        supabase
          .from(table as any)
          .update(row as any)
          .eq('id', id),
      ),
    );

    const updateError = updateResults.find((result) => result.error)?.error;
    if (updateError) {
      return { error: updateError };
    }
  }

  if (rowsToInsert.length > 0) {
    const { error } = await supabase.from(table as any).insert(rowsToInsert as any);
    if (error) {
      return { error };
    }
  }

  if (historico) {
    try {
      const ignorar = new Set(historico.ignorarEtapas ?? []);
      const novos: any[] = [];
      for (const r of rows) {
        if (ignorar.has(r.etapa)) continue;
        const a = antes.get(r.etapa) ?? { concluida: false, data_conclusao: null };
        let status: string | null = null;
        let observacoes: string | null = null;
        if (r.concluida && !a.concluida) {
          status = `Etapa concluída: ${r.etapa}`;
          observacoes = `Data/hora informada: ${fmtDataHora(r.data_conclusao)}`;
        } else if (!r.concluida && a.concluida) {
          status = `Etapa reaberta: ${r.etapa}`;
        } else if (r.concluida && a.concluida && (r.data_conclusao ?? null) !== (a.data_conclusao ?? null)) {
          status = `Data da etapa alterada: ${r.etapa}`;
          observacoes = `De ${fmtDataHora(a.data_conclusao)} para ${fmtDataHora(r.data_conclusao)}`;
        }
        if (status) {
          novos.push({
            entity_type: historico.entityType,
            entity_id: historico.entityId,
            status,
            observacoes,
            changed_by: historico.userId ?? null,
            changed_by_name: historico.userName ?? null,
          });
        }
      }
      if (novos.length > 0) await supabase.from('status_history').insert(novos as any);
    } catch (e) {
      console.error('[persistChecklistRows] falha ao registrar histórico das etapas', e);
    }
  }

  return { error: null };
};