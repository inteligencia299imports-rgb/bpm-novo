import React, { useState, useEffect } from 'react';
import ConsultaAutoria from '@/components/consulta/ConsultaAutoria';
import { rotuloSexo } from '@/lib/sexo';
import { getTipoAquisicaoLabel, tipoExibicaoEstoque } from '@/lib/tipoAquisicao';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ArrowLeft, User, MapPin, Bike, DollarSign, Store, Tag, Eye, ClipboardList, Clock, AlertTriangle, ShieldAlert, FileText, Camera, Truck, CalendarIcon, CheckCircle2, Loader2, ThumbsUp, ThumbsDown, RotateCw, Search } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { podeAprovarVenda, vendaLiberada, vendaAprovada, vendaRecusada } from '@/lib/aprovacaoVenda';
import { exigeAprovacao } from '@/lib/aprovacao';
import MaintenanceBadges from '@/components/shared/MaintenanceBadges';
import type { MotoFoto } from '@/types/crm';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { supabase } from '@/lib/supabase';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { POS_VENDA_COLUMNS, INTERESSES } from '@/types/crm';
import DocumentUpload from '@/components/showroom/DocumentUpload';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { toast } from 'sonner';

import DetailSkeleton from '@/components/shared/DetailSkeleton';
import AtendimentoObservacoes from '@/components/showroom/AtendimentoObservacoes';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ProcessoDialog from './ProcessoDialog';
import AtpvDialog from './AtpvDialog';
import RenaveSaidaUsadoDialog from './RenaveSaidaUsadoDialog';
import ContratoDialog from '@/components/showroom/ContratoDialog';
import ContratoCompraDialog from '@/components/avaliacoes/ContratoCompraDialog';
import ContratoConsignanteDialog from '@/components/intermediacao/ContratoConsignanteDialog';
import StatusTimeline, { defaultFormatStatusLabel } from '@/components/shared/StatusTimeline';
import { formatPersonName, formatNomeCliente, firstLastName, cn, formatDataNascimento } from '@/lib/utils';
import { fetchEstoqueUnificado, type EstoqueFonte } from '@/lib/estoqueMoto';
import AlertaDemonstracao from '@/components/estoque/AlertaDemonstracao';
import { processarCnhAnexada, upsertCnhDoc, docIdentificacaoLabel, docIdentificacaoTipo, docIdentificacaoBucket, ehPessoaJuridica } from '@/lib/cnhAnexo';
import { useNfeEmitida } from '@/hooks/useNfeEmitida';
import { conferirDocVeiculo, removerDocDoStorage, substituirAtpv } from '@/lib/docVeiculoAnexo';
import { MARCA_MODELO_SELECT, flattenMarcaModelo, flattenMarcaModeloList } from '@/lib/marcaModelo';
import { BPM_PROJETO_ID } from '@/lib/projeto';
import { pendenciasVeicProd } from '@/lib/veicProd';
import { TelefoneWhatsApp } from "@/components/shared/TelefoneWhatsApp";

interface Props {
  item: any;
  onClose: () => void;
  statusColumns?: { value: string; label: string; hex: string }[];
  statusField?: string;
  processoProps?: {
    customEtapas?: string[];
    statusField?: string;
    statusRules?: {
      concluded?: string;
      special?: { etapa: string; status: string };
      default?: string;
    };
    showContratoConsignante?: boolean;
  };
  onStatusChanged?: (itemId: string, newStatus: string, field: string) => void;
  onNavigateToPosCompra?: (avaliacaoId: string) => void;
  /** Abre o checklist do Processo assim que a tela carrega (barra de etapas da venda). */
  abrirProcessoAoAbrir?: boolean;
  /**
   * Barra de etapas: abre direto a tela própria da etapa (em vez do pop-up do Processo).
   * renave = ATPV-e (0km) ou saída RENAVE (seminova); sem nenhum dos dois, abre o Processo.
   */
  telaInicial?: 'nfe_venda' | 'renave' | 'nfe_troca';
  /** Avaliação da troca para telaInicial = nfe_troca. */
  trocaNfCompraId?: string;
  /** Rola a página inteira em vez de só o conteúdo (cabeçalho não fica congelado). */
  rolagemNaPagina?: boolean;
  /** Barra de etapas: só os botões da etapa aberta. Sem a prop, todos. */
  botoesEtapa?: ('proposta' | 'entrega' | 'processo')[];
}

const formatPhone = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return value;
};
const formatCpfCnpj = (v: string) => { const d = v.replace(/\D/g, '').slice(0, 14); if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2'); return d.replace(/(\d{2})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1/$2').replace(/(\d{4})(\d{1,2})$/, '$1-$2'); };
const formatCep = (v: string) => { const d = v.replace(/\D/g, '').slice(0, 8); return d.length > 5 ? d.replace(/(\d{5})(\d)/, '$1-$2') : d; };

const formatKm = (km: string | null | undefined) => {
  if (!km) return null;
  const num = parseInt(km.replace(/\D/g, ''), 10);
  if (isNaN(num)) return km;
  return num.toLocaleString('pt-BR') + ' km';
};

const formatCurrency = (value: number | null | undefined) => {
  if (value == null) return '-';
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

const InfoItem = ({ label, value }: { label: string; value: React.ReactNode }) => (
  value ? (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">{label}</span>
      <span className="text-sm font-semibold">{value || '-'}</span>
    </div>
  ) : null
);

const PosVendaDetail: React.FC<Props> = ({ item, onClose, statusColumns, statusField = 'pos_venda_status', processoProps, onStatusChanged, onNavigateToPosCompra, abrirProcessoAoAbrir, rolagemNaPagina, botoesEtapa, telaInicial, trocaNfCompraId }) => {
  const mostraBotao = (b: 'proposta' | 'entrega' | 'processo') => !botoesEtapa || botoesEtapa.includes(b);
  const AreaRolagem = rolagemNaPagina ? 'div' : ScrollArea;
  const [motosInteresse, setMotosInteresse] = useState<any[]>([]);
  const [motosAvaliacao, setMotosAvaliacao] = useState<any[]>([]);
  const [avaliacoes, setAvaliacoes] = useState<Record<string, any>>({});
  const [estoqueData, setEstoqueData] = useState<Record<string, any>>({});
  // Pedido do usuário, 2026-09-29: botão "Atualizar" pra puxar dados fiscais
  // faltantes (nº motor, código de cor, etc.) do XML da NF-e de entrada —
  // só aparece se a moto 0km tiver essa NF vinculada.
  const [temNfCompra0km, setTemNfCompra0km] = useState<Record<string, boolean>>({});
  const [atualizandoVeicProd, setAtualizandoVeicProd] = useState<string | null>(null);
  const [proprietario, setProprietario] = useState<any>(null);
  const [motoConsignada, setMotoConsignada] = useState<any>(null);
  const [avaliacaoConsignada, setAvaliacaoConsignada] = useState<any>(null);
  const [fotosConsignada, setFotosConsignada] = useState<MotoFoto[]>([]);
  const [showPhotosDialogConsignada, setShowPhotosDialogConsignada] = useState(false);
  const [loading, setLoading] = useState(true);
  const [viewAvaliacaoData, setViewAvaliacaoData] = useState<any>(null);
  const [processoOpen, setProcessoOpen] = useState(!!abrirProcessoAoAbrir);
  const [contratoOpen, setContratoOpen] = useState(false);
  const [entregaOpen, setEntregaOpen] = useState(false);
  const [entregaDate, setEntregaDate] = useState('');
  const [savingEntrega, setSavingEntrega] = useState(false);
  const [entregaDataConclusao, setEntregaDataConclusao] = useState<string | null>(null);
  const [nfeVendaOpen, setNfeVendaOpen] = useState(false);
  const [atpvOpen, setAtpvOpen] = useState(false);
  const [saidaRenaveOpen, setSaidaRenaveOpen] = useState(false);
  const [trocaNfeAval, setTrocaNfeAval] = useState<any | null>(null);
  const [contratoConsignanteOpen, setContratoConsignanteOpen] = useState(false);
  const [history, setHistory] = useState<any[]>([]);
  const [vendedorNome, setVendedorNome] = useState<string | null>(null);
  const [avaliadorNome, setAvaliadorNome] = useState<string | null>(null);
  // Aprovação da venda (master)
  const { user, userName, role } = useAuth();
  const [vendaAprovStatus, setVendaAprovStatus] = useState<string | null>((item as any).venda_aprovacao_status ?? null);
  const [aprovacaoPopup, setAprovacaoPopup] = useState<{ modo: 'aprovar' | 'recusar' | 'desaprovar'; motivo: string } | null>(null);
  const [savingAprovacao, setSavingAprovacao] = useState(false);
  const atAprov = { situacao: item.situacao, venda_aprovacao_status: vendaAprovStatus };
  // Parte 2 da intermediação (relação com o consignante) não passa pela aprovação
  // de venda do master — sem selo, sem bloqueio, sem botões Aprovar/Recusar.
  const isIntermParte2 = !!processoProps?.showContratoConsignante;
  const souMaster = podeAprovarVenda(role) && !isIntermParte2;
  const bloqueadoAprovacao = !isIntermParte2 && !vendaLiberada(atAprov);
  // PJ -> documento de identificação é o Cartão CNPJ (não a CNH). O documento
  // da Parte 2 é do proprietário/consignante; nas demais telas, do comprador.
  const compradorPj = ehPessoaJuridica((item as any)?.cliente);
  const docCompradorLabel = docIdentificacaoLabel(compradorPj);
  // NF-e em produção → só bloqueia REMOÇÃO de documento (anexar ausente continua ok).
  const { emitidaProducao: nfeVendaProducao } = useNfeEmitida(item.id, 'atendimento');
  const { emitidaProducao: nfeMotoConsignadaProducao } = useNfeEmitida(motoConsignada?.id, 'avaliacao');
  // Remoção de documento travada: venda/aquisição aprovada OU NF-e em produção.
  // Anexar documento ausente segue liberado.
  const docRemocaoTravadaVenda = vendaAprovStatus === 'aprovada' || nfeVendaProducao;
  const docRemocaoTravadaConsignada = (motoConsignada as any)?.aprovacao_status === 'aprovada' || nfeMotoConsignadaProducao;

  const refreshConsignada = async () => {
    const consignadaEstoque = Object.values(estoqueData).find((e: any) => e.tipo === 'consignada');
    if (consignadaEstoque?.avaliacao_id) {
      const { data: avalRaw } = await supabase
        .from('avaliacoes')
        .select(`*, ${MARCA_MODELO_SELECT}, atendimentos_motos!avaliacoes_atendimento_id_fkey!inner(id, loja_id, loja_empresas:loja_id(loja), tipo_atendimento, interesse, origem, temperatura, cliente_id, cliente:clientes_fornecedores(nome_razao_social, telefone, sexo, tipo_pessoa, data_nascimento, cpf_cnpj, email, clientes_fornecedores_enderecos(cep, logradouro, uf)))`)
        .eq('id', consignadaEstoque.avaliacao_id)
        .single();
      const avalData = avalRaw ? flattenMarcaModelo(avalRaw as any) : avalRaw;
      if (avalData) {
        setAvaliacaoConsignada(avalData);
        setMotoConsignada(avalData);
        const { data: fotosData } = await supabase.from('moto_fotos').select('*').eq('avaliacao_id', avalData.id);
        if (fotosData) setFotosConsignada(fotosData);
      }
    }
  };

  // Troca: emite a NF-e de entrada da moto do cliente pela mesma tela do Pós-Compra.
  const abrirNfeTroca = async (avaliacaoId: string) => {
    const { data: raw } = await supabase
      .from('avaliacoes')
      .select(`*, ${MARCA_MODELO_SELECT}, atendimentos_motos!avaliacoes_atendimento_id_fkey!inner(id, loja_id, empresa_id, loja_empresas:loja_id(loja), vendedor_id, cliente_id, cliente:clientes_fornecedores(*, clientes_fornecedores_enderecos(*)))`)
      .eq('id', avaliacaoId)
      .maybeSingle();
    if (!raw) return;
    const data = flattenMarcaModelo(raw as any);
    const am = (data as any).atendimentos_motos;
    setProcessoOpen(false);
    setTrocaNfeAval({ ...data, atendimento: { ...am, loja: am?.loja_empresas?.loja } });
  };

  const moto = item.avaliacoes?.[0];
  const [cnhUrl, setCnhUrl] = useState<string | null>(null);
  const [cnhDocId, setCnhDocId] = useState<string | null>(null);
  const [crlvUrl, setCrlvUrl] = useState<string | null>(moto?.crlv_url || null);
  const [estoqueCrlvUrls, setEstoqueCrlvUrls] = useState<Record<string, string | null>>({});
  const cols = statusColumns || POS_VENDA_COLUMNS;
  const normalStatus = (item as any)[statusField] || 'em_aberto';
  const colValue = isIntermParte2
    ? normalStatus
    : vendaAprovStatus === 'recusada'
      ? normalStatus
      : vendaAprovStatus === 'aguardando'
        ? 'aguardando_aprovacao'
        : (vendaAprovStatus === 'aprovada' && normalStatus === 'em_aberto')
          ? 'aprovada'
          : normalStatus;
  const statusCol = cols.find(c => c.value === colValue);
  const int = INTERESSES.find(i => i.value === item.interesse);
  const displayClient = isIntermParte2 && proprietario ? proprietario : item;
  const displayName = formatNomeCliente(displayClient.cliente?.nome_razao_social, displayClient.cliente?.tipo_pessoa, displayClient.cliente?.cpf_cnpj);
  const displayPhone = displayClient.cliente?.telefone || '';
  const whatsappUrl = displayPhone ? `https://wa.me/55${displayPhone.replace(/\D/g, '')}` : '';

  // Moto 0km da venda (para o ATPV-e / RENAVE na última etapa do pós-venda).
  const moto0km = Object.values(estoqueData).find((e: any) => e?.fonte === '0km') as any | undefined;
  // Seminova da venda (para a SAÍDA RENAVE) — o estoque RENAVE vive na avaliação dela.
  const motoSeminova = Object.values(estoqueData).find((e: any) => e?.fonte === 'seminova') as any | undefined;
  const avaliacaoSaidaRenaveId: string | undefined = motoSeminova?.avaliacao_id || motoSeminova?.avaliacao?.id;

  // Tela própria da etapa (barra de etapas): abre uma vez, depois de carregar o estoque da venda.
  const telaInicialFeita = React.useRef(false);
  useEffect(() => {
    if (!telaInicial || loading || telaInicialFeita.current) return;
    telaInicialFeita.current = true;
    if (telaInicial === 'nfe_venda') setNfeVendaOpen(true);
    else if (telaInicial === 'nfe_troca') { if (trocaNfCompraId) abrirNfeTroca(trocaNfCompraId); else setProcessoOpen(true); }
    else if (moto0km) setAtpvOpen(true);
    else if (avaliacaoSaidaRenaveId) setSaidaRenaveOpen(true);
    else setProcessoOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [telaInicial, loading]);

  const confirmarAprovacaoVenda = async () => {
    if (!aprovacaoPopup) return;
    const modo = aprovacaoPopup.modo;
    const motivo = aprovacaoPopup.motivo.trim().toUpperCase();
    if ((modo === 'recusar' || modo === 'desaprovar') && !motivo) { toast.error(`Informe o motivo da ${modo === 'recusar' ? 'recusa' : 'desaprovação'}`); return; }
    // Aprovar, recusar e desaprovar: masters e gerentes (gerente aprova desde 2026-11-23).
    if (modo === 'desaprovar' ? (role !== 'master' && role !== 'gerente') : !podeAprovarVenda(role)) {
      toast.error(modo === 'desaprovar' ? 'Apenas masters e gerentes podem desaprovar' : 'Apenas masters e gerentes podem aprovar/recusar');
      return;
    }
    // Desaprovar só trava na NF-e de PRODUÇÃO (homologação pode ser desfeita).
    if (modo === 'desaprovar' && nfeVendaProducao) { toast.error('Não é possível desaprovar depois da NF-e emitida em produção.'); return; }
    setSavingAprovacao(true);
    const novoStatus = modo === 'aprovar' ? 'aprovada' : modo === 'desaprovar' ? 'aguardando' : 'recusada';
    const { error } = await supabase.from('atendimentos_motos').update({
      venda_aprovacao_status: novoStatus,
      venda_aprovacao_observacao: motivo || null,
      venda_aprovado_por: user?.id ?? null,
      venda_aprovado_em: new Date().toISOString(),
    } as any).eq('id', item.id);
    if (error) {
      setSavingAprovacao(false);
      toast.error('Erro ao registrar a decisão');
      return;
    }
    await supabase.from('status_history').insert({
      entity_type: 'pos_venda',
      entity_id: item.id,
      status: modo === 'aprovar' ? 'venda_aprovada' : modo === 'desaprovar' ? 'venda_desaprovada' : 'venda_recusada',
      changed_by: user?.id,
      changed_by_name: userName || user?.email || null,
      observacoes: motivo || null,
    } as any);

    // Troca: aprovar a venda também aprova automaticamente a aquisição da moto
    // do cliente (pós-compra) que ainda estiver pendente.
    if (modo === 'aprovar' && item.interesse === 'trocar') {
      const pendentes = motosAvaliacao.filter(
        (av) => exigeAprovacao(av) && av.aprovacao_status !== 'aprovada' && av.aprovacao_status !== 'recusada',
      );
      if (pendentes.length > 0) {
        const nowIso = new Date().toISOString();
        const obsAuto = 'Aprovada automaticamente com a aprovação da venda';
        await Promise.all(pendentes.map(async (av) => {
          await supabase.from('avaliacoes').update({
            aprovacao_status: 'aprovada',
            aprovacao_observacao: motivo || obsAuto,
            aprovado_por: user?.id ?? null,
            aprovado_em: nowIso,
            pos_compra_status: 'aprovada',
          } as any).eq('id', av.id);
          await supabase.from('status_history').insert({
            entity_type: 'pos_compra',
            entity_id: av.id,
            status: 'aprovada',
            changed_by: user?.id,
            changed_by_name: userName || user?.email || null,
            observacoes: obsAuto,
          } as any);
        }));
        const ids = new Set(pendentes.map((av) => av.id));
        setMotosAvaliacao((prev) => prev.map((av) => ids.has(av.id)
          ? { ...av, aprovacao_status: 'aprovada', pos_compra_status: 'aprovada' } : av));
        setAvaliacoes((prev) => {
          const next = { ...prev };
          for (const id of ids) if (next[id]) next[id] = { ...next[id], aprovacao_status: 'aprovada', pos_compra_status: 'aprovada' };
          return next;
        });
      }
    }

    setVendaAprovStatus(novoStatus);
    setAprovacaoPopup(null);
    setSavingAprovacao(false);
    toast.success(modo === 'aprovar' ? 'Venda aprovada' : modo === 'desaprovar' ? 'Aprovação desfeita — voltou para aguardando aprovação' : 'Venda recusada');
    onStatusChanged?.(item.id, novoStatus, 'venda_aprovacao_status');
  };

  const handleCnhUploaded = async (url: string) => {
    const clienteId = (item as any).cliente_id;
    if (!clienteId) return;
    const prevUrl = cnhUrl;
    const docId = await upsertCnhDoc(clienteId, url, docIdentificacaoTipo(compradorPj));
    setCnhDocId(docId);
    setCnhUrl(url);

    await processarCnhAnexada({
      clienteId,
      url,
      bucketPath: `docs/${clienteId}/${docIdentificacaoBucket(compradorPj)}`,
      ehPessoaJuridica: compradorPj,
      rollback: async () => {
        if (docId && !prevUrl) {
          await supabase.from('clientes_fornecedores_documentos').delete().eq('id', docId);
          setCnhDocId(null);
        } else if (docId && prevUrl) {
          await supabase.from('clientes_fornecedores_documentos').update({ arquivo_url: prevUrl }).eq('id', docId);
        }
        setCnhUrl(prevUrl);
      },
    });
  };

  const handleCnhRemoved = async () => {
    if (cnhDocId) {
      await supabase.from('clientes_fornecedores_documentos').delete().eq('id', cnhDocId);
      setCnhDocId(null);
    }
    setCnhUrl(null);
  };

  const openEntrega = async () => {
    const { data: row } = await supabase
      .from('pos_venda_processos')
      .select('data_conclusao')
      .eq('atendimento_id', item.id)
      .eq('etapa', 'ENTREGA DA MOTO')
      .maybeSingle();
    if (row?.data_conclusao) {
      setEntregaDate(new Date(row.data_conclusao).toISOString().slice(0, 10));
    } else {
      setEntregaDate('');
    }
    setEntregaOpen(true);
  };

  const handleSaveEntrega = async () => {
    if (!entregaDate) {
      toast.error('Informe a data de entrega');
      return;
    }
    setSavingEntrega(true);
    const dataConclusao = `${entregaDate}T12:00:00`;

    const { data: existing } = await supabase
      .from('pos_venda_processos')
      .select('id')
      .eq('atendimento_id', item.id)
      .eq('etapa', 'ENTREGA DA MOTO')
      .maybeSingle();

    if (existing) {
      await supabase.from('pos_venda_processos').update({
        concluida: true,
        data_conclusao: dataConclusao,
      }).eq('id', existing.id);
    } else {
      await supabase.from('pos_venda_processos').insert({
        atendimento_id: item.id,
        etapa: 'ENTREGA DA MOTO',
        concluida: true,
        data_conclusao: dataConclusao,
      });
    }

    setSavingEntrega(false);
    setEntregaDataConclusao(dataConclusao);
    toast.success('Data de entrega salva!');
    setEntregaOpen(false);
  };

  useEffect(() => {
    const fetchRelated = async () => {
      setLoading(true);

      if (!processoProps?.showContratoConsignante && (item as any).cliente_id) {
        supabase.from('clientes_fornecedores_documentos').select('id, arquivo_url').eq('cliente_fornecedor_id', (item as any).cliente_id).eq('tipo_documento', docIdentificacaoTipo(compradorPj)).maybeSingle()
          .then(({ data }) => { setCnhUrl(data?.arquivo_url || null); setCnhDocId(data?.id || null); });
      }

      // Step 1: All initial queries in parallel
      const [resInt, resAval] = await Promise.all([
        supabase.from('motos_interesse').select(`*, ${MARCA_MODELO_SELECT}`).eq('atendimento_id', item.id),
        supabase.from('avaliacoes').select(`*, ${MARCA_MODELO_SELECT}`).eq('atendimento_id', item.id),
      ]);

      const motosInt = flattenMarcaModeloList(resInt.data);
      setMotosInteresse(motosInt);
      const motosAv = flattenMarcaModeloList(resAval.data);
      setMotosAvaliacao(motosAv);

      // Prepare IDs for parallel step 2
      const estoqueRefs = motosInt
        .filter((m: any) => m.origem === 'estoque' && m.estoque_moto_id)
        .map((m: any) => ({ id: m.estoque_moto_id as string, tipo: (m.estoque_tipo === '0km' ? '0km' : 'seminova') as EstoqueFonte }));
      const avaliadorIds = [...new Set((resAval.data || []).map((av: any) => av.avaliador_id).filter(Boolean))];

      // Step 2: Estoque + Avaliador names in parallel
      const vendedorPromise = item.vendedor_id
        ? (supabase as any).from('user_roles').select('nome').eq('user_id', item.vendedor_id).eq('projeto_id', BPM_PROJETO_ID).maybeSingle()
        : Promise.resolve({ data: null as any });
      const [estoqueList, rolesResult, vendedorResult] = await Promise.all([
        estoqueRefs.length > 0 ? fetchEstoqueUnificado({ ids: estoqueRefs }) : Promise.resolve([] as any[]),
        avaliadorIds.length > 0 ? (supabase as any).from('user_roles').select('user_id, nome').in('user_id', avaliadorIds).eq('projeto_id', BPM_PROJETO_ID) : Promise.resolve({ data: [] as any[] }),
        vendedorPromise,
      ]);

      if (vendedorResult.data?.nome) setVendedorNome(firstLastName(vendedorResult.data.nome));

      // Process estoque
      const estoqueMap: Record<string, any> = {};
      const crlvMap: Record<string, string | null> = {};
      (estoqueList || []).forEach((est: any) => {
        estoqueMap[est.id] = est;
        if (est.avaliacao?.id) crlvMap[est.avaliacao.id] = est.avaliacao.crlv_url || null;
      });
      setEstoqueData(estoqueMap);
      setEstoqueCrlvUrls(crlvMap);

      // Process avaliacoes with avaliador names
      const avaliadorNames: Record<string, string> = {};
      (rolesResult.data || []).forEach((r: any) => { avaliadorNames[r.user_id] = firstLastName(r.nome); });
      const avalMap: Record<string, any> = {};
      (resAval.data || []).forEach((av: any) => {
        avalMap[av.id] = { ...av, avaliador_nome: avaliadorNames[av.avaliador_id] || null };
      });
      setAvaliacoes(avalMap);

      // Set avaliador name from first avaliação (for non-parte2 intermediação)
      if (!processoProps?.showContratoConsignante) {
        const firstAval = Object.values(avalMap)[0] as any;
        if (firstAval?.avaliador_nome) setAvaliadorNome(firstAval.avaliador_nome);
      }

      // Step 3: Consignada owner (Intermediação Parte 2) - single query with joins
      if (processoProps?.showContratoConsignante) {
        const consignadaEstoque = Object.values(estoqueMap).find((e: any) => e.tipo === 'consignada');
        if (consignadaEstoque?.avaliacao_id) {
          const { data: avalData } = await supabase
            .from('avaliacoes')
            .select('*, atendimentos_motos!avaliacoes_atendimento_id_fkey!inner(id, loja_id, loja_empresas:loja_id(loja), tipo_atendimento, interesse, origem, temperatura, cliente_id, cliente:clientes_fornecedores(nome_razao_social, telefone, sexo, tipo_pessoa, data_nascimento, cpf_cnpj, email, clientes_fornecedores_enderecos(cep, logradouro, uf)))')
            .eq('id', consignadaEstoque.avaliacao_id)
            .single();
          if (avalData) {
            setAvaliacaoConsignada(avalData);
            setMotoConsignada(avalData);
            const { data: fotosData } = await supabase.from('moto_fotos').select('*').eq('avaliacao_id', avalData.id);
            if (fotosData) setFotosConsignada(fotosData);
            const owner = (avalData as any).atendimentos_motos;
            if (owner) {
              setProprietario({ ...owner, loja: owner.loja_empresas?.loja, id: owner.id || avalData.atendimento_id });
              if (owner.cliente_id) {
                const { data: cnhDoc } = await supabase.from('clientes_fornecedores_documentos').select('arquivo_url').eq('cliente_fornecedor_id', owner.cliente_id).eq('tipo_documento', docIdentificacaoTipo(ehPessoaJuridica(owner.cliente))).maybeSingle();
                setCnhUrl(cnhDoc?.arquivo_url || null);
              }
            }
            // Fetch avaliador name
            if (avalData.avaliador_id) {
              const { data: avaliadorRole } = await (supabase as any).from('user_roles').select('nome').eq('user_id', avalData.avaliador_id).eq('projeto_id', BPM_PROJETO_ID).maybeSingle();
              if (avaliadorRole?.nome) setAvaliadorNome(firstLastName(avaliadorRole.nome));
            }
          }
        }
      }

      // Fetch entrega data
      if (!processoProps?.showContratoConsignante) {
        const { data: entregaRow } = await supabase
          .from('pos_venda_processos')
          .select('data_conclusao')
          .eq('atendimento_id', item.id)
          .eq('etapa', 'ENTREGA DA MOTO')
          .eq('concluida', true)
          .maybeSingle();
        setEntregaDataConclusao(entregaRow?.data_conclusao || null);
      }

      // Histórico de movimentações do atendimento (timeline completa: showroom +
      // pós-venda + contrato consignante, e avaliação/consulta/pós-compra/consignação
      // das motos do cliente). Moto consignada sendo vendida (Intermediação): a
      // avaliação dela pertence ao atendimento do CONSIGNANTE, não ao desta venda
      // — motosAv (eq. atendimento_id = item.id) não pega; soma via estoqueMap.
      const consignadaAvaliacaoId = Object.values(estoqueMap).find((e: any) => e.tipo === 'consignada')?.avaliacao_id;
      const avIds = [...new Set([
        ...(motosAv || []).map((m: any) => m.id).filter(Boolean),
        ...(consignadaAvaliacaoId ? [consignadaAvaliacaoId] : []),
      ])];
      const [{ data: histAt }, { data: histAv }] = await Promise.all([
        supabase.from('status_history').select('*')
          .eq('entity_id', item.id)
          .in('entity_type', ['showroom', 'pos_venda', 'contrato_consignante', 'contrato']),
        avIds.length > 0
          ? supabase.from('status_history').select('*')
              .in('entity_id', avIds)
              .in('entity_type', ['avaliacao', 'consulta', 'pos_compra', 'consignacao'])
          : Promise.resolve({ data: [] as any[] }),
      ]);
      // StatusTimeline ordena e remove linhas espelhadas (mesmo status em dois entity_types).
      setHistory([...(histAt || []), ...(histAv || [])]);

      setLoading(false);
    };
    fetchRelated();
  }, [item.id]);

  // Pra cada moto 0km com pendência de dados fiscais (veicProd), checa se já
  // tem NF-e de entrada (compra) vinculada — só aí o botão "Atualizar" aparece.
  useEffect(() => {
    const pendentes = Object.values(estoqueData).filter(
      (e: any) => e?.fonte === '0km' && pendenciasVeicProd(e).length > 0 && !(e.id in temNfCompra0km),
    ) as any[];
    if (pendentes.length === 0) return;
    let cancel = false;
    Promise.all(pendentes.map((e) =>
      supabase.from('nfe_entradas' as any).select('id').eq('estoque_moto_nova_id', e.id).eq('operacao', 'compra')
        .not('xml_raw', 'is', null).limit(1).maybeSingle().then(({ data }) => [e.id, !!data] as const),
    )).then((pairs) => {
      if (cancel) return;
      setTemNfCompra0km((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estoqueData]);

  const atualizarVeicProd = async (estoqueMotoNovaId: string) => {
    setAtualizandoVeicProd(estoqueMotoNovaId);
    try {
      const { data, error } = await supabase.functions.invoke('extrair-dados-veicprod', {
        body: { estoque_moto_nova_id: estoqueMotoNovaId },
      });
      if (error || data?.error) {
        toast.error(data?.error || error?.message || 'Falha ao atualizar dados fiscais');
        return;
      }
      if (!data.atualizado) {
        toast.message(data.motivo || 'Nada encontrado no XML para atualizar.');
        return;
      }
      setEstoqueData((prev) => ({
        ...prev,
        [estoqueMotoNovaId]: { ...prev[estoqueMotoNovaId], ...data.campos },
      }));
      toast.success('Dados fiscais atualizados a partir da NF-e de entrada.');
    } catch (e: any) {
      toast.error(e?.message || 'Falha ao atualizar dados fiscais');
    } finally {
      setAtualizandoVeicProd(null);
    }
  };

  if (loading) {
    return <DetailSkeleton onClose={onClose} />;
  }

  // Contratos abrem como página (não como pop-up).
  if (!isIntermParte2 && contratoOpen) {
    return (
      <ContratoDialog
        open
        onOpenChange={setContratoOpen}
        atendimento={item}
        motosInteresse={motosInteresse}
        motosAvaliacao={motosAvaliacao}
        estoqueData={estoqueData}
        avaliacoes={avaliacoes}
      />
    );
  }
  if (!isIntermParte2 && nfeVendaOpen) {
    return (
      <ContratoDialog
        open
        onOpenChange={setNfeVendaOpen}
        modo="nfe"
        atendimento={item}
        motosInteresse={motosInteresse}
        motosAvaliacao={motosAvaliacao}
        estoqueData={estoqueData}
        avaliacoes={avaliacoes}
      />
    );
  }
  if (!isIntermParte2 && atpvOpen) {
    return (
      <AtpvDialog
        open
        onOpenChange={setAtpvOpen}
        atendimento={item}
        estoqueMoto={moto0km}
        // Desde 2026-11-11 o ATPV-e não encerra mais o pós-venda da 0km (a última
        // etapa é EMPLACAMENTO/TRANSFERÊNCIA): volta para o checklist.
        onDone={() => { setAtpvOpen(false); setProcessoOpen(true); }}
      />
    );
  }
  if (!isIntermParte2 && saidaRenaveOpen && avaliacaoSaidaRenaveId) {
    return (
      <RenaveSaidaUsadoDialog
        open
        onOpenChange={setSaidaRenaveOpen}
        atendimento={item}
        avaliacaoId={avaliacaoSaidaRenaveId}
      />
    );
  }
  if (!isIntermParte2 && trocaNfeAval) {
    return (
      <ContratoCompraDialog
        open
        onOpenChange={(o) => { if (!o) setTrocaNfeAval(null); }}
        avaliacao={trocaNfeAval}
        modo="nfe"
      />
    );
  }
  if (isIntermParte2 && contratoConsignanteOpen) {
    return (
      <ContratoConsignanteDialog
        open
        onOpenChange={setContratoConsignanteOpen}
        atendimentoId={item.id}
        onSaved={refreshConsignada}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" className="shrink-0" onClick={onClose}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg sm:text-xl font-bold truncate">{displayName}</h1>
              {statusCol && <Badge className="text-[10px] shrink-0" style={{ backgroundColor: `${statusCol.hex}20`, color: statusCol.hex }}>{statusCol.label}</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              {format(new Date(Object.values(estoqueData).find((e: any) => e.data_venda)?.data_venda || item.updated_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            {souMaster && !vendaAprovada(atAprov) && (
              <>
                <Button size="sm" onClick={() => setAprovacaoPopup({ modo: 'aprovar', motivo: '' })} className="gap-1.5 bg-green-600 hover:bg-green-700 text-white">
                  <ThumbsUp className="h-4 w-4" /> Aprovar
                </Button>
                {!vendaRecusada(atAprov) && (
                  <Button size="sm" variant="outline" onClick={() => setAprovacaoPopup({ modo: 'recusar', motivo: '' })} className="gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive">
                    <ThumbsDown className="h-4 w-4" /> Recusar
                  </Button>
                )}
              </>
            )}
            {/* Desaprovar: só depois de já aprovada, e só até a NF-e sair em produção. */}
            {(role === 'master' || role === 'gerente') && !isIntermParte2 && vendaAprovada(atAprov) && !nfeVendaProducao && (
              <Button size="sm" variant="outline" onClick={() => setAprovacaoPopup({ modo: 'desaprovar', motivo: '' })} className="gap-1.5 border-amber-500 text-amber-600 hover:bg-amber-500/10 hover:text-amber-600">
                <RotateCw className="h-4 w-4" /> Desaprovar
              </Button>
            )}
            {!bloqueadoAprovacao && isIntermParte2 && (
              <Button size="sm" variant="outline" onClick={() => setContratoConsignanteOpen(true)} className="gap-1.5 border-primary/30 text-primary hover:bg-primary/10">
                <DollarSign className="h-4 w-4" /> Pagamento
              </Button>
            )}
            {!isIntermParte2 && mostraBotao('proposta') && (
              <Button size="sm" variant="outline" onClick={() => setContratoOpen(true)} className="gap-1.5">
                <FileText className="h-4 w-4" /> Proposta
              </Button>
            )}
            {!bloqueadoAprovacao && !isIntermParte2 && mostraBotao('entrega') && (
              <Button size="sm" variant="outline" onClick={openEntrega} className="gap-1.5">
                <Truck className="h-4 w-4" /> Entrega
              </Button>
            )}
            {!bloqueadoAprovacao && mostraBotao('processo') && (
              <Button size="sm" onClick={() => setProcessoOpen(true)} className="gap-1.5">
                <ClipboardList className="h-4 w-4" /> Processo
              </Button>
            )}
          </div>
        </div>
      </div>

      <Separator />

      {/* Na tela da venda (barra de etapas) a página inteira rola — sem cabeçalho congelado. */}
      <AreaRolagem className={rolagemNaPagina ? undefined : 'h-[calc(100dvh-9rem)] md:h-[calc(100dvh-8rem)]'}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-6 pr-3">
          {/* Dados do Cliente */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <User className="h-4 w-4 text-primary" /> {isIntermParte2 ? 'Dados do Proprietário' : 'Dados do Cliente'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <InfoItem label="Nome" value={displayName} />
                <div className="flex flex-col gap-0.5">
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Telefone</span>
                  <TelefoneWhatsApp telefone={displayPhone} className="font-semibold" />
                </div>
                {!isIntermParte2 && <InfoItem label="Sexo" value={rotuloSexo(displayClient.cliente?.sexo)} />}
                {!isIntermParte2 && <InfoItem label="Data de Nascimento" value={formatDataNascimento((displayClient.cliente as any)?.data_nascimento)} />}
                {!isIntermParte2 && <InfoItem label="UF" value={displayClient.cliente?.clientes_fornecedores_enderecos?.[0]?.uf} />}
                {displayClient.cliente?.cpf_cnpj && <InfoItem label="CPF/CNPJ" value={formatCpfCnpj(displayClient.cliente.cpf_cnpj)} />}
                {displayClient.cliente?.email && <InfoItem label="E-mail" value={displayClient.cliente.email} />}
                {displayClient.cliente?.clientes_fornecedores_enderecos?.[0]?.cep && <InfoItem label="CEP" value={formatCep(displayClient.cliente.clientes_fornecedores_enderecos[0].cep)} />}
                {displayClient.cliente?.clientes_fornecedores_enderecos?.[0]?.logradouro && <InfoItem label="Endereço" value={formatPersonName(displayClient.cliente.clientes_fornecedores_enderecos[0].logradouro)} />}
              </div>
              {!isIntermParte2 && (item as any).cliente_id && (
                <>
                  <Separator className="my-2" />
                  <DocumentUpload
                    label={docCompradorLabel}
                    className="w-fit min-w-[25%] self-start"
                    currentUrl={cnhUrl}
                    bucketPath={`docs/${(item as any).cliente_id}/${docIdentificacaoBucket(compradorPj)}`}
                    onUploaded={handleCnhUploaded}
                    onRemoved={handleCnhRemoved}
                    bloquearRemocao={docRemocaoTravadaVenda}
                    deferPreview
                  />
                </>
              )}
            </CardContent>
          </Card>

          {/* Grade em pares, igual nas duas partes da Intermediação:
              Cliente/Proprietário | Atendimento — Moto | Consulta — Observações e Histórico na largura toda. */}

          {/* Dados do Atendimento - Intermediação Parte 2: atendimento da consignação (proprietário) */}
          {isIntermParte2 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Store className="h-4 w-4 text-primary" /> Dados do Atendimento
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-4">
                  <InfoItem label="Avaliador" value={avaliadorNome} />
                  <InfoItem label="Loja" value={proprietario?.loja} />
                  <InfoItem label="Vendedor (venda)" value={vendedorNome} />
                  <InfoItem label="Tipo de Atendimento" value={proprietario?.tipo_atendimento} />
                  <InfoItem label="Interesse" value={INTERESSES.find(i => i.value === proprietario?.interesse)?.label} />
                  <InfoItem label="Origem" value={proprietario?.origem} />
                </div>
              </CardContent>
            </Card>
          )}

          {/* Dados do Atendimento - Parte 1 / Pós-Venda */}
          {!isIntermParte2 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Store className="h-4 w-4 text-primary" /> Dados do Atendimento
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-4">
                  <InfoItem label="Vendedor" value={vendedorNome} />
                  <InfoItem label="Loja" value={item.loja} />
                  <InfoItem label="Tipo de Atendimento" value={item.tipo_atendimento} />
                  <InfoItem label="Interesse" value={int?.label} />
                  <InfoItem label="Origem" value={item.origem} />
                  <InfoItem label="Temperatura" value={item.temperatura} />
                </div>
              </CardContent>
            </Card>
          )}

          {/* Dados da Moto - for Intermediação Parte 2 (same layout as consignação) */}
          {isIntermParte2 && motoConsignada && (
            <Card className="flex flex-col">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Bike className="h-4 w-4 text-primary" /> Dados da Moto
                </CardTitle>
                <Separator className="mt-2" />
              </CardHeader>
              <CardContent className="flex-1 flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-4">
                  <InfoItem label="Marca" value={motoConsignada.marca} />
                  <InfoItem label="Modelo" value={(motoConsignada.modelo || '').toUpperCase()} />
                  {motoConsignada.ano_fabricacao && <InfoItem label="Ano Fabricação" value={motoConsignada.ano_fabricacao} />}
                  {motoConsignada.ano_modelo && <InfoItem label="Ano Modelo" value={motoConsignada.ano_modelo} />}
                  {motoConsignada.categoria && <InfoItem label="Categoria" value={<span className="uppercase">{motoConsignada.categoria}</span>} />}
                  {motoConsignada.cor && <InfoItem label="Cor" value={<span className="uppercase">{motoConsignada.cor}</span>} />}
                  {motoConsignada.placa && <InfoItem label="Placa" value={motoConsignada.placa.replace(/-/g, '')} />}
                  {motoConsignada.km && <InfoItem label="KM" value={formatKm(motoConsignada.km)} />}
                  {motoConsignada.observacoes && (
                    <div className="col-span-2">
                      <InfoItem label="Observações" value={motoConsignada.observacoes} />
                    </div>
                  )}
                </div>
                <MaintenanceBadges
                  temManual={motoConsignada.tem_manual}
                  temChaveReserva={motoConsignada.tem_chave_reserva}
                  manutencaoVencida={motoConsignada.manutencao_vencida}
                  temAcessorios={motoConsignada.tem_acessorios}
                  acessoriosDescricao={motoConsignada.acessorios_descricao}
                />
                {/* Valores acima dos anexos (Quanto Pede / Valor Fechamento) */}
                {(avaliacaoConsignada?.quanto_pede != null || avaliacaoConsignada?.valor_fechamento != null) && (
                  <>
                    <Separator />
                    <div className="rounded-lg border border-border bg-muted/30 p-4">
                      <div className="grid grid-cols-2 gap-4">
                        {avaliacaoConsignada.quanto_pede != null && (
                          <div>
                            <span className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">Quanto Pede</span>
                            <p className="text-base font-semibold text-primary">{formatCurrency(avaliacaoConsignada.quanto_pede)}</p>
                          </div>
                        )}
                        {avaliacaoConsignada.valor_fechamento != null && (
                          <div>
                            <span className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">Valor Fechamento</span>
                            <p className="text-base font-semibold text-primary">{formatCurrency(avaliacaoConsignada.valor_fechamento)}</p>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}
                {motoConsignada.id && (
                  <>
                    <Separator className="mt-auto" />
                    <div className="flex gap-2 flex-wrap">
                      <Button size="sm" variant="outline" className={`flex-1 gap-1.5 ${fotosConsignada.length > 0 ? 'border-green-500 text-green-600 hover:bg-green-50' : ''}`} onClick={() => setShowPhotosDialogConsignada(true)}>
                        <Camera className="h-4 w-4" /> {fotosConsignada.length > 0 ? `Fotos (${fotosConsignada.length}) ✓` : 'Fotos'}
                      </Button>
                      <DocumentUpload
                        label="CRLV"
                        className="flex-1"
                        currentUrl={motoConsignada.crlv_url || null}
                        bucketPath={`docs/${motoConsignada.id}/crlv`}
                        bloquearRemocao={docRemocaoTravadaConsignada}
                        onUploaded={async (url) => {
                          await supabase.from('avaliacoes').update({ crlv_url: url } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, crlv_url: url });
                        }}
                        onRemoved={async () => {
                          await supabase.from('avaliacoes').update({ crlv_url: null } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, crlv_url: null });
                        }}
                      />
                      <DocumentUpload
                        label="ATPV"
                        // Moto adquirida (anexo travado): só "Substituir", conferido pela IA.
                        onSubstituir={async (url) => {
                          if (!motoConsignada.id) return false;
                          const ok = await substituirAtpv(motoConsignada.id, url);
                          if (ok) setMotoConsignada((m: any) => ({ ...m, atpv_url: url }));
                          return ok;
                        }}
                        className="flex-1"
                        currentUrl={motoConsignada.atpv_url || null}
                        bucketPath={`docs/${motoConsignada.id}/atpv`}
                        bloquearRemocao={docRemocaoTravadaConsignada}
                        deferPreview
                        onUploaded={async (url) => {
                          await supabase.from('avaliacoes').update({ atpv_url: url } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, atpv_url: url });
                          const { ok } = await conferirDocVeiculo(motoConsignada.id, url, 'atpv');
                          if (!ok) {
                            await supabase.from('avaliacoes').update({ atpv_url: null } as any).eq('id', motoConsignada.id);
                            setMotoConsignada((m: any) => ({ ...m, atpv_url: null }));
                            await removerDocDoStorage(`docs/${motoConsignada.id}/atpv`);
                          }
                        }}
                        onRemoved={async () => {
                          await supabase.from('avaliacoes').update({ atpv_url: null } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, atpv_url: null });
                        }}
                      />
                      <DocumentUpload
                        label="Procuração"
                        className="flex-1"
                        currentUrl={motoConsignada.procuracao_url || null}
                        bucketPath={`docs/${motoConsignada.id}/procuracao`}
                        bloquearRemocao={docRemocaoTravadaConsignada}
                        deferPreview
                        onUploaded={async (url) => {
                          await supabase.from('avaliacoes').update({ procuracao_url: url } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, procuracao_url: url });
                          const { ok } = await conferirDocVeiculo(motoConsignada.id, url, 'procuracao');
                          if (!ok) {
                            await supabase.from('avaliacoes').update({ procuracao_url: null } as any).eq('id', motoConsignada.id);
                            setMotoConsignada((m: any) => ({ ...m, procuracao_url: null }));
                            await removerDocDoStorage(`docs/${motoConsignada.id}/procuracao`);
                          }
                        }}
                        onRemoved={async () => {
                          await supabase.from('avaliacoes').update({ procuracao_url: null } as any).eq('id', motoConsignada.id);
                          setMotoConsignada({ ...motoConsignada, procuracao_url: null });
                        }}
                      />
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          {/* Moto de Interesse (a moto vendida do estoque) - hidden for Intermediação Parte 2 */}
          {!isIntermParte2 && motosInteresse.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <Bike className="h-4 w-4 text-primary" /> Moto de Interesse
                </CardTitle>
              </CardHeader>
              <CardContent>
                {motosInteresse.map((mi: any, idx: number) => {
                  const isEstoque = mi.origem === 'estoque' && mi.estoque_moto_id;
                  const estItem = isEstoque ? estoqueData[mi.estoque_moto_id!] : null;
                  return (
                    <div key={mi.id} className="space-y-3">
                      {idx > 0 && <Separator className="my-3" />}
                      {estItem ? (
                        <>
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="font-semibold text-foreground">{estItem.marca} {estItem.modelo}</p>
                              <p className="text-xs text-muted-foreground">
                                {[estItem.ano_fabricacao, estItem.ano_modelo].filter(Boolean).join('/')}
                                {estItem.cilindrada ? ` · ${estItem.cilindrada}cc` : ''}
                              </p>
                            </div>
                            {!item.loja?.toLowerCase().startsWith('ducati') && (
                              <Badge variant="outline" className={`text-xs gap-1 ${
                                estItem.status === 'servico' ? 'border-orange-500 text-orange-600' :
                                estItem.status === 'indisponivel_manual' ? 'border-destructive text-destructive' :
                                estItem.status === 'bloqueio_juridico' ? 'border-muted-foreground text-muted-foreground' :
                                estItem.status === 'vendido' ? 'border-[#169d53] text-[#169d53]' :
                                estItem.status === 'sinal' ? 'border-[#b376c4] text-[#b376c4]' :
                                ''
                              }`}>
                                {estItem.status === 'indisponivel_manual' && <AlertTriangle className="h-3 w-3" />}
                                {estItem.status === 'bloqueio_juridico' && <ShieldAlert className="h-3 w-3" />}
                                {estItem.status === 'servico' ? 'Serviço' : estItem.status === 'indisponivel_manual' ? 'Indisponível' : estItem.status === 'bloqueio_juridico' ? 'Bloqueio Jurídico' : estItem.status === 'vendido' ? 'Vendido' : estItem.status === 'sinal' ? 'Sinal' : 'Estoque'}
                              </Badge>
                            )}
                          </div>
                          <AlertaDemonstracao empresa={estItem.demonstracao_empresa} />
                          {item.loja?.toLowerCase().startsWith('ducati') ? (
                            <div className="space-y-1">
                              {(mi.chassi || estItem.chassi) && (
                                <div className="flex items-center gap-2 text-sm">
                                  <span className="text-muted-foreground">Chassi</span>
                                  <span className="font-medium text-foreground">{mi.chassi || estItem.chassi}</span>
                                </div>
                              )}
                              {/* Test-ride emplacada */}
                              {estItem.fonte === '0km' && estItem.placa && (
                                <div className="flex items-center gap-2 text-sm">
                                  <span className="text-muted-foreground">Placa</span>
                                  <span className="font-medium text-foreground">{estItem.placa.replace(/-/g, '')}</span>
                                </div>
                              )}
                              {estItem.empresa && (
                                <div className="flex items-center gap-2 text-sm">
                                  <span className="text-muted-foreground">Empresa</span>
                                  <span className="text-foreground">{estItem.empresa}</span>
                                </div>
                              )}
                            </div>
                          ) : (
                          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                            {estItem.fonte === '0km' ? (
                              <>
                                {estItem.chassi && (
                                  <>
                                    <span className="text-muted-foreground">Chassi</span>
                                    <span className="font-medium text-foreground">{estItem.chassi}</span>
                                  </>
                                )}
                                {/* Test-ride emplacada */}
                                {estItem.placa && (
                                  <>
                                    <span className="text-muted-foreground">Placa</span>
                                    <span className="font-medium text-foreground">{estItem.placa.replace(/-/g, '')}</span>
                                  </>
                                )}
                              </>
                            ) : estItem.placa && (
                              <>
                                <span className="text-muted-foreground">Placa</span>
                                <span className="font-medium text-foreground">{estItem.placa.replace(/-/g, '')}</span>
                              </>
                            )}
                            {estItem.cor && (
                              <>
                                <span className="text-muted-foreground">Cor</span>
                                <span className="text-foreground">{estItem.cor}</span>
                              </>
                            )}
                            {estItem.categoria && (
                              <>
                                <span className="text-muted-foreground">Categoria</span>
                                <span className="text-foreground">{estItem.categoria}</span>
                              </>
                            )}
                            {estItem.fonte !== '0km' && estItem.km && (
                              <>
                                <span className="text-muted-foreground">KM</span>
                                <span className="text-foreground">{estItem.km}</span>
                              </>
                            )}
                            <span className="text-muted-foreground">Tipo</span>
                            <span className="text-foreground capitalize">{getTipoAquisicaoLabel(tipoExibicaoEstoque(estItem)) || estItem.tipo}</span>
                            {estItem.empresa && (
                              <>
                                <span className="text-muted-foreground">Empresa</span>
                                <span className="text-foreground">{estItem.empresa}</span>
                              </>
                            )}
                          </div>
                          )}
                          {estItem.fonte === '0km' && pendenciasVeicProd(estItem).length > 0 && (
                            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-700 flex items-start gap-2">
                              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                              <div className="flex-1 space-y-1.5">
                                <p>Dados fiscais incompletos: {pendenciasVeicProd(estItem).join(', ')}.</p>
                                {temNfCompra0km[estItem.id] && (
                                  <Button
                                    size="sm" variant="outline" className="h-7 gap-1.5 border-amber-500/50 text-amber-700 hover:bg-amber-500/10"
                                    disabled={atualizandoVeicProd === estItem.id}
                                    onClick={() => atualizarVeicProd(estItem.id)}
                                  >
                                    {atualizandoVeicProd === estItem.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
                                    Atualizar
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                          {/* Estoque observation for special statuses */}
                          {estItem.observacoes && ['servico', 'indisponivel_manual', 'bloqueio_juridico'].includes(estItem.status) && (
                            <div className={`text-xs italic flex items-start gap-1.5 rounded p-2 ${
                              estItem.status === 'servico' ? 'text-orange-600 bg-orange-500/10' :
                              estItem.status === 'indisponivel_manual' ? 'text-destructive bg-destructive/10' :
                              'text-muted-foreground bg-muted'
                            }`}>
                              {estItem.observacoes}
                            </div>
                          )}
                          <div className="pt-2 border-t border-border grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-4">
                            <div>
                              <p className="text-xs text-muted-foreground">Preço</p>
                              <p className="font-semibold text-foreground">{formatCurrency(estItem.preco)}</p>
                            </div>
                            {!!estItem.preco_acao && (
                              <div>
                                <p className="text-xs text-muted-foreground">Preço Ação</p>
                                <p className="font-semibold text-success">{formatCurrency(estItem.preco_acao)}</p>
                              </div>
                            )}
                            {estItem.valor_sinal != null && (
                              <div>
                                <p className="text-xs text-muted-foreground">Valor do Sinal</p>
                                <p className="font-semibold text-amber-600">{formatCurrency(estItem.valor_sinal)}</p>
                              </div>
                            )}
                            {estItem.valor_venda != null && (
                              <div>
                                <p className="text-xs text-muted-foreground">Valor de Venda</p>
                                <p className="font-semibold text-primary">{formatCurrency(estItem.valor_venda)}</p>
                              </div>
                            )}
                            {estItem.valor_venda != null && !!estItem.preco_acao && (
                              <div>
                                <p className="text-xs text-muted-foreground">Diferença (Venda - Ação)</p>
                                {(() => {
                                  const diff = (estItem.valor_venda || 0) - (estItem.preco_acao || 0);
                                  return (
                                    <p className={`font-semibold ${diff >= 0 ? 'text-success' : 'text-destructive'}`}>
                                      {diff >= 0 ? '+' : ''}{formatCurrency(diff)}
                                    </p>
                                  );
                                })()}
                              </div>
                            )}
                            {entregaDataConclusao && (
                              <div>
                                <p className="text-xs text-muted-foreground">Data de Entrega</p>
                                <p className="font-semibold text-foreground flex items-center gap-1.5">
                                  <Truck className="h-3.5 w-3.5" />
                                  {format(new Date(entregaDataConclusao), "dd/MM/yyyy")}
                                </p>
                              </div>
                            )}
                          </div>
                          {estItem.observacoes && (
                            <p className="text-xs text-muted-foreground italic">{estItem.observacoes}</p>
                          )}
                          {estItem.avaliacoes?.id && (
                            <div>
                              <DocumentUpload
                                label="CRLV"
                                currentUrl={estoqueCrlvUrls[estItem.avaliacoes.id] ?? estItem.avaliacoes.crlv_url ?? null}
                                bucketPath={`docs/${estItem.avaliacoes.id}/crlv`}
                                bloquearRemocao={docRemocaoTravadaVenda}
                                onUploaded={async (url) => {
                                  const maId = estItem.avaliacoes.id;
                                  await supabase.from('avaliacoes').update({ crlv_url: url } as any).eq('id', maId);
                                  setEstoqueCrlvUrls((prev) => ({ ...prev, [maId]: url }));
                                }}
                                onRemoved={async () => {
                                  const maId = estItem.avaliacoes.id;
                                  await supabase.from('avaliacoes').update({ crlv_url: null } as any).eq('id', maId);
                                  setEstoqueCrlvUrls((prev) => ({ ...prev, [maId]: null }));
                                }}
                              />
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="grid grid-cols-2 gap-4">
                          {!item.loja?.toLowerCase().startsWith('ducati') && <InfoItem label="Origem" value="Externo" />}
                          <InfoItem label="Marca" value={mi.marca} />
                          <InfoItem label="Modelo" value={mi.modelo} />
                          <InfoItem label="Ano" value={mi.ano} />
                          {item.loja?.toLowerCase().startsWith('ducati') && mi.chassi && <InfoItem label="Chassi" value={mi.chassi} />}
                        </div>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}



          {/* Resultado da Consulta - ao lado da moto: Parte 2 = moto consignada; Parte 1 = moto(s) vendida(s) do estoque */}
          {(() => {
            const consultas: { titulo: string | null; resultado: string; avaliacaoId: string | null }[] = isIntermParte2
              ? (motoConsignada ? [{ titulo: null, resultado: String(motoConsignada.resultado_consulta || '').trim(), avaliacaoId: motoConsignada.id ?? null }] : [])
              : motosInteresse.map((mi: any) => {
                  const est = mi.estoque_moto_id ? estoqueData[mi.estoque_moto_id] : null;
                  return {
                    titulo: motosInteresse.length > 1 ? [est?.marca || mi.marca, est?.modelo || mi.modelo].filter(Boolean).join(' ') : null,
                    resultado: String(est?.resultado_consulta || '').trim(),
                    avaliacaoId: est?.avaliacao_id ?? null,
                  };
                });
            if (consultas.length === 0) return null;
            const comResultado = consultas.filter((c) => c.resultado);
            const atencao = comResultado.some((c) => c.resultado.includes('⚠️'));
            // Uma moto só: quem consultou fica no rodapé do card (pedido do usuário, 2026-11-12).
            const autoriaNoRodape = consultas.length === 1 && !!consultas[0].resultado;
            return (
              <Card className="flex flex-col">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    {comResultado.length
                      ? (atencao ? <AlertTriangle className="h-4 w-4 text-amber-600" /> : <CheckCircle2 className="h-4 w-4 text-green-600" />)
                      : <Search className="h-4 w-4 text-primary" />}
                    Resultado da Consulta
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex-1 flex flex-col gap-3">
                  {comResultado.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-4">Nenhuma consulta registrada</p>
                  ) : consultas.map((c, idx) => (
                    <div key={idx} className="space-y-1">
                      {idx > 0 && <Separator className="my-2" />}
                      {c.titulo && <p className="text-xs font-semibold text-muted-foreground uppercase">{c.titulo}</p>}
                      {c.resultado
                        ? <><p className="text-sm whitespace-pre-wrap break-words">{c.resultado}</p>{!autoriaNoRodape && <ConsultaAutoria avaliacaoId={c.avaliacaoId} className="mt-2" />}</>
                        : <p className="text-xs text-muted-foreground">Nenhuma consulta registrada</p>}
                    </div>
                  ))}
                  {autoriaNoRodape && <ConsultaAutoria avaliacaoId={consultas[0].avaliacaoId} className="mt-auto" />}
                </CardContent>
              </Card>
            );
          })()}

          {/* Observações */}
          <AtendimentoObservacoes idOperacao={item.id} />

          {/* Histórico de Movimentações do atendimento */}
          <Card className="md:col-span-2">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Clock className="h-4 w-4 text-primary" /> Histórico de Movimentações
              </CardTitle>
            </CardHeader>
            <CardContent>
              {history.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-4">Nenhuma movimentação registrada</p>
              ) : (
                <StatusTimeline
                  history={history}
                  formatLabel={(raw) => (raw === 'vendido' ? 'venda realizada' : defaultFormatStatusLabel(raw))}
                  renderPopupExtra={(h) => h.observacoes ? (
                    <div>
                      <span className="text-xs text-muted-foreground">Observações</span>
                      <p className="text-sm mt-0.5 whitespace-pre-wrap">{h.observacoes}</p>
                    </div>
                  ) : null}
                />
              )}
            </CardContent>
          </Card>

        </div>
      </AreaRolagem>

      {/* Avaliação Popup */}
      <Dialog open={!!viewAvaliacaoData} onOpenChange={() => setViewAvaliacaoData(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <DollarSign className="h-5 w-5 text-primary" /> Resultado da Avaliação
            </DialogTitle>
          </DialogHeader>
          {viewAvaliacaoData && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                <InfoItem label="Valor FIPE" value={formatCurrency(viewAvaliacaoData.valor_fipe)} />
                <InfoItem label="Menor Valor" value={formatCurrency(viewAvaliacaoData.menor_valor)} />
                <InfoItem label="Maior Valor" value={formatCurrency(viewAvaliacaoData.maior_valor)} />
                <InfoItem label="Quanto Pede" value={formatCurrency(viewAvaliacaoData.quanto_pede)} />
                <InfoItem label="Quanto Vende" value={formatCurrency(viewAvaliacaoData.quanto_vende)} />
                <InfoItem label="Avaliação Compra" value={formatCurrency(viewAvaliacaoData.avaliacao_compra)} />
                <InfoItem label="Custos Cliente" value={formatCurrency(viewAvaliacaoData.previsao_custos_cliente)} />
                <InfoItem label="Custos Loja" value={formatCurrency(viewAvaliacaoData.previsao_custos_loja)} />
                {viewAvaliacaoData.avaliacao_compra != null && viewAvaliacaoData.previsao_custos_loja != null && (
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Repasse Cliente</span>
                    <span className="text-sm font-bold text-primary">
                      {formatCurrency((viewAvaliacaoData.avaliacao_compra ?? 0) - (viewAvaliacaoData.previsao_custos_loja ?? 0))}
                    </span>
                  </div>
                )}
              </div>
              {viewAvaliacaoData.avaliador_nome && (
                <div>
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Avaliador</span>
                  <p className="text-sm font-medium">{viewAvaliacaoData.avaliador_nome}</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Dialog Fotos */}
      <Dialog open={showPhotosDialogConsignada} onOpenChange={setShowPhotosDialogConsignada}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Camera className="h-5 w-5" /> Fotos da Moto
            </DialogTitle>
          </DialogHeader>
          {fotosConsignada.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2">
              {fotosConsignada.map(f => (
                <div key={f.id} className="aspect-square rounded-lg overflow-hidden bg-muted">
                  <img src={f.url} alt={f.tipo} className="w-full h-full object-cover cursor-pointer hover:opacity-90 transition-opacity" onClick={() => window.open(f.url, '_blank')} />
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground text-sm">
              Nenhuma foto incluída
            </div>
          )}
          <div className="flex justify-end pt-2">
            <Button size="sm" variant="outline" onClick={() => setShowPhotosDialogConsignada(false)}>Fechar</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog Data de Entrega */}
      <Dialog open={entregaOpen} onOpenChange={setEntregaOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Truck className="h-5 w-5" /> Data de Entrega
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Data *</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      'w-full rounded-full h-10 px-4 justify-start text-left font-normal',
                      !entregaDate && 'text-muted-foreground'
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {entregaDate
                      ? format(new Date(`${entregaDate}T12:00:00`), 'dd/MM/yyyy', { locale: ptBR })
                      : 'Selecionar data'}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={entregaDate ? new Date(`${entregaDate}T12:00:00`) : undefined}
                    onSelect={(d) => {
                      if (!d) { setEntregaDate(''); return; }
                      const y = d.getFullYear();
                      const m = String(d.getMonth() + 1).padStart(2, '0');
                      const day = String(d.getDate()).padStart(2, '0');
                      setEntregaDate(`${y}-${m}-${day}`);
                    }}
                    locale={ptBR}
                    className="p-3 pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
            <Button onClick={handleSaveEntrega} disabled={savingEntrega} className="w-full gap-2">
              {savingEntrega ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              Salvar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ProcessoDialog
        open={processoOpen}
        onOpenChange={setProcessoOpen}
        atendimentoId={item.id}
        {...(processoProps || {})}
        onStatusChanged={(newStatus) => {
          onStatusChanged?.(item.id, newStatus, processoProps?.statusField || statusField);
          // 0km concluída (EMPLACAMENTO/TRANSFERÊNCIA): sai do pós-venda.
          if (newStatus === 'concluido' && moto0km && !processoProps) onClose();
        }}
        onContratoSaved={refreshConsignada}
        onEmitirNfe={() => { setProcessoOpen(false); setNfeVendaOpen(true); }}
        onEmitirNfeTroca={abrirNfeTroca}
        onEmitirAtpv={moto0km ? () => { setProcessoOpen(false); setAtpvOpen(true); } : undefined}
        onAbrirSaidaRenave={avaliacaoSaidaRenaveId ? () => { setProcessoOpen(false); setSaidaRenaveOpen(true); } : undefined}
        onNavigateToPosCompra={onNavigateToPosCompra}
        vendaBloqueadaAprovacao={bloqueadoAprovacao}
      />

      {/* Aprovar / Recusar venda (master) */}
      <Dialog open={aprovacaoPopup !== null} onOpenChange={(open) => { if (!open) setAprovacaoPopup(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {aprovacaoPopup?.modo === 'recusar'
                ? <><ThumbsDown className="h-5 w-5 text-destructive" /> Recusar Venda</>
                : aprovacaoPopup?.modo === 'desaprovar'
                ? <><RotateCw className="h-5 w-5 text-amber-600" /> Desaprovar Venda</>
                : <><ThumbsUp className="h-5 w-5 text-green-600" /> Aprovar Venda</>}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <Label>
              {aprovacaoPopup?.modo === 'recusar' ? 'Motivo da recusa' : aprovacaoPopup?.modo === 'desaprovar' ? 'Motivo da desaprovação' : 'Observação da aprovação'}
              {(aprovacaoPopup?.modo === 'recusar' || aprovacaoPopup?.modo === 'desaprovar') && <span className="text-destructive"> *</span>}
            </Label>
            <Textarea
              rows={4}
              value={aprovacaoPopup?.motivo || ''}
              onChange={(e) => setAprovacaoPopup(p => p ? { ...p, motivo: e.target.value.toUpperCase() } : p)}
              placeholder="INFORME O MOTIVO..."
            />
            {aprovacaoPopup?.modo === 'desaprovar' && (
              <p className="text-xs text-muted-foreground">Volta para <strong>aguardando aprovação</strong>.</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setAprovacaoPopup(null)}>Cancelar</Button>
              <Button
                variant={aprovacaoPopup?.modo === 'recusar' ? 'destructive' : 'default'}
                className={aprovacaoPopup?.modo === 'aprovar' ? 'bg-green-600 hover:bg-green-700 text-white' : aprovacaoPopup?.modo === 'desaprovar' ? 'bg-amber-500 hover:bg-amber-600 text-white' : ''}
                disabled={savingAprovacao || ((aprovacaoPopup?.modo === 'recusar' || aprovacaoPopup?.modo === 'desaprovar') && !aprovacaoPopup?.motivo.trim())}
                onClick={confirmarAprovacaoVenda}
              >
                {savingAprovacao ? <Loader2 className="h-4 w-4 animate-spin" /> : (aprovacaoPopup?.modo === 'recusar' ? 'Recusar' : aprovacaoPopup?.modo === 'desaprovar' ? 'Desaprovar' : 'Aprovar')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

    </div>
  );
};

export default PosVendaDetail;
