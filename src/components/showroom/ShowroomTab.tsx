import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Plus, Search, Filter, CalendarIcon, X, Bike } from 'lucide-react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { cn, firstLastName, normalizeSearch } from '@/lib/utils';
import { LOJAS, INTERESSES, SITUACOES_SHOWROOM, TEMPERATURAS } from '@/types/crm';
import { fetchEstoqueUnificado, type EstoqueFonte } from '@/lib/estoqueMoto';
import { MARCA_MODELO_SELECT, flattenMarcaModelo } from '@/lib/marcaModelo';
import { BPM_PROJETO_ID } from '@/lib/projeto';
import { fetchAllRange } from '@/lib/fetchAllRange';
import type { Atendimento, SituacaoShowroom } from '@/types/crm';
import AtendimentoCard from './AtendimentoCard';
import VendaProcessoView from '@/components/vendas/VendaProcessoView';
import { nfeTagFromRows, type NfeTag } from '@/lib/nfeTag';
import AtendimentoDetail from './AtendimentoDetail';
import AtendimentoForm from './AtendimentoForm';
import { toast } from 'sonner';
import KanbanSkeleton from '@/components/shared/KanbanSkeleton';
import CidadeFilter, { matchesCidade, CIDADE_LOJAS, type CidadeFilterValue } from '@/components/shared/CidadeFilter';
import { useAtendimentoUrlSync } from '@/hooks/useAtendimentoUrlSync';

// Atendimento completo (cliente, motos de interesse, avaliações) — o detalhe
// depende de tudo isso; recarregar só parte dele esvazia os cards da tela.
const ATENDIMENTO_SELECT = `*, loja_empresas:loja_id(loja), cliente:clientes_fornecedores(*, clientes_fornecedores_enderecos(*)), motos_interesse(*, ${MARCA_MODELO_SELECT}), avaliacoes!avaliacoes_atendimento_id_fkey(*, ${MARCA_MODELO_SELECT})`;

// A coluna Dispensada deu lugar a Aguardando Aprovação + Vendido (pedido do
// usuário, 2026-11-22): a venda abre o atendimento com a barra de etapas
// (VendaProcessoView). Venda ainda não aprovada pelo master (aguardando ou
// recusada) fica em Aguardando Aprovação; venda com a entrega da moto
// concluída sai do kanban.
const TAG_ATPV: NfeTag = { label: 'ATPV-e', className: 'bg-emerald-600 hover:bg-emerald-700 text-white' };

type ColunaShowroom = SituacaoShowroom | 'aguardando_aprovacao';
const KANBAN_COLUMNS: { value: ColunaShowroom; label: string; hex: string }[] = [
  ...SITUACOES_SHOWROOM.filter(s => s.value !== 'dispensada' && s.value !== 'perdido' && s.value !== 'adquirido'),
  { value: 'aguardando_aprovacao', label: 'Aguardando Aprovação', hex: '#6B7280' },
  { value: 'vendido', label: 'Vendido', hex: '#169d53' },
  ...SITUACOES_SHOWROOM.filter(s => s.value === 'perdido'),
];
const colunaDe = (a: Atendimento): ColunaShowroom =>
  a.situacao === 'vendido' && (a as any).venda_aprovacao_status !== 'aprovada' ? 'aguardando_aprovacao' : a.situacao;

interface ShowroomTabProps {
  initialAtendimentoId?: string | null;
  onInitialAtendimentoHandled?: () => void;
  onNavigateToNps?: () => void;
  onNavigateToPosCompra?: (avaliacaoId: string) => void;
}

const ShowroomTab = ({ initialAtendimentoId, onInitialAtendimentoHandled, onNavigateToNps, onNavigateToPosCompra }: ShowroomTabProps = {}) => {
  const { user, role } = useAuth();
  const [atendimentos, setAtendimentos] = useState<Atendimento[]>([]);
  const [tagsVendido, setTagsVendido] = useState<Record<string, NfeTag | null>>({});
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedAtendimento, setSelectedAtendimento] = useState<Atendimento | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [search, setSearch] = useState('');
  
  const [filterInteresse, setFilterInteresse] = useState('todos');
  const [filterTemperatura, setFilterTemperatura] = useState('todos');
  const [filterVendedor, setFilterVendedor] = useState('todos');

  useAtendimentoUrlSync('showroom', detailOpen ? selectedAtendimento?.id : null);
  const [vendedores, setVendedores] = useState<{ user_id: string; nome: string }[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [filterCidade, setFilterCidade] = useState<CidadeFilterValue>('todos');
  const [dateFrom, setDateFromRaw] = useState<Date | undefined>(undefined);
  const [dateTo, setDateToRaw] = useState<Date | undefined>(undefined);

  const setDateFrom = (d: Date | undefined) => {
    if (d) { d.setHours(0, 0, 0, 0); }
    setDateFromRaw(d);
  };
  const setDateTo = (d: Date | undefined) => {
    if (d) { d.setHours(23, 59, 59, 999); }
    setDateToRaw(d);
  };

  useEffect(() => {
    (supabase as any).from('user_roles').select('user_id, nome').eq('projeto_id', BPM_PROJETO_ID).order('nome').then(({ data }) => {
      if (data) setVendedores((data as any[]).map((v) => ({ ...v, nome: firstLastName(v.nome) })));
    });
  }, []);

  // Open detail from external navigation (e.g. NPS, Estoque)
  useEffect(() => {
    if (initialAtendimentoId) {
      supabase.from('atendimentos_motos').select(ATENDIMENTO_SELECT).eq('id', initialAtendimentoId).single().then(({ data: raw }) => {
        const data = flattenMarcaModelo(raw as any);
        if (data) {
          setSelectedAtendimento({ ...data, loja: (data as any).loja_empresas?.loja } as unknown as Atendimento);
          setDetailOpen(true);
        }
      });
      onInitialAtendimentoHandled?.();
    }
  }, [initialAtendimentoId]);

  const fetchAtendimentos = useCallback(async () => {
    setLoading(true);

    const PER_STATUS_LIMIT = 50;
    const isSearching = search.trim().length > 0;
    // Situações simples (uma coluna = uma situação); vendido é tratado à parte.
    const statuses = ['em_aberto', 'pendente', 'sinal', 'perdido'];

    // Filtro de cidade precisa entrar na query (não só depois, em memória) —
    // senão o .limit(50) por status corta atendimentos de outras lojas ANTES
    // do filtro de cidade rodar, escondendo registros que deveriam aparecer
    // (achado real: atendimento "em_aberto" de Porto Alegre sumia do kanban
    // porque havia mais de 50 outros mais recentes de todas as lojas juntas).
    let lojaIdsCidade: string[] | null = null;
    if (filterCidade !== 'todos') {
      const { data: lojaRows } = await supabase
        .from('loja_empresas')
        .select('id')
        .eq('sistema', 'motos')
        .in('loja', CIDADE_LOJAS[filterCidade]);
      lojaIdsCidade = (lojaRows || []).map((r: any) => r.id);
    }

    const buildQuery = (status?: string, select: string = ATENDIMENTO_SELECT, limitar = true) => {
      let q = supabase.from('atendimentos_motos').select(select);
      if (status) q = q.eq('situacao', status);
      if (filterInteresse !== 'todos') q = q.eq('interesse', filterInteresse);
      if (filterTemperatura !== 'todos') q = q.eq('temperatura', filterTemperatura);
      if (lojaIdsCidade) q = q.in('loja_id', lojaIdsCidade);
      q = q.order('created_at', { ascending: false });
      if (!isSearching && status && limitar) q = q.limit(PER_STATUS_LIMIT);
      // Vendedores sempre veem apenas seus próprios atendimentos
      if (role === 'vendedor') {
        q = q.eq('vendedor_id', user!.id);
      } else if (filterVendedor !== 'todos') {
        q = q.eq('vendedor_id', filterVendedor);
      }
      if (dateFrom) q = q.gte('created_at', dateFrom.toISOString());
      if (dateTo) q = q.lte('created_at', dateTo.toISOString());
      return q;
    };

    // Vendas com a entrega da moto concluída saem do kanban.
    const entregaRes = await fetchAllRange<any>(() => supabase.from('pos_venda_processos')
      .select('atendimento_id').eq('etapa', 'ENTREGA DA MOTO').eq('concluida', true));
    const entregues = new Set(((entregaRes.data as any[]) || []).map((r) => r.atendimento_id));

    let data: any[];
    let error: any;
    if (isSearching) {
      // Busca traz todos os status de uma vez e filtra em memória — paginado,
      // senão o teto de 1000 linhas do PostgREST cortava os atendimentos mais
      // antigos antes do filtro (achado 2026-10-14: Juliano Weber, de 25/07,
      // não aparecia na busca com ~1.100 atendimentos na base).
      const result = await fetchAllRange(() => buildQuery());
      error = result.error;
      data = result.data || [];
    } else {
      // Vendido: lista leve de todos (filtros aplicados), tira os entregues e só
      // então pega os 50 mais recentes de cada coluna — senão o limit cortaria
      // vendas em andamento atrás de vendas já entregues.
      const [results, vendidosRes] = await Promise.all([
        Promise.all(statuses.map(s => buildQuery(s))),
        fetchAllRange<any>(() => buildQuery('vendido', 'id, venda_aprovacao_status', false)),
      ]);
      const emAndamento = ((vendidosRes.data as any[]) || []).filter((v) => !entregues.has(v.id));
      const idsVendidos = [
        ...emAndamento.filter((v) => v.venda_aprovacao_status !== 'aprovada').slice(0, PER_STATUS_LIMIT),
        ...emAndamento.filter((v) => v.venda_aprovacao_status === 'aprovada').slice(0, PER_STATUS_LIMIT),
      ].map((v) => v.id);
      const vendidosFull = idsVendidos.length
        ? await buildQuery('vendido', ATENDIMENTO_SELECT, false).in('id', idsVendidos)
        : { data: [] as any[], error: null };
      error = results.find(r => r.error)?.error || vendidosRes.error || vendidosFull.error;
      data = [...results.flatMap(r => r.data || []), ...(vendidosFull.data || [])];
    }
    // Busca: mesma regra — venda entregue não volta para o kanban.
    data = (data || []).filter((a: any) => !(a.situacao === 'vendido' && entregues.has(a.id)));
    if (error) {
      toast.error('Erro ao carregar atendimentos');
      console.error(error);
    } else {
      let results = ((data as any[]) || []).map((a) => ({ ...flattenMarcaModelo(a), loja: a.loja_empresas?.loja })) as unknown as Atendimento[];

      // Fetch estoque data for motos_interesse with estoque origin
      const estoqueRefs = results.flatMap((a: any) =>
        (a.motos_interesse || [])
          .filter((m: any) => m.origem === 'estoque' && m.estoque_moto_id)
          .map((m: any) => ({ id: m.estoque_moto_id as string, tipo: (m.estoque_tipo === '0km' ? '0km' : 'seminova') as EstoqueFonte }))
      );

      if (estoqueRefs.length > 0) {
        const estoqueList = await fetchEstoqueUnificado({ ids: estoqueRefs });
        const estoqueMap: Record<string, any> = {};
        for (const e of estoqueList) estoqueMap[(e as any).id] = e;
        for (const a of results as any[]) {
          for (const mi of (a.motos_interesse || [])) {
            if (mi.estoque_moto_id && estoqueMap[mi.estoque_moto_id]) {
              mi._estoque = estoqueMap[mi.estoque_moto_id];
            }
          }
        }
      }

      // Fetch avaliacoes to check for adquirida status
      const atendimentoIds = results.map(a => a.id);
      let adquiridaSet = new Set<string>();
      if (atendimentoIds.length > 0) {
        const { data: avalData } = await supabase
          .from('avaliacoes')
          .select('atendimento_id, situacao')
          .in('atendimento_id', atendimentoIds);
        if (avalData) {
          const avalMap: Record<string, string[]> = {};
          for (const av of avalData) {
            const atId = (av as any).atendimento_id;
            if (!avalMap[atId]) avalMap[atId] = [];
            avalMap[atId].push((av as any).situacao);
          }
          for (const [atId, situacoes] of Object.entries(avalMap)) {
            if (situacoes.length > 0 && situacoes.every(s => ['adquirida', 'estoque'].includes(s))) {
              adquiridaSet.add(atId);
            }
          }
        }
      }

      // Filter out atendimentos with interesse 'vender' where all motos were acquired
      results = results.filter(a => !(a.interesse === 'vender' && adquiridaSet.has(a.id)));

      if (search.trim()) {
        const s = normalizeSearch(search);
        // Placa/chassi também sem hífen/espaço: "SDE-5A72", "sde5a72" e "SDE 5A72" acham a mesma moto.
        const compacto = (v: string) => normalizeSearch(v).replace(/[^a-z0-9]/g, '');
        const sCompacto = compacto(search);
        results = results.filter(a => {
          const fields = [
            a.cliente?.nome_razao_social, a.cliente?.telefone, a.loja, a.interesse, a.situacao,
            a.origem, a.temperatura, a.tipo_atendimento, a.cliente?.clientes_fornecedores_enderecos?.[0]?.uf
          ];
          const motos = (a as any).motos_interesse || [];
          const motosAv = (a as any).avaliacoes || [];
          const motoFields = motos.flatMap((m: any) => [m.modelo, m.marca, m.ano, m._estoque?.modelo, m._estoque?.marca]);
          const motoAvFields = motosAv.flatMap((m: any) => [m.modelo, m.marca, m.placa, m.cor, m.ano_fabricacao, m.ano_modelo, m.km]);
          // Placa/chassi da moto de interesse (estoque) e da moto do cliente (avaliação).
          const placas = [
            ...motos.flatMap((m: any) => [m.chassi, m._estoque?.placa, m._estoque?.chassi]),
            ...motosAv.flatMap((m: any) => [m.placa, m.chassi]),
          ].filter(Boolean).map((v: any) => compacto(String(v)));
          const all = [...fields, ...motoFields, ...motoAvFields];
          return all.some(f => f && normalizeSearch(String(f)).includes(s))
            || (sCompacto.length >= 3 && placas.some((p: string) => p.includes(sCompacto)));
        });
      }
      if (filterCidade !== 'todos') {
        results = results.filter(a => matchesCidade((a as any).loja, filterCidade));
      }
      setAtendimentos(results);

      // Coluna Vendido: tag de NF-e / ATPV-e no lugar da tag de interesse.
      // ATPV-e (0km: RENAVE; seminova própria: saída RENAVE) vence a NF-e,
      // que é a etapa anterior — mesmo critério do card do Pós-Venda.
      const idsVendido = results.filter((a) => colunaDe(a) === 'vendido').map((a) => a.id);
      if (idsVendido.length) {
        const [nfRes, novasRes, seminovasRes] = await Promise.all([
          (supabase.from('nfe_entradas' as any) as any).select('atendimento_id, status, ambiente, created_at')
            .in('atendimento_id', idsVendido).like('operacao', 'venda%'),
          (supabase as any).from('estoque_motos_novas').select('atendimento_venda_id, renave_atpv_numero')
            .in('atendimento_venda_id', idsVendido).not('renave_atpv_numero', 'is', null),
          (supabase as any).from('estoque_motos').select('atendimento_venda_id, avaliacao:avaliacao_id(renave_saida_atpv_numero)')
            .in('atendimento_venda_id', idsVendido),
        ]);
        const comAtpv = new Set<string>([
          ...((novasRes.data as any[]) || []).map((e) => e.atendimento_venda_id),
          ...((seminovasRes.data as any[]) || []).filter((e) => e.avaliacao?.renave_saida_atpv_numero).map((e) => e.atendimento_venda_id),
        ]);
        const nfPorAtendimento: Record<string, any[]> = {};
        ((nfRes.data as any[]) || []).forEach((n) => { (nfPorAtendimento[n.atendimento_id] ??= []).push(n); });
        const tags: Record<string, NfeTag | null> = {};
        for (const id of idsVendido) {
          const tagNf = nfeTagFromRows(nfPorAtendimento[id]);
          // NF-e autorizada em produção fica verde no Showroom (pedido do usuário, 2026-11-22).
          tags[id] = comAtpv.has(id) ? TAG_ATPV
            : tagNf && tagNf.className.startsWith('bg-primary') ? { ...tagNf, className: TAG_ATPV.className }
            : tagNf;
        }
        setTagsVendido(tags);
      } else {
        setTagsVendido({});
      }
    }
    setLoading(false);
  }, [filterInteresse, filterTemperatura, filterVendedor, search, dateFrom, dateTo, filterCidade]);

  useEffect(() => { fetchAtendimentos(); }, [fetchAtendimentos]);

  const handleEdit = (id: string) => {
    setDetailOpen(false);
    setSelectedAtendimento(null);
    setEditingId(id);
    setShowForm(true);
  };

  const handleCardClick = (atendimento: Atendimento) => {
    setSelectedAtendimento(atendimento);
    setDetailOpen(true);
  };

  const handleFormClose = () => {
    setShowForm(false);
    setEditingId(null);
    fetchAtendimentos();
  };

  const handleDeleted = () => {
    setDetailOpen(false);
    setSelectedAtendimento(null);
    fetchAtendimentos();
  };

  const handleStatusUpdated = async () => {
    await fetchAtendimentos();
    if (selectedAtendimento) {
      const { data } = await supabase
        .from('atendimentos_motos')
        .select(ATENDIMENTO_SELECT)
        .eq('id', selectedAtendimento.id)
        .single();
      if (data) {
        const completo = flattenMarcaModelo(data);
        setSelectedAtendimento({ ...completo, loja: (data as any).loja_empresas?.loja } as unknown as Atendimento);
      }
    }
  };

  const handleStatusChange = async (id: string, status: SituacaoShowroom) => {
    const { error } = await supabase.from('atendimentos_motos').update({ situacao: status }).eq('id', id);
    if (error) {
      toast.error('Erro ao alterar status');
      console.error(error);
    } else {
      toast.success(`Status alterado para ${SITUACOES_SHOWROOM.find(s => s.value === status)?.label}`);
      fetchAtendimentos();
    }
  };

  if (detailOpen && selectedAtendimento && selectedAtendimento.situacao === 'vendido') {
    return (
      <VendaProcessoView
        key={selectedAtendimento.id}
        atendimento={selectedAtendimento}
        onClose={() => { setDetailOpen(false); setSelectedAtendimento(null); }}
        onEdit={handleEdit}
        onDeleted={handleDeleted}
        onStatusUpdated={handleStatusUpdated}
        onNavigateToNps={onNavigateToNps}
        onNavigateToPosCompra={onNavigateToPosCompra}
        etapaInicial={colunaDe(selectedAtendimento) === 'aguardando_aprovacao' ? 'aprovacao' : undefined}
      />
    );
  }

  if (detailOpen && selectedAtendimento) {
    return (
      <AtendimentoDetail
        atendimento={selectedAtendimento}
        onClose={() => { setDetailOpen(false); setSelectedAtendimento(null); }}
        onEdit={handleEdit}
        onDeleted={handleDeleted}
        onStatusUpdated={handleStatusUpdated}
      />
    );
  }

  if (showForm) {
    return <AtendimentoForm atendimentoId={editingId} onClose={handleFormClose} />;
  }

  const getColumnAtendimentos = (coluna: ColunaShowroom) =>
    atendimentos.filter(a => colunaDe(a) === coluna);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-row gap-3 items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Bike className="h-7 w-7 text-primary" />
            <h1 className="text-2xl font-bold text-foreground">Showroom</h1>
          </div>
          <p className="text-sm text-muted-foreground mt-0.5 hidden sm:block">Pipeline de atendimentos</p>
        </div>
        <Button onClick={() => setShowForm(true)} className="gap-2 bg-primary hover:bg-primary-dark text-primary-foreground shadow-soft shrink-0">
          <Plus className="h-4 w-4" />
          <span className="hidden sm:inline">Novo Atendimento</span>
        </Button>
      </div>

      {/* Search & Filters */}
      <div className="flex flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Buscar por nome, telefone ou placa..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-10 bg-card border-border"
          />
        </div>
        <Button variant="outline" onClick={() => setShowFilters(!showFilters)} className="gap-2 border-border text-foreground hover:bg-surface-hover shrink-0">
          <Filter className="h-4 w-4" />
          <span className="hidden sm:inline">Filtros</span>
        </Button>
      </div>

      <CidadeFilter value={filterCidade} onChange={setFilterCidade} className="hidden md:flex" />

      {showFilters && (
        <Card className="animate-fade-in border-border shadow-soft">
          <CardContent className="pt-4 space-y-3">
            <div className="block md:hidden">
              <CidadeFilter value={filterCidade} onChange={setFilterCidade} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Select value={filterInteresse} onValueChange={setFilterInteresse}>
              <SelectTrigger className="bg-card border-border"><SelectValue placeholder="Interesse" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                {INTERESSES.map(i => <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={filterTemperatura} onValueChange={setFilterTemperatura}>
              <SelectTrigger className="bg-card border-border"><SelectValue placeholder="Temperatura" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todas as temperaturas</SelectItem>
                {TEMPERATURAS.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>

            <Select value={filterVendedor} onValueChange={setFilterVendedor}>
              <SelectTrigger className="bg-card border-border"><SelectValue placeholder="Vendedor" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos os vendedores</SelectItem>
                {vendedores.map(v => <SelectItem key={v.user_id} value={v.user_id}>{v.nome}</SelectItem>)}
              </SelectContent>
            </Select>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn("justify-start text-left font-normal bg-card border-border", !dateFrom && "text-muted-foreground")}>
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {dateFrom ? format(dateFrom, "dd/MM/yyyy", { locale: ptBR }) : "Data início"}
                  {dateFrom && (
                    <X className="ml-auto h-3.5 w-3.5 text-muted-foreground hover:text-foreground" onClick={(e) => { e.stopPropagation(); setDateFrom(undefined); }} />
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={dateFrom}
                  onSelect={setDateFrom}
                  initialFocus
                  locale={ptBR}
                  className={cn("p-3 pointer-events-auto")}
                />
              </PopoverContent>
            </Popover>

            {/* Date To */}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className={cn("justify-start text-left font-normal bg-card border-border", !dateTo && "text-muted-foreground")}>
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {dateTo ? format(dateTo, "dd/MM/yyyy", { locale: ptBR }) : "Data fim"}
                  {dateTo && (
                    <X className="ml-auto h-3.5 w-3.5 text-muted-foreground hover:text-foreground" onClick={(e) => { e.stopPropagation(); setDateTo(undefined); }} />
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={dateTo}
                  onSelect={setDateTo}
                  initialFocus
                  locale={ptBR}
                  disabled={(date) => dateFrom ? date < dateFrom : false}
                  className={cn("p-3 pointer-events-auto")}
                />
              </PopoverContent>
            </Popover>
            </div>
            {(filterInteresse !== 'todos' || filterTemperatura !== 'todos' || filterVendedor !== 'todos' || dateFrom || dateTo || filterCidade !== 'todos') && (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => { setFilterInteresse('todos'); setFilterTemperatura('todos'); setFilterVendedor('todos'); setDateFrom(undefined); setDateTo(undefined); setFilterCidade('todos'); }}
              >
                <X className="h-3.5 w-3.5 mr-1" /> Limpar filtros
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Kanban Board */}
      {loading ? (
        <KanbanSkeleton columns={6} />
      ) : (
        <div className="overflow-x-auto pb-4 -mx-4 px-4 md:mx-0 md:px-0 md:overflow-x-visible">
          <div className="flex gap-4 min-w-max md:min-w-0 md:grid md:grid-cols-6">
            {KANBAN_COLUMNS.map(col => {
              const items = getColumnAtendimentos(col.value);
              return (
                <div key={col.value} className="w-[280px] shrink-0 md:w-auto md:shrink flex flex-col">
                  {/* Column header */}
                  <div className="flex items-center justify-between mb-3 px-1">
                    <div className="flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: col.hex }} />
                      <span className="text-sm font-semibold text-foreground">{col.label}</span>
                      <span className="text-xs text-muted-foreground bg-muted rounded-full px-2 py-0.5 font-medium">
                        {items.length}
                      </span>
                    </div>
                  </div>
                  {/* Column body */}
                  <div className="bg-muted/50 rounded-lg p-2.5 flex-1 min-h-[200px] space-y-2.5 border border-border/50">
                    {items.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center py-8">Nenhum atendimento</p>
                    ) : (
                      items.map(a => (
                        <AtendimentoCard
                          key={a.id}
                          atendimento={a}
                          onClick={() => handleCardClick(a)}
                          statusColorOverride={col.hex}
                          {...(col.value === 'vendido' ? { substituirInteresse: true, tagInteresse: tagsVendido[a.id] ?? null } : {})}
                        />
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default ShowroomTab;
