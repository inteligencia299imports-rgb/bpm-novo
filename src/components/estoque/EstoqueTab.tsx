import React, { useState, useEffect, useCallback, useRef } from 'react';
import ConsultaAutoria from '@/components/consulta/ConsultaAutoria';
import { podeAcessarAba } from '@/lib/abasPermissao';
import { SITE_URL } from '@/lib/siteMoto';
import MaintenanceBadges from '@/components/shared/MaintenanceBadges';
import { getTipoAquisicaoLabel, getTipoAquisicaoBadgeClass, tipoExibicaoEstoque } from '@/lib/tipoAquisicao';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Search, Filter, Package, Bike, X, ShoppingCart, ShoppingBag, Handshake, ClipboardCheck, FileText, Wrench, Calendar, User, AlertTriangle, ShieldAlert, RefreshCw, Download, LogOut, DollarSign, ArrowRightLeft, KeyRound, Camera, RectangleHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import KanbanSkeleton from '@/components/shared/KanbanSkeleton';
import PreparacaoProcessoDialog from '@/components/preparacao/PreparacaoProcessoDialog';
import { fetchEstoqueUnificado } from '@/lib/estoqueMoto';
import { fetchQuitacaoFinanciamentoPaga, fetchQuitacaoEstoque, formatarQuitacao, type Quitacao } from '@/lib/quitacaoEstoque';
import { MARCA_MODELO_SELECT, flattenMarcaModelo } from '@/lib/marcaModelo';
import { BPM_PROJETO_ID } from '@/lib/projeto';
import { firstLastName } from '@/lib/utils';
import StatusChangeDialog from '@/components/estoque/StatusChangeDialog';
import RetiradaDialog from '@/components/estoque/RetiradaDialog';
import TransferenciaEstoqueDialog from '@/components/estoque/TransferenciaEstoqueDialog';
import AlterarPrecoDialog from '@/components/estoque/AlterarPrecoDialog';
import TestRideDialog from '@/components/estoque/TestRideDialog';
import PlacaDialog from '@/components/estoque/PlacaDialog';
import AlertaDemonstracao from '@/components/estoque/AlertaDemonstracao';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export type EstoqueNavTarget =
  | { tab: 'showroom'; atendimentoId: string }
  | { tab: 'avaliacoes'; avaliacaoId: string }
  | { tab: 'pos_venda'; atendimentoId: string }
  | { tab: 'intermediacao'; atendimentoId: string; parte?: 'parte1' | 'parte2' }
  | { tab: 'pos_compra'; avaliacaoId: string }
  | { tab: 'consignacao'; avaliacaoId: string }
  | { tab: 'publicacoes'; avaliacaoId: string }
  | { tab: 'preparacao'; avaliacaoId: string };

interface EstoqueTabProps {
  onNavigateToTab?: (target: EstoqueNavTarget) => void;
}

// Configs
import {
  POS_VENDA_COLUMNS,
  POS_COMPRA_COLUMNS,
  CONSIGNACAO_COLUMNS,
} from '@/types/crm';

interface EstoqueItem {
  id: string;
  tipo: string;
  marca: string | null;
  categoria: string | null;
  modelo: string | null;
  cor: string | null;
  cilindrada: string | null;
  placa: string | null;
  chassi?: string | null;
  ano_fabricacao: string | null;
  ano_modelo: string | null;
  km: string | null;
  preco: number | null;
  preco_acao: number | null;
  empresa: string | null;
  loja?: string | null;
  loja_id?: string | null;
  loja_origem?: string | null;
  fonte?: string | null;
  // Moto em demonstração: empresa que enviou (dona fiscal); a loja é a de destino.
  demonstracao_empresa_id?: string | null;
  demonstracao_empresa?: string | null;
  uf?: string | null;
  status: string;
  observacoes: string | null;
  // Observação da moto do card "Dados da Moto" (avaliacoes.observacoes) —
  // compartilhada com Atendimento/Avaliações; distinta de `observacoes`
  // acima, que é o motivo de status do estoque.
  observacao_moto?: string | null;
  data_entrada: string;
  created_at: string;
  atendimento_venda_id: string | null;
  avaliacao_id: string | null;
  // From avaliacoes join
  tem_manual?: boolean | null;
  tem_chave_reserva?: boolean | null;
  manutencao_vencida?: boolean | null;
  tem_acessorios?: boolean | null;
  acessorios_descricao?: string | null;
  valor_quitacao?: number | null;
  crlv_url?: string | null;
  resultado_consulta?: string | null;
  classificacao?: string | null;
  data_venda?: string | null;
  valor_venda?: number | null;
  valor_sinal?: number | null;
  vendedor_nome?: string | null;
  // From atendimentos join (for ownership check)
  venda_vendedor_id?: string | null;
  // From avaliacoes join
  tipo_aquisicao?: string | null;
  pos_compra_status?: string | null;
  displayTipo?: string | null;
  // estoque_motos_novas — coluna própria ('nova' | 'test_ride')
  tipo_unidade?: string | null;
  // estoque_motos_novas — BIN liberada pela montadora (só 0km)
  bin_liberada?: boolean | null;
  bin_liberada_em?: string | null;
  // estoque_motos_novas — specs do grupo veicProd da NF-e (só 0km)
  potencia_motor?: string | number | null;
  peso_liquido?: string | number | null;
  peso_bruto?: string | number | null;
  numero_motor?: string | null;
  codigo_cor_fabricante?: string | null;
  codigo_cor_denatran?: string | null;
  codigo_marca_modelo_denatran?: string | null;
  icms_st_bc_retido?: string | number | null;
  icms_st_valor_substituto?: string | number | null;
  icms_st_valor_retido?: string | number | null;
  tipo_operacao?: string | null;
  condicao_veiculo?: string | null;
  tipo_combustivel?: string | null;
  especie_veiculo?: string | null;
  tipo_veiculo?: string | null;
  codigo_vin?: string | null;
  restricao_veiculo?: string | null;
  tipo_pintura?: string | null;
}

// Navigation target type removed - using EstoqueNavTarget from props

const STATUS_MAP: Record<string, { label: string; color: string }> = {
  disponivel: { label: 'Disponível', color: 'bg-success/15 text-success' },
  sinal: { label: 'Sinal', color: 'bg-[#b376c4]/15 text-[#b376c4]' },
  vendido: { label: 'Vendida', color: 'bg-muted text-muted-foreground' },
  servico: { label: 'Serviço', color: 'bg-orange-500/15 text-orange-600' },
  indisponivel_manual: { label: 'Indisponível', color: 'bg-destructive/15 text-destructive' },
  bloqueio_juridico: { label: 'Bloqueio Jurídico', color: 'bg-muted text-muted-foreground' },
  retirada: { label: 'Retirada', color: 'bg-amber-600/15 text-amber-700' },
};

const formatCurrency = (value: number | null) => {
  if (value == null) return '—';
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

const EstoqueTab = ({ onNavigateToTab }: EstoqueTabProps = {}) => {
  const { role, user, userName } = useAuth();
  const [items, setItems] = useState<EstoqueItem[]>([]);
  // avaliacao_id das motos com quitação do financiamento já paga (as demais com valor_quitacao > 0 mostram alerta).
  const [quitacaoPaga, setQuitacaoPaga] = useState<Set<string> | null>(null);
  // Quitação da compra (0km e test-ride): id da moto → em aberto / data do pagamento.
  const [quitacaoCompra, setQuitacaoCompra] = useState<Map<string, Quitacao> | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterMarca, setFilterMarca] = useState('todas');
  const [filterTipo, setFilterTipo] = useState('todos');
  const [filterStatus, setFilterStatus] = useState('disponivel');
  
  const [filterCidade, setFilterCidade] = useState<'todos' | 'Brasília' | 'Florianópolis' | 'Porto Alegre'>('todos');
  // Empresa (CNPJ) dona da loja onde a moto está — loja_empresas.empresa_id.
  const [filterEmpresa, setFilterEmpresa] = useState('todas');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 20;
  const [allMarcas, setAllMarcas] = useState<string[]>([]);
  const [reenviarItem, setReenviarItem] = useState<EstoqueItem | null>(null);
  // Ponto do último clique num card — âncora do menu "Acessar" (ver PopoverAnchor abaixo).
  const menuAnchorRef = useRef<{ getBoundingClientRect: () => DOMRect }>({
    getBoundingClientRect: () => DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 }),
  });
  const [reenviarAvaliacaoData, setReenviarAvaliacaoData] = useState<any>(null);
  const [reenviarLoading, setReenviarLoading] = useState(false);
  const [retiradaDates, setRetiradaDates] = useState<Record<string, string>>({});
  const [statusChangeItem, setStatusChangeItem] = useState<EstoqueItem | null>(null);
  const [retiradaItem, setRetiradaItem] = useState<EstoqueItem | null>(null);
  const [consultaItem, setConsultaItem] = useState<EstoqueItem | null>(null);
  const [precoItem, setPrecoItem] = useState<EstoqueItem | null>(null);
  const [transferenciaItem, setTransferenciaItem] = useState<EstoqueItem | null>(null);
  const [testRideItem, setTestRideItem] = useState<EstoqueItem | null>(null);
  const [placaItem, setPlacaItem] = useState<EstoqueItem | null>(null);
  // Moto em demonstração: o administrativo conclui a transferência definitiva (libera a NF-e de venda).
  const [concluirDemoItem, setConcluirDemoItem] = useState<EstoqueItem | null>(null);
  const [concluindoDemo, setConcluindoDemo] = useState(false);
  const concluirDemonstracao = async () => {
    if (!concluirDemoItem) return;
    setConcluindoDemo(true);
    try {
      const { error } = await (supabase as any)
        .from(concluirDemoItem.fonte === '0km' ? 'estoque_motos_novas' : 'estoque_motos')
        .update({ demonstracao_empresa_id: null, demonstracao_concluida_em: new Date().toISOString() })
        .eq('id', concluirDemoItem.id);
      if (error) throw error;
      await supabase.from('status_history').insert({
        entity_id: concluirDemoItem.id,
        entity_type: 'estoque',
        status: 'TRANSFERÊNCIA DEFINITIVA',
        changed_by: user?.id || null,
        changed_by_name: userName || null,
        observacoes: `Demonstração encerrada: transferência definitiva da empresa ${concluirDemoItem.demonstracao_empresa || 'de origem'} para a ${concluirDemoItem.loja || 'loja de destino'}.`,
      });
      toast.success('Transferência definitiva concluída');
      setConcluirDemoItem(null);
      fetchEstoque();
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao concluir a transferência definitiva');
    } finally {
      setConcluindoDemo(false);
    }
  };
  const [idsWithNfeVenda0km, setIdsWithNfeVenda0km] = useState<Set<string>>(new Set());
  const [idsWithNfeVendaSeminova, setIdsWithNfeVendaSeminova] = useState<Set<string>>(new Set());
  const [idsComTransferencia0kmProducao, setIdsComTransferencia0kmProducao] = useState<Set<string>>(new Set());
  const [idsComTransferenciaSeminovaProducao, setIdsComTransferenciaSeminovaProducao] = useState<Set<string>>(new Set());
  // Saída de transferência (real ou "demonstração" — mesma operação, sem
  // depender da entrada) autorizada em produção e ainda não cancelada —
  // cobre o "estoque negativo": moto já vendida na origem mas com a saída
  // ainda aberta, sem entrada (não é uma transferência de propriedade de
  // verdade). Ver "Transferir" no menu de moto 0km já vendida.
  const [idsComTransferenciaSaida0kmAtiva, setIdsComTransferenciaSaida0kmAtiva] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetchEstoqueUnificado(filterStatus !== 'todos' ? { status: filterStatus } : {}).then((lista) => {
      const unique = [...new Set(lista.map((d: any) => d.marca).filter(Boolean))].sort();
      setAllMarcas(unique as string[]);
    });
  }, [filterStatus, filterTipo]);

  const fetchEstoque = useCallback(async () => {
    setLoading(true);
    try {
      const lista = await fetchEstoqueUnificado(filterStatus !== 'todos' ? { status: filterStatus } : {});
      // Get vendedor names for items with atendimento_venda_id
      const vendedorIds = [...new Set(lista.map((d: any) => d.venda_vendedor_id).filter(Boolean))];
      const vendedorMap: Record<string, string> = {};
      if (vendedorIds.length > 0) {
        const { data: roles } = await (supabase as any).from('user_roles').select('user_id, nome').in('user_id', vendedorIds).eq('projeto_id', BPM_PROJETO_ID);
        if (roles) {
          for (const r of roles) vendedorMap[r.user_id] = firstLastName(r.nome);
        }
      }
      const data = lista;
      let mapped = lista.map((m: any) => ({
        ...m,
        vendedor_nome: m.venda_vendedor_id ? (vendedorMap[m.venda_vendedor_id] || null) : null,
        displayTipo: m.tipo_aquisicao || m.tipo,
      }));
      // Filtros que dependem de campos derivados (não dá pra .eq no banco)
      if (filterMarca !== 'todas') mapped = mapped.filter((m: any) => m.marca === filterMarca);
      if (filterTipo !== 'todos') {
        mapped = mapped.filter((m: any) => {
          if (filterTipo === 'test_ride') return m.tipo_unidade === 'test_ride';
          if (filterTipo === '0km') return m.tipo === '0km' && m.tipo_unidade !== 'test_ride';
          // Test-Ride conta como seminova própria (pedido do usuário, 2026-11-24): entra em "Própria".
          if (filterTipo === 'propria' && tipoExibicaoEstoque(m) === 'test_ride') return true;
          return m.tipo === filterTipo;
        });
      }
      // Motos de repasse aparecem no estoque como as próprias (voltou a ser
      // tipo de aquisição em 2026-10-15 — antes ficavam ocultas daqui).
      setItems(mapped);

      // Quitação do financiamento: alerta no card enquanto não estiver paga.
      const comQuitacao = mapped.filter((m: any) => m.tipo !== '0km' && m.avaliacao_id && Number(m.valor_quitacao || 0) > 0).map((m: any) => m.avaliacao_id);
      fetchQuitacaoFinanciamentoPaga(comQuitacao).then(setQuitacaoPaga).catch(() => setQuitacaoPaga(new Set()));

      // Quitação da compra — só 0km e test-ride (mesma regra do Relatório de Estoque).
      const comQuitacaoCompra = mapped.filter((m: any) => m.tipo === '0km' || tipoExibicaoEstoque(m) === 'test_ride');
      fetchQuitacaoEstoque(comQuitacaoCompra).then(setQuitacaoCompra).catch(() => setQuitacaoCompra(new Map()));

      // Data da retirada (histórico 'RETIRADA' do estoque)
      const estoqueIds = (data || []).map((d: any) => d.id);
      if (estoqueIds.length > 0) {
        const { data: histData } = await supabase
          .from('status_history')
          .select('entity_id, status, created_at')
          .eq('entity_type', 'estoque')
          .in('entity_id', estoqueIds)
          .order('created_at', { ascending: true });
        const retMap: Record<string, string> = {};
        (histData || []).forEach((h: any) => {
          if (h.status === 'RETIRADA' && !retMap[h.entity_id]) retMap[h.entity_id] = h.created_at;
        });
        setRetiradaDates(retMap);
      } else {
        setRetiradaDates({});
      }

      // Fetch which 0km items already têm NF-e de venda autorizada em produção
      // — trava "Alterar Preço"/"Test-Ride" (mudar depois da venda faturada não faz sentido).
      const zeroKmIds = mapped.filter((m: any) => m.fonte === '0km').map((m: any) => m.id);
      if (zeroKmIds.length > 0) {
        const { data: nfData } = await supabase
          .from('nfe_entradas' as any)
          .select('estoque_moto_nova_id')
          .eq('operacao', 'venda_0km')
          .eq('status', 'processada')
          .eq('ambiente', 'producao')
          .in('estoque_moto_nova_id', zeroKmIds);
        setIdsWithNfeVenda0km(new Set((nfData || []).map((n: any) => n.estoque_moto_nova_id)));

        // Motos 0km que já concluíram uma transferência fiscal entre empresas
        // (NF-e de entrada em produção) — a sincronização com o RENAVE (achado
        // real 2026-09-28, chassi 95V5D00AATM000086) precisa continuar
        // acessível mesmo depois da moto ser vendida, já que a transferência
        // é anterior e independente da venda.
        const { data: nfTransfData } = await supabase
          .from('nfe_entradas' as any)
          .select('estoque_moto_nova_id')
          .eq('operacao', 'transferencia_entrada_0km')
          .eq('status', 'processada')
          .eq('ambiente', 'producao')
          .in('estoque_moto_nova_id', zeroKmIds);
        setIdsComTransferencia0kmProducao(new Set((nfTransfData || []).map((n: any) => n.estoque_moto_nova_id)));

        // Saída de transferência/"demonstração" autorizada em produção e
        // ainda não cancelada, independente de ter entrada — cobre o
        // "estoque negativo" (moto já vendida na origem, saída ainda aberta).
        const { data: nfSaidaAtivaData } = await supabase
          .from('nfe_entradas' as any)
          .select('estoque_moto_nova_id')
          .eq('operacao', 'transferencia_saida_0km')
          .eq('status', 'processada')
          .eq('ambiente', 'producao')
          .in('estoque_moto_nova_id', zeroKmIds);
        setIdsComTransferenciaSaida0kmAtiva(new Set((nfSaidaAtivaData || []).map((n: any) => n.estoque_moto_nova_id)));
      } else {
        setIdsWithNfeVenda0km(new Set());
        setIdsComTransferencia0kmProducao(new Set());
        setIdsComTransferenciaSaida0kmAtiva(new Set());
      }

      // Mesma checagem pra seminova — moto vendida sem NF de venda ainda
      // emitida em produção ainda pode ser transferida entre empresas.
      const seminovaIds = mapped.filter((m: any) => m.fonte !== '0km').map((m: any) => m.id);
      if (seminovaIds.length > 0) {
        const { data: nfSeminovaData } = await supabase
          .from('nfe_entradas' as any)
          .select('estoque_moto_id')
          .eq('operacao', 'venda_seminova')
          .eq('status', 'processada')
          .eq('ambiente', 'producao')
          .in('estoque_moto_id', seminovaIds);
        setIdsWithNfeVendaSeminova(new Set((nfSeminovaData || []).map((n: any) => n.estoque_moto_id)));

        // Mesmo padrão do 0km (idsComTransferencia0kmProducao): motos seminovas
        // que já passaram por uma transferência fiscal entre empresas mantêm
        // acesso ao diálogo (pra ver/baixar as DANFE's) mesmo depois de
        // vendidas — pedido do usuário, 2026-09-30. Diferente do 0km, a
        // transferência de seminova casa por avaliacao_id, não estoque_moto_id
        // (ver keyBy: 'avaliacao' em emitir-nfe-compra) — mapeia de volta pro
        // id do item de estoque, que é a chave usada no menu.
        const avaliacaoPorEstoqueId = new Map(
          mapped.filter((m: any) => m.fonte !== '0km' && m.avaliacao_id).map((m: any) => [m.avaliacao_id, m.id]),
        );
        const seminovaAvaliacaoIds = Array.from(avaliacaoPorEstoqueId.keys());
        if (seminovaAvaliacaoIds.length > 0) {
          const { data: nfTransfSeminovaData } = await supabase
            .from('nfe_entradas' as any)
            .select('avaliacao_id')
            .eq('operacao', 'transferencia_entrada')
            .eq('status', 'processada')
            .eq('ambiente', 'producao')
            .in('avaliacao_id', seminovaAvaliacaoIds);
          setIdsComTransferenciaSeminovaProducao(new Set(
            (nfTransfSeminovaData || []).map((n: any) => avaliacaoPorEstoqueId.get(n.avaliacao_id)).filter(Boolean),
          ));
        } else {
          setIdsComTransferenciaSeminovaProducao(new Set());
        }
      } else {
        setIdsWithNfeVendaSeminova(new Set());
        setIdsComTransferenciaSeminovaProducao(new Set());
      }
    } catch (err: any) {
      toast.error('Erro ao carregar estoque');
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [filterStatus, filterMarca, filterTipo]);

  useEffect(() => { fetchEstoque(); }, [fetchEstoque]);

  // Anúncios no ar no site (aba Publicações): avaliação -> endereço da página. Só os que a view pública mostra
  // (publicada e ainda à venda), para o carrinho nunca levar a uma página que não existe.
  // anunciosFora: anúncio desativado ou publicado mas fora do site (ex.: moto com sinal) -> carrinho vermelho, sem link.
  const [anunciosSite, setAnunciosSite] = useState<Map<string, string>>(new Map());
  const [anunciosFora, setAnunciosFora] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    (async () => {
      const [{ data: pub }, { data: visiveis }] = await Promise.all([
        (supabase as any).from('site_motos').select('id, avaliacao_id, slug, etapa').in('etapa', ['publicada', 'desativada']),
        (supabase as any).from('site_motos_publicas').select('id'),
      ]);
      const noAr = new Set(((visiveis as any[]) || []).map((v) => v.id));
      const lista = (pub as any[]) || [];
      setAnunciosSite(new Map(lista.filter((p) => p.slug && noAr.has(p.id)).map((p) => [p.avaliacao_id, p.slug])));
      setAnunciosFora(new Map(lista.filter((p) => !noAr.has(p.id)).map((p) => [
        p.avaliacao_id,
        p.etapa === 'desativada' ? 'Anúncio desativado (fora do site)' : 'Anúncio fora do site (moto com sinal)',
      ])));
    })();
  }, []);

  const CIDADE_LOJAS: Record<string, string[]> = {
    'Brasília': ['299i', '299s', 'Aventura', 'Ducati BSB'],
    'Florianópolis': ['299f', 'Ducati FLN'],
    'Porto Alegre': ['299p', 'Ducati POA'],
  };
  const filtered = items.filter((item: any) => {
    if (filterCidade !== 'todos' && !CIDADE_LOJAS[filterCidade].includes(item.loja_origem)) return false;
    if (filterEmpresa !== 'todas' && item.empresa !== filterEmpresa) return false;
    if (!search) return true;
    const s = search.toLowerCase();
    return [item.marca, item.modelo, item.placa, item.chassi, item.cor, item.cilindrada, item.empresa, item.observacoes, item.observacao_moto]
      .some(v => v?.toLowerCase().includes(s));
  });

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  useEffect(() => { setPage(1); }, [search, filterMarca, filterTipo, filterStatus, filterEmpresa, filterCidade]);
  const empresasOpcoes = Array.from(new Set(
    items.map((i: any) => i.empresa).filter(Boolean).concat(filterEmpresa !== 'todas' ? [filterEmpresa] : []),
  )).sort((a: any, b: any) => String(a).localeCompare(String(b), 'pt-BR')) as string[];

  // --- Navigation handlers (delegate to parent tab) ---

  const nav = (target: EstoqueNavTarget) => {
    if (onNavigateToTab) onNavigateToTab(target);
  };

  const handleOpenReenviar = async (item: EstoqueItem) => {
    setReenviarLoading(true);
    try {
      // Moto com O.S. aberta no ofc: a preparação já está em "oficina" e volta
      // sozinha quando a O.S. for finalizada — reenviar deixaria "em aberto"
      // (achado real 2026-10-19, RPT8E74 com a O.S. #0212). Sem O.S., segue igual.
      const { data: osAberta } = await (supabase as any).rpc('os_aberta_da_moto', { _avaliacao_id: item.avaliacao_id });
      if (osAberta) {
        toast.error(`Moto com O.S. ${osAberta} aberta na Oficina — não pode ser reenviada para preparação. Ela volta automaticamente quando a O.S. for finalizada.`);
        return;
      }
      const { data: avaliacaoRaw } = await supabase
        .from('avaliacoes')
        .select(`*, ${MARCA_MODELO_SELECT}, atendimento:atendimento_id(loja, cliente:clientes_fornecedores(nome_razao_social))`)
        .eq('id', item.avaliacao_id!)
        .single();
      if (avaliacaoRaw) {
        const avaliacao = flattenMarcaModelo(avaliacaoRaw as any);
        setReenviarAvaliacaoData({
          ...avaliacao,
          moto: avaliacao,
          atendimento: (avaliacao as any).atendimento,
        });
      }
      // Only open dialog after data is ready
      setReenviarItem(item);
    } catch (err) {
      console.error(err);
    } finally {
      setReenviarLoading(false);
    }
  };

  // Atalhos do menu da moto filtrados pelo perfil (2026-11-22): some o atalho
  // para aba sem acesso; avaliador só consulta (sem alterar preço/status,
  // transferir, reenviar para a preparação, placa, RENAVE).
  const ABA_DO_ATALHO: Record<string, string> = {
    'Venda': 'showroom', 'Avaliação': 'avaliacoes', 'Pós-Venda': 'pos_venda',
    'Intermediação 1': 'intermediacao', 'Intermediação 2': 'intermediacao',
    'Pós-Compra': 'pos_compra', 'Consignação': 'consignacao', 'Publicação': 'publicacoes',
    'Preparação': 'preparacao',
  };
  const getNavigationOptions = (item: EstoqueItem) => {
    const opts = getNavigationOptionsBase(item).filter((opt) => {
      const aba = ABA_DO_ATALHO[opt.label];
      if (aba && !podeAcessarAba(aba, role)) return false;
      if (role !== 'avaliador') return true;
      if (['Avaliação', 'Publicação', 'Consulta', 'CRLV', 'Venda'].includes(opt.label)) return true;
      // Preparação: só o atalho de navegação (moto em serviço), não o "reenviar".
      return opt.label === 'Preparação' && item.status === 'servico';
    });
    // Moto em demonstração: só o administrativo (e o master) conclui a transferência definitiva.
    if (item.demonstracao_empresa_id && (role === 'administrativo' || role === 'master')) {
      opts.push({
        label: 'Concluir transferência definitiva',
        icon: <ArrowRightLeft className="h-4 w-4" />,
        action: () => setConcluirDemoItem(item),
      });
    }
    return opts;
  };

  const getNavigationOptionsBase = (item: EstoqueItem) => {
    const options: { label: string; icon: React.ReactNode; action: () => void }[] = [];
    const isVendedor = role === 'vendedor';
    const isOwnSale = item.venda_vendedor_id === user?.id;

    const addCrlvOption = () => {
      if (!item.crlv_url) return;

      options.push({
        label: 'CRLV',
        icon: <Download className="h-4 w-4" />,
        action: () => {
          const link = document.createElement('a');
          link.href = item.crlv_url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.click();
        },
      });
    };

    const addConsultaOption = () => {
      if (!item.resultado_consulta || item.resultado_consulta.trim().length === 0) return;

      options.push({
        label: 'Consulta',
        icon: <Search className="h-4 w-4" />,
        action: () => setConsultaItem(item),
      });
    };

    // Placa: só 0km test-ride (pode ser emplacada). Liberada também com a moto
    // vendida/com sinal, mesmo após a NF-e de venda (pedido do usuário,
    // 2026-11-30: a TQV5D89 foi vendida sem placa e não aparecia na busca).
    const addPlacaOption = () => {
      if (item.tipo !== '0km' || item.tipo_unidade !== 'test_ride') return;
      options.push({
        label: item.placa ? 'Placa ✓' : 'Placa',
        icon: <RectangleHorizontal className="h-4 w-4" />,
        action: () => setPlacaItem(item),
      });
    };

    // Vendedor: only show "Venda" if sold/reserved AND it's their sale
    if (isVendedor) {
      if (item.atendimento_venda_id && (item.status === 'vendido' || item.status === 'sinal') && isOwnSale) {
        options.push({
          label: 'Venda',
          icon: <Bike className="h-4 w-4" />,
          action: () => nav({ tab: 'showroom', atendimentoId: item.atendimento_venda_id! }),
        });
      }

      addConsultaOption();
      addCrlvOption();
      return options;
    }

    if (item.atendimento_venda_id && (item.status === 'vendido' || item.status === 'sinal')) {
      options.push({
        label: 'Venda',
        icon: <Bike className="h-4 w-4" />,
        action: () => nav({ tab: 'showroom', atendimentoId: item.atendimento_venda_id! }),
      });
      // 0km vendida/reservada: menu fica só com "Venda" (+ "Pós-Venda" quando
      // já vendida de vez, não só sinal) — dados fiscais, RENAVE etc. já
      // ficam acessíveis de dentro do processo de venda, não precisa
      // duplicar aqui uma vez que a moto saiu de "disponível".
      if (item.tipo === '0km') {
        if (item.status === 'vendido') {
          options.push({
            label: 'Pós-Venda',
            icon: <ShoppingBag className="h-4 w-4" />,
            action: () => nav({ tab: 'pos_venda', atendimentoId: item.atendimento_venda_id! }),
          });
        }
        // Preço ainda pode ser alterado com sinal/venda em aberto — só trava
        // depois que a NF-e de venda é emitida em produção. Mesmo NF-e de
        // venda também trava a transferência (venda já fiscalmente fechada
        // com essa empresa).
        if (!idsWithNfeVenda0km.has(item.id)) {
          options.push({
            label: 'Alterar Preço',
            icon: <DollarSign className="h-4 w-4" />,
            action: () => setPrecoItem(item),
          });
          options.push({
            label: 'Transferir',
            icon: <ArrowRightLeft className="h-4 w-4" />,
            action: () => setTransferenciaItem(item),
          });
        } else if (idsComTransferencia0kmProducao.has(item.id)) {
          // Já vendida (NF de venda fecha a transferência pro "Transferir"
          // normal), mas a transferência entre empresas é anterior e
          // independente da venda — mantém acesso só pra ver o histórico e
          // sincronizar o RENAVE (achado real 2026-09-28, chassi
          // 95V5D00AATM000086: sem isso não tinha como acionar a sincronização
          // depois que a moto já constava como vendida).
          options.push({
            label: 'Sincronizar RENAVE',
            icon: <ArrowRightLeft className="h-4 w-4" />,
            action: () => setTransferenciaItem(item),
          });
        } else if (idsComTransferenciaSaida0kmAtiva.has(item.id)) {
          // Saída de transferência/"demonstração" ativa mas SEM entrada
          // (achado real 2026-09-30, chassi 95V1200AATM000012: moto vendida
          // na própria empresa de origem enquanto a saída continua aberta —
          // "estoque negativo") — mantém "Transferir" acessível pra ver/
          // cancelar a saída, mesmo com a moto já vendida.
          options.push({
            label: 'Transferir',
            icon: <ArrowRightLeft className="h-4 w-4" />,
            action: () => setTransferenciaItem(item),
          });
        }
        addPlacaOption();
        return options;
      }
    }

    if (item.avaliacao_id) {
      options.push({
        label: 'Avaliação',
        icon: <ClipboardCheck className="h-4 w-4" />,
        action: () => nav({ tab: 'avaliacoes', avaliacaoId: item.avaliacao_id! }),
      });
    }

    if (item.atendimento_venda_id && item.status === 'vendido' && item.tipo === 'propria') {
      options.push({
        label: 'Pós-Venda',
        icon: <ShoppingBag className="h-4 w-4" />,
        action: () => nav({ tab: 'pos_venda', atendimentoId: item.atendimento_venda_id! }),
      });
    }

    if (item.atendimento_venda_id && item.status === 'vendido' && item.tipo === 'consignada') {
      options.push({
        label: 'Intermediação 1',
        icon: <Handshake className="h-4 w-4" />,
        action: () => nav({ tab: 'intermediacao', atendimentoId: item.atendimento_venda_id!, parte: 'parte1' }),
      });
      options.push({
        label: 'Intermediação 2',
        icon: <Handshake className="h-4 w-4" />,
        action: () => nav({ tab: 'intermediacao', atendimentoId: item.atendimento_venda_id!, parte: 'parte2' }),
      });
    }

    if (item.avaliacao_id && item.tipo === 'propria') {
      options.push({
        label: 'Pós-Compra',
        icon: <ShoppingCart className="h-4 w-4" />,
        action: () => nav({ tab: 'pos_compra', avaliacaoId: item.avaliacao_id! }),
      });
    }

    if (item.avaliacao_id && item.tipo === 'consignada') {
      options.push({
        label: 'Consignação',
        icon: <FileText className="h-4 w-4" />,
        action: () => nav({ tab: 'consignacao', avaliacaoId: item.avaliacao_id! }),
      });
    }

    if (item.avaliacao_id && (item.status === 'disponivel' || item.status === 'sinal' || item.status === 'vendido')) {
      options.push({
        label: 'Preparação',
        icon: <Wrench className="h-4 w-4" />,
        action: () => handleOpenReenviar(item),
      });
    } else if (item.avaliacao_id && item.status === 'servico') {
      options.push({
        label: 'Preparação',
        icon: <Wrench className="h-4 w-4" />,
        action: () => nav({ tab: 'preparacao', avaliacaoId: item.avaliacao_id! }),
      });
    }

    // Publicação (anúncio no site): seminova ainda na aba Publicações (vendida/retirada e test-ride não entram).
    if (item.avaliacao_id && item.tipo !== '0km' && !['vendido', 'retirada'].includes(item.status) && item.tipo_unidade !== 'test_ride') {
      options.push({
        label: 'Publicação',
        icon: <Camera className="h-4 w-4" />,
        action: () => nav({ tab: 'publicacoes', avaliacaoId: item.avaliacao_id! }),
      });
    }

    // Alterar Status (Indisponível/Bloqueio Jurídico + observação) vale para seminova e 0km,
    // inclusive Test-Ride. Retirada só aparece para consignada (filtro dentro do diálogo).
    if (['disponivel', 'indisponivel_manual', 'bloqueio_juridico'].includes(item.status)) {
      options.push({
        label: 'Alterar Status',
        icon: <RefreshCw className="h-4 w-4" />,
        action: () => setStatusChangeItem(item),
      });
    }

    // Transferência entre empresas do grupo — seminova e 0km (cada um com seu
    // próprio par de NF-e's e chave: avaliacao_id x id de estoque_motos_novas,
    // ver TransferenciaEstoqueDialog). Disponível também se a moto já estiver
    // vendida/com sinal, contanto que a NF-e de venda ainda não tenha sido
    // emitida em produção — depois disso a venda já está fiscalmente fechada
    // com aquela empresa, não faz mais sentido INICIAR uma nova transferência.
    const nfVendaSet = item.tipo === '0km' ? idsWithNfeVenda0km : idsWithNfeVendaSeminova;
    const vendidaSemNfe = (item.status === 'vendido' || item.status === 'sinal') && !nfVendaSet.has(item.id);
    // Pedido do usuário, 2026-09-30: mesmo depois da venda faturada, mantém
    // acesso ao diálogo se essa moto já passou por uma transferência entre
    // empresas antes de ser vendida — só pra ver/baixar as DANFE's (o próprio
    // diálogo trava o botão Cancelar nesse caso, venda já fechada).
    const transferenciaSet = item.tipo === '0km' ? idsComTransferencia0kmProducao : idsComTransferenciaSeminovaProducao;
    const vendidaComTransferencia = nfVendaSet.has(item.id) && transferenciaSet.has(item.id);
    if (item.status === 'disponivel' || vendidaSemNfe || vendidaComTransferencia) {
      options.push({
        label: 'Transferir',
        icon: <ArrowRightLeft className="h-4 w-4" />,
        action: () => setTransferenciaItem(item),
      });
    }

    if (item.tipo === '0km') {
      // Preço e Test-Ride só fazem sentido antes da NF-e de venda ser emitida.
      if (!idsWithNfeVenda0km.has(item.id)) {
        options.push({
          label: 'Alterar Preço',
          icon: <DollarSign className="h-4 w-4" />,
          action: () => setPrecoItem(item),
        });
        options.push({
          label: item.tipo_unidade === 'test_ride' ? 'Test-Ride ✓' : 'Test-Ride',
          icon: <Bike className="h-4 w-4" />,
          action: () => setTestRideItem(item),
        });
        addPlacaOption();
      }
      // BIN (liberação da montadora): desde 2026-11-12 é a etapa LIBERAÇÃO DA
      // BIN do pós-venda — o Estoque só mostra (trigger trg_pos_venda_bin_sync).
    }

    addConsultaOption();

    addCrlvOption();

    return options;
  };

  return (
    <>
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Package className="h-7 w-7 text-primary" />
          <h1 className="text-2xl font-bold text-foreground">Estoque</h1>
          <Badge variant="secondary" className="ml-1">{filtered.length}</Badge>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="space-y-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar por marca, modelo, placa..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Button
            variant={showFilters ? 'default' : 'outline'}
            size="icon"
            className="md:hidden shrink-0"
            onClick={() => setShowFilters(!showFilters)}
          >
            <Filter className="h-4 w-4" />
          </Button>
        </div>

        <div className={`space-y-3 ${showFilters ? 'block' : 'hidden md:block'}`}>
          <div className="flex flex-wrap items-center gap-1">
            {(['todos', 'Brasília', 'Florianópolis', 'Porto Alegre'] as const).map(c => (
              <Button
                key={c}
                size="sm"
                variant={filterCidade === c ? 'default' : 'outline'}
                className="rounded-full px-4 h-8 text-xs font-medium"
                onClick={() => setFilterCidade(c)}
              >
                {c === 'todos' ? 'Todas Cidades' : c}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="disponivel">Disponível</SelectItem>
                <SelectItem value="servico">Serviço</SelectItem>
                <SelectItem value="indisponivel_manual">Indisponível</SelectItem>
                <SelectItem value="bloqueio_juridico">Bloqueio Jurídico</SelectItem>
                <SelectItem value="sinal">Sinal</SelectItem>
                <SelectItem value="vendido">Vendida</SelectItem>
                <SelectItem value="retirada">Retirada</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterMarca} onValueChange={setFilterMarca}>
              <SelectTrigger><SelectValue placeholder="Marca" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas as marcas</SelectItem>
                {allMarcas.map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={filterTipo} onValueChange={setFilterTipo}>
              <SelectTrigger><SelectValue placeholder="Tipo" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos os tipos</SelectItem>
                <SelectItem value="propria">Própria</SelectItem>
                <SelectItem value="consignada">Consignada</SelectItem>
                <SelectItem value="0km">0KM</SelectItem>
                <SelectItem value="test_ride">Test-Ride</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterEmpresa} onValueChange={setFilterEmpresa}>
              <SelectTrigger><SelectValue placeholder="Empresa" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas as empresas</SelectItem>
                {empresasOpcoes.map(e => <SelectItem key={e} value={e}>{e}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {(filterStatus !== 'disponivel' || filterMarca !== 'todas' || filterTipo !== 'todos' || filterCidade !== 'todos' || filterEmpresa !== 'todas') && (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => { setFilterStatus('disponivel'); setFilterMarca('todas'); setFilterTipo('todos'); setFilterCidade('todos'); setFilterEmpresa('todas'); }}
            >
              <X className="h-3.5 w-3.5 mr-1" /> Limpar filtros
            </Button>
          )}
        </div>
      </div>
      {/* List */}
      {loading ? (
        <KanbanSkeleton columns={3} />
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-muted-foreground">
            <Bike className="h-12 w-12 mb-3 opacity-40" />
            <p className="text-sm">Nenhuma moto encontrada no estoque.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {Object.entries(
            paginated.reduce<Record<string, EstoqueItem[]>>((acc, item) => {
              (acc[item.marca] = acc[item.marca] || []).push(item);
              return acc;
            }, {})
          )
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([marca, motos]) => (
              <div key={marca}>
                <div className="flex items-center gap-2 mb-3">
                  <h2 className="text-sm font-semibold text-foreground">{marca}</h2>
                  <Badge variant="outline" className="text-xs">{motos.length}</Badge>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {motos.map(item => {
                    const navOptions = getNavigationOptions(item);
                    const hasOptions = navOptions.length > 0;

                    const cardEl = (
                      <Card className={`transition-shadow ${hasOptions ? 'hover:shadow-md cursor-pointer' : ''}`}>
                        <CardContent className="p-4 space-y-3">
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="font-semibold text-foreground">{item.modelo}</p>
                              <p className="text-xs text-muted-foreground">
                                {[item.ano_fabricacao, item.ano_modelo].filter(Boolean).join('/')}
                                {item.cilindrada ? ` · ${item.cilindrada}cc` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {item.avaliacao_id && anunciosSite.has(item.avaliacao_id) && (
                                <a
                                  href={`${SITE_URL}/seminovas/${anunciosSite.get(item.avaliacao_id)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="Ver anúncio no site"
                                  onClick={(e) => e.stopPropagation()}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  className="text-primary hover:opacity-80"
                                >
                                  <ShoppingCart className="h-4 w-4" fill="currentColor" />
                                </a>
                              )}
                              {item.avaliacao_id && !anunciosSite.has(item.avaliacao_id) && anunciosFora.has(item.avaliacao_id) && (
                                // Anúncio existe mas não está no site (desativado ou moto com sinal): só indica, sem link.
                                <span title={anunciosFora.get(item.avaliacao_id)} className="text-destructive">
                                  <ShoppingCart className="h-4 w-4" fill="currentColor" />
                                </span>
                              )}
                              <Badge className={STATUS_MAP[item.status]?.color || 'bg-muted text-muted-foreground'}>
                                {STATUS_MAP[item.status]?.label || item.status}
                              </Badge>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                            {item.tipo === '0km' ? (
                              <>
                                {item.chassi && (
                                  <>
                                    <span className="text-muted-foreground">Chassi</span>
                                    <span className="font-medium text-foreground">{item.chassi}</span>
                                  </>
                                )}
                                {/* Test-ride emplacada (estoque_motos_novas.placa) */}
                                {item.placa && (
                                  <>
                                    <span className="text-muted-foreground">Placa</span>
                                    <span className="font-medium text-foreground">{item.placa.replace(/-/g, '')}</span>
                                  </>
                                )}
                              </>
                            ) : item.placa && (
                              <>
                                <span className="text-muted-foreground">Placa</span>
                                <span className="font-medium text-foreground">{item.placa.replace(/-/g, '')}</span>
                              </>
                            )}
                            {item.cor && (
                              <>
                                <span className="text-muted-foreground">Cor</span>
                                <span className="text-foreground">{item.cor}</span>
                              </>
                            )}
                            {item.categoria && (
                              <>
                                <span className="text-muted-foreground">Categoria</span>
                                <span className="text-foreground">{item.categoria}</span>
                              </>
                            )}
                            {item.classificacao && (
                              <>
                                <span className="text-muted-foreground">Classificação</span>
                                <span className="text-foreground">{item.classificacao}</span>
                              </>
                            )}
                            {item.tipo !== '0km' && item.km && (
                              <>
                                <span className="text-muted-foreground">Km</span>
                                <span className="text-foreground">{(parseInt(String(item.km).replace(/\D/g, ''), 10) || 0).toLocaleString('pt-BR')}</span>
                              </>
                            )}
                            <span className="text-muted-foreground">Tipo</span>
                            <span className="text-foreground capitalize">
                              {(() => {
                                const tipoExibido = tipoExibicaoEstoque(item) || item.tipo;
                                return (
                                  <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${getTipoAquisicaoBadgeClass(tipoExibido)}`}>
                                    {getTipoAquisicaoLabel(tipoExibido) || tipoExibido}
                                  </Badge>
                                );
                              })()}
                            </span>
                            {item.empresa && (
                              <>
                                <span className="text-muted-foreground">Empresa</span>
                                <span className="text-foreground">{item.empresa}</span>
                              </>
                            )}
                            {/* Loja onde a moto está (pedido do usuário, 2026-12-09). Em demonstração é a de
                                destino, e a Empresa acima continua sendo a que enviou. */}
                            {item.loja && (
                              <>
                                <span className="text-muted-foreground">Loja</span>
                                <span className={item.demonstracao_empresa_id ? 'text-purple-700 font-medium' : 'text-foreground'}>{item.loja}</span>
                              </>
                            )}
                            {/* Quitação = pagamento da COMPRA da moto (compromisso de despesa no financeiro),
                                só para 0km e test-ride (pedido do usuário, 2026-11-30). Nunca mostra valor:
                                "Em aberto" ou a data do pagamento em verde. Sem compromisso lançado, não aparece. */}
                            {quitacaoCompra && quitacaoCompra.has(item.id) && (item.tipo === '0km' || tipoExibicaoEstoque(item) === 'test_ride') && (
                              <>
                                <span className="text-muted-foreground">Quitação</span>
                                {quitacaoCompra.get(item.id)!.status === 'quitado'
                                  ? <span className="text-emerald-600 font-medium">{formatarQuitacao(quitacaoCompra.get(item.id))}</span>
                                  : <span className="text-destructive font-medium">Em aberto</span>}
                              </>
                            )}
                            {/* BIN (liberação da montadora) — só 0km */}
                            {item.tipo === '0km' && (
                              <>
                                <span className="text-muted-foreground">BIN</span>
                                <span className={item.bin_liberada ? 'text-emerald-600 font-medium' : 'text-orange-600 font-medium'}>
                                  {item.bin_liberada
                                    ? (item.bin_liberada_em ? format(new Date(item.bin_liberada_em), 'dd/MM/yyyy') : 'Liberada')
                                    : 'Pendente'}
                                </span>
                              </>
                            )}
                          </div>

                          <MaintenanceBadges
                            temManual={item.tem_manual}
                            temChaveReserva={item.tem_chave_reserva}
                            manutencaoVencida={item.manutencao_vencida}
                            temAcessorios={item.tem_acessorios}
                            acessoriosDescricao={item.acessorios_descricao}
                          />

                          {item.tipo === 'propria' && item.avaliacao_id && item.pos_compra_status !== 'concluido' && !item.data_venda && (
                            <div className="flex items-start gap-1.5 text-xs text-amber-700 font-medium bg-amber-500/10 border border-amber-500/30 rounded p-2">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                              <span>Transferência para loja pendente</span>
                            </div>
                          )}

                          <AlertaDemonstracao empresa={item.demonstracao_empresa} />

                          {/* Enquanto a busca não volta (null), não mostra — evita piscar o alerta em moto já paga. */}
                          {item.tipo !== '0km' && item.avaliacao_id && Number(item.valor_quitacao || 0) > 0 && quitacaoPaga && !quitacaoPaga.has(item.avaliacao_id) && (
                            <div className="flex items-start gap-1.5 text-xs text-destructive font-medium bg-destructive/10 border border-destructive/30 rounded p-2">
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                              <span>Moto possui quitação em aberto ({formatCurrency(item.valor_quitacao)})</span>
                            </div>
                          )}

                          <div className="flex items-center justify-between pt-2 border-t border-border">
                            <div>
                              <p className="text-xs text-muted-foreground">Preço</p>
                              <p className="font-semibold text-foreground">{formatCurrency(item.preco)}</p>
                            </div>
                            {item.preco_acao != null && (
                              <div className="text-right">
                                <p className="text-xs text-muted-foreground">Preço Ação</p>
                                <p className="font-semibold text-success">{formatCurrency(item.preco_acao)}</p>
                              </div>
                            )}
                          </div>

                          {/* Datas e Vendedor */}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground pt-1">
                            <span className="flex items-center gap-1">
                              <Calendar className="h-3 w-3" />
                              Entrada: {format(new Date(item.data_entrada), 'dd/MM/yyyy', { locale: ptBR })}
                            </span>
                            {item.data_venda && (
                              <span className="flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                {item.status === 'sinal' ? 'Sinal' : 'Venda'}: {format(new Date(item.data_venda), 'dd/MM/yyyy', { locale: ptBR })}
                              </span>
                            )}
                            {item.status === 'retirada' && retiradaDates[item.id] && (
                              <span className="flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                Retirada: {format(new Date(retiradaDates[item.id]), 'dd/MM/yyyy', { locale: ptBR })}
                              </span>
                            )}
                            {item.vendedor_nome && (
                              <span className="flex items-center gap-1">
                                <User className="h-3 w-3" />
                                {item.vendedor_nome}
                              </span>
                            )}
                          </div>

                          {item.observacao_moto && (
                            <div className="text-xs text-muted-foreground whitespace-pre-wrap break-words">
                              <span className="font-medium">Observação da moto:</span> {item.observacao_moto}
                            </div>
                          )}

                          {/* Linhas antigas guardavam a observação da moto também aqui — não repete. */}
                          {item.observacoes && item.observacoes.trim() !== (item.observacao_moto ?? '').trim() && (
                            <div className={`text-xs italic whitespace-pre-wrap break-words ${
                              item.status === 'servico' ? 'flex items-start gap-1.5 text-orange-600 font-medium bg-orange-500/10 rounded p-2' :
                              item.status === 'indisponivel_manual' ? 'flex items-start gap-1.5 text-destructive font-medium bg-destructive/10 rounded p-2' :
                              item.status === 'bloqueio_juridico' ? 'flex items-start gap-1.5 text-muted-foreground font-medium bg-muted rounded p-2' :
                              'text-muted-foreground'
                            }`}>
                              {item.status === 'servico' && <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />}
                              {item.status === 'indisponivel_manual' && <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />}
                              {item.status === 'bloqueio_juridico' && <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />}
                              {item.observacoes}
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );

                    if (!hasOptions) return <div key={item.id}>{cardEl}</div>;

                    return (
                      <Popover key={item.id}>
                        <PopoverTrigger
                          asChild
                          onPointerDown={(e) => {
                            const x = e.clientX;
                            const y = e.clientY;
                            menuAnchorRef.current = { getBoundingClientRect: () => DOMRect.fromRect({ x, y, width: 0, height: 0 }) };
                          }}
                        >
                          {cardEl}
                        </PopoverTrigger>
                        {/* O menu se prende ao ponto do clique (não ao card inteiro): com card alto,
                            preso ao card ele não cabia acima nem abaixo e passava da tela. Assim abre
                            junto do dedo/cursor, vira pra cima se faltar espaço e fica na altura
                            natural, sem rolagem (pedido do usuário, 2026-10-21). */}
                        <PopoverAnchor virtualRef={menuAnchorRef as any} />
                        <PopoverContent
                          className="w-56 p-2"
                          side="bottom"
                          align="start"
                          collisionPadding={12}
                        >
                          <p className="text-xs font-medium text-muted-foreground px-2 py-1 mb-1">Acessar</p>
                          <div className="flex flex-col gap-0.5">
                            {navOptions.map((opt, i) => (
                              <Button
                                key={i}
                                variant="ghost"
                                size="sm"
                                className="justify-start gap-2 h-9 text-sm"
                                onClick={opt.action}
                              >
                                {opt.icon}
                                {opt.label}
                              </Button>
                            ))}
                          </div>
                        </PopoverContent>
                      </Popover>
                    );
                  })}
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>
            Anterior
          </Button>
          <span className="text-sm text-muted-foreground">{page} de {totalPages}</span>
          <Button variant="outline" size="sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}>
            Próxima
          </Button>
        </div>
      )}
    </div>

      {/* Dialog Reenviar para Preparação via PreparacaoProcessoDialog */}
      {reenviarItem?.avaliacao_id && (
        <PreparacaoProcessoDialog
          open={!!reenviarItem}
          onOpenChange={(open) => { if (!open) { setReenviarItem(null); setReenviarAvaliacaoData(null); } }}
          avaliacaoId={reenviarItem.avaliacao_id}
          currentStatus="estoque"
          avaliacaoData={reenviarAvaliacaoData}
          reenviarFromEstoque={{
            estoqueItemId: reenviarItem.id,
            modelo: reenviarItem.modelo,
            placa: reenviarItem.placa,
          }}
          onReenviarSuccess={() => {
            setReenviarItem(null);
            setReenviarAvaliacaoData(null);
            fetchEstoque();
          }}
        />
      )}

      <Dialog open={!!concluirDemoItem} onOpenChange={(open) => { if (!open && !concluindoDemo) setConcluirDemoItem(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Concluir transferência definitiva</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p>
              <span className="font-medium">{[concluirDemoItem?.marca, concluirDemoItem?.modelo].filter(Boolean).join(' ')}</span>
              {concluirDemoItem?.chassi ? ` · ${concluirDemoItem.chassi}` : concluirDemoItem?.placa ? ` · ${concluirDemoItem.placa}` : ''}
            </p>
            <p className="text-muted-foreground">
              A moto deixa de estar em demonstração: passa a ser da empresa da loja {concluirDemoItem?.loja || 'de destino'} e a
              NF-e de venda fica liberada. Confirme só depois que as notas da transferência definitiva (retorno da
              demonstração e venda entre as empresas) estiverem emitidas.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConcluirDemoItem(null)} disabled={concluindoDemo}>Cancelar</Button>
            <Button onClick={concluirDemonstracao} disabled={concluindoDemo}>
              {concluindoDemo ? 'Concluindo…' : 'Confirmar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <StatusChangeDialog
        open={!!statusChangeItem}
        onOpenChange={(open) => { if (!open) setStatusChangeItem(null); }}
        estoqueItem={statusChangeItem}
        onSuccess={() => {
          setStatusChangeItem(null);
          fetchEstoque();
        }}
      />

      <RetiradaDialog
        open={!!retiradaItem}
        onOpenChange={(open) => { if (!open) setRetiradaItem(null); }}
        estoqueItem={retiradaItem}
        onSuccess={() => {
          setRetiradaItem(null);
          fetchEstoque();
        }}
      />

      <TransferenciaEstoqueDialog
        open={!!transferenciaItem}
        onOpenChange={(open) => { if (!open) setTransferenciaItem(null); }}
        estoqueItem={transferenciaItem}
        onSuccess={() => {
          setTransferenciaItem(null);
          fetchEstoque();
        }}
      />

      <AlterarPrecoDialog
        open={!!precoItem}
        onOpenChange={(open) => { if (!open) setPrecoItem(null); }}
        estoqueItem={precoItem}
        onSuccess={() => {
          setPrecoItem(null);
          fetchEstoque();
        }}
      />


      <PlacaDialog
        open={!!placaItem}
        onOpenChange={(open) => { if (!open) setPlacaItem(null); }}
        estoqueItem={placaItem}
        onSuccess={() => {
          setPlacaItem(null);
          fetchEstoque();
        }}
      />

      <TestRideDialog
        open={!!testRideItem}
        onOpenChange={(open) => { if (!open) setTestRideItem(null); }}
        estoqueItem={testRideItem}
        onSuccess={() => {
          setTestRideItem(null);
          fetchEstoque();
        }}
      />

      <Dialog open={!!consultaItem} onOpenChange={(open) => { if (!open) setConsultaItem(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Search className="h-5 w-5" /> Resultado da Consulta - {consultaItem?.modelo}
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[400px] overflow-y-auto px-1">
            <p className="text-sm whitespace-pre-wrap">
              {consultaItem?.resultado_consulta || 'Nenhum resultado registrado.'}
            </p>
            {consultaItem?.resultado_consulta && <ConsultaAutoria avaliacaoId={consultaItem.avaliacao_id} className="mt-3" />}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default EstoqueTab;
