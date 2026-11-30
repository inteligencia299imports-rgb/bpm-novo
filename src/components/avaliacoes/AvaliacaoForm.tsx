import React, { useState, useEffect } from 'react';
import QuitacaoInstituicaoSelect from '@/components/shared/QuitacaoInstituicaoSelect';
import ConsultaAutoria from '@/components/consulta/ConsultaAutoria';
import { rotuloSexo } from '@/lib/sexo';
import { getTipoAquisicaoLabel, getTipoAquisicaoBadgeClass, isTipoPropria, isTipoConsignada, empresaConsignaMoto } from '@/lib/tipoAquisicao';
import { useAuth } from '@/contexts/AuthContext';
import ContratoConsignacaoDialog from '@/components/consignacao/ContratoConsignacaoDialog';
import ContratoCompraDialog from '@/components/avaliacoes/ContratoCompraDialog';
import ContratoDialog from '@/components/showroom/ContratoDialog';
import { fetchEstoqueUnificado } from '@/lib/estoqueMoto';
import PosCompraProcessoDialog from '@/components/pos-compra/PosCompraProcessoDialog';
import RenaveEntradaUsadoDialog from '@/components/pos-compra/RenaveEntradaUsadoDialog';
import ConsignacaoProcessoDialog from '@/components/consignacao/ConsignacaoProcessoDialog';
import { podeAprovar } from '@/lib/aprovacao';
import { marcarAtendimentoPerdido, marcarAquisicaoRetirada } from '@/lib/atendimentoCascata';
import { supabase } from '@/lib/supabase';
import { HistoricoVeiculoMoto } from '@/components/showroom/HistoricoVeiculoMoto';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ArrowLeft, Save, Loader2, User, Store, Tag, DollarSign, Camera, MessageCircle, CheckCircle, XCircle, Clock, Search, CheckCircle2, FileText, ArrowLeftRight, ShieldCheck, Handshake, Repeat, Pencil, RotateCw, AlertTriangle, ClipboardList, ThumbsUp, ThumbsDown } from 'lucide-react';
import { ANOS_MOTO, CORES_MOTO, CATEGORIAS_MOTO } from '@/types/crm';
import { formatNomeCliente, firstLastName, formatDataNascimento } from '@/lib/utils';
import { MARCA_MODELO_SELECT, flattenMarcaModelo } from '@/lib/marcaModelo';
import { BPM_PROJETO_ID } from '@/lib/projeto';
import DocumentUpload from '@/components/showroom/DocumentUpload';
import ClienteEditDialog from '@/components/shared/ClienteEditDialog';
import ChassiRenavamFields from '@/components/shared/ChassiRenavamFields';
import PlacaInput from '@/components/shared/PlacaInput';
import { processarCnhAnexada, upsertCnhDoc, docIdentificacaoLabel, docIdentificacaoTipo, docIdentificacaoBucket } from '@/lib/cnhAnexo';
import { removerCrlvDoStorage } from '@/lib/crlvAnexo';
import { conferirDocVeiculo, removerDocDoStorage, substituirAtpv } from '@/lib/docVeiculoAnexo';
import { normalizeChassi, normalizeRenavam, normalizePlaca, validateChassi, validateRenavam } from '@/lib/veiculoValidators';
import MaintenanceBadges from '@/components/shared/MaintenanceBadges';
import { useMarcasModelos } from '@/hooks/useMarcasModelos';
import { useNfeEmitida } from '@/hooks/useNfeEmitida';
import { useNfeVendaDaMoto } from '@/hooks/useNfeVendaDaMoto';
import StatusTimeline, { defaultFormatStatusLabel } from '@/components/shared/StatusTimeline';
import AtendimentoObservacoes from '@/components/showroom/AtendimentoObservacoes';
import { SITUACOES_AVALIACAO } from '@/types/crm';
import type { SituacaoAvaliacao, MotoFoto } from '@/types/crm';
import { toast } from 'sonner';
import DetailSkeleton from '@/components/shared/DetailSkeleton';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { lerTextoDocumento } from '@/lib/ocrDocumento';

interface Props {
  avaliacaoId: string;
  onClose: () => void;
  /**
   * Contexto de exibição:
   * - 'avaliacao'   (default): board de Avaliações
   * - 'pos_compra'  : detalhe do Pós-Compra (com etapa de aprovação)
   * - 'consignacao' : detalhe da Consignação (com gerar contrato, sem aprovação)
   */
  context?: 'avaliacao' | 'pos_compra' | 'consignacao';
  /** Abre a Proposta (contrato) ou o checklist do Processo ao carregar — barra de etapas da compra. */
  acaoInicial?: 'contrato' | 'processo';
  /** Rola a página inteira em vez de só o conteúdo (cabeçalho não fica congelado). */
  rolagemNaPagina?: boolean;
  /** Barra de etapas: só os botões da etapa aberta (Proposta e/ou Processo). Sem a prop, todos. */
  botoesEtapa?: ('proposta' | 'processo')[];
}

const formatPhone = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return value;
};

const formatKm = (km: string | null) => {
  if (!km) return null;
  const num = parseInt(km.replace(/\D/g, ''), 10);
  if (isNaN(num)) return km;
  return num.toLocaleString('pt-BR') + ' km';
};

const formatCurrency = (value: number | null) => {
  if (value === null || value === undefined) return '-';
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

// Currency mask: formats input as "1.234,56"
const applyCurrencyMask = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10);
  const formatted = (num / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return formatted;
};

const parseCurrencyToNumber = (value: string): number | null => {
  if (!value) return null;
  const cleaned = value.replace(/\./g, '').replace(',', '.');
  const num = parseFloat(cleaned);
  return isNaN(num) ? null : num;
};

const numberToCurrencyMask = (value: number | null): string => {
  if (value === null || value === undefined) return '';
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const CurrencyField = ({ label, value, onChange, opcional, disabled }: { label: string; value: string; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; opcional?: boolean; disabled?: boolean }) => (
  <div className="space-y-1.5">
    <Label>{label}{opcional ? '' : <> <span className="text-destructive">*</span></>}</Label>
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
      <Input
        value={value}
        onChange={onChange}
        disabled={disabled}
        className="pl-10"
        placeholder="0,00"
        inputMode="numeric"
      />
    </div>
  </div>
);

const AvaliacaoForm: React.FC<Props> = ({ avaliacaoId, onClose, context = 'avaliacao', acaoInicial, rolagemNaPagina, botoesEtapa }) => {
  const mostraBotao = (b: 'proposta' | 'processo') => !botoesEtapa || botoesEtapa.includes(b);
  const AreaRolagem = rolagemNaPagina ? 'div' : ScrollArea;
  const { user, role, userName } = useAuth();
  const ehProcesso = context !== 'avaliacao';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [avaliacao, setAvaliacao] = useState<any>(null);
  const [fotos, setFotos] = useState<MotoFoto[]>([]);
  const [showEvalDialog, setShowEvalDialog] = useState(false);
  const [contratoConsignacaoOpen, setContratoConsignacaoOpen] = useState(false);
  const [contratoCompraOpen, setContratoCompraOpen] = useState(false);
  // Troca: no pós-compra o "Contrato" abre o MESMO contrato de venda do atendimento.
  const [contratoVendaCtx, setContratoVendaCtx] = useState<{
    atendimento: any; motosInteresse: any[]; motosAvaliacao: any[]; estoqueData: Record<string, any>; avaliacoes: Record<string, any>;
  } | null>(null);
  const [abrindoContratoVenda, setAbrindoContratoVenda] = useState(false);
  const [nfeCompraOpen, setNfeCompraOpen] = useState(false);
  const [nfeConsignacaoOpen, setNfeConsignacaoOpen] = useState(false);
  const [showPhotosDialog, setShowPhotosDialog] = useState(false);
  const [cnhUrl, setCnhUrl] = useState<string | null>(null);
  const [cnhDocId, setCnhDocId] = useState<string | null>(null);
  const [clientePj, setClientePj] = useState(false);
  // Pessoa jurídica: no lugar da CNH, exige o Cartão CNPJ.
  const docIdentLabel = docIdentificacaoLabel(clientePj);
  const [crlvUrl, setCrlvUrl] = useState<string | null>(null);
  const [atpvUrl, setAtpvUrl] = useState<string | null>(null);
  const [procuracaoUrl, setProcuracaoUrl] = useState<string | null>(null);
  const [consultaRealizada, setConsultaRealizada] = useState(false);
  const [consultaSolicitada, setConsultaSolicitada] = useState(false);
  const [resultadoConsulta, setResultadoConsulta] = useState<string | null>(null);
  const [showResultadoConsulta, setShowResultadoConsulta] = useState(false);
  const [solicitandoConsulta, setSolicitandoConsulta] = useState(false);
  const canEdit = role === 'gerente' || role === 'master' || role === 'vendedor' || role === 'avaliador';
  const [history, setHistory] = useState<any[]>([]);
  // NF-e de compra/consignação autorizada -> avaliação travada (destrava se cancelada).
  const { emitida: nfeEmitida, emitidaProducao: nfeEmitidaProducao, recarregar: recarregarNfe } = useNfeEmitida(avaliacao?.id, 'avaliacao');
  // Consignação com NF de entrada autorizada em produção: a conversão em
  // compra direta passa a ser pela Transferência (devolução + compra) — o
  // "Converter" da avaliação só vale enquanto a consignação não tem NF
  // (pedido do usuário, 2026-10-08).
  const [temNfConsignacao, setTemNfConsignacao] = useState(false);
  useEffect(() => {
    if (!avaliacao?.id) { setTemNfConsignacao(false); return; }
    let cancel = false;
    (supabase as any).from('nfe_entradas').select('id').eq('avaliacao_id', avaliacao.id)
      .eq('operacao', 'consignacao').eq('status', 'processada').eq('ambiente', 'producao')
      .limit(1).maybeSingle()
      .then(({ data }: any) => { if (!cancel) setTemNfConsignacao(!!data); });
    return () => { cancel = true; };
  }, [avaliacao?.id]);
  // Consignação: Valor de Fechamento continua editável (NF de consignação,
  // devolução e até a NF de compra) — só trava com a NF-e de VENDA dessa moto
  // autorizada em produção.
  const ehConsignadaLock = isTipoConsignada(avaliacao?.tipo_aquisicao);
  const nfeVendaConsignacao = useNfeVendaDaMoto(avaliacao?.id, ehConsignadaLock);
  const [editClienteOpen, setEditClienteOpen] = useState(false);
  // Etapa de aprovação (contexto pos_compra)
  const [aprovacaoPopup, setAprovacaoPopup] = useState<{ modo: 'aprovar' | 'recusar' | 'desaprovar' | 'perdido'; motivo: string } | null>(null);
  const [savingAprovacao, setSavingAprovacao] = useState(false);
  // Pedido do usuário, 2026-09-29: "Perdido" abaixo do Histórico de
  // Movimentações — cobre consignação e própria-por-troca. Usa
  // `marcarAquisicaoRetirada` (moto vira "retirada", não "disponível" —
  // diferente do fluxo pré-venda do showroom). Própria-sem-troca (fluxo de
  // aprovação) usa o MESMO botão/posição mas o outro handler — ver
  // `podeMarcarPerdidoAprovacao`.
  const [perdidoRetiradaOpen, setPerdidoRetiradaOpen] = useState(false);
  const [motivoPerdidoRetirada, setMotivoPerdidoRetirada] = useState('');
  const [savingPerdidoRetirada, setSavingPerdidoRetirada] = useState(false);
  const [processoPosCompraOpen, setProcessoPosCompraOpen] = useState(false);
  const [processoConsignacaoOpen, setProcessoConsignacaoOpen] = useState(false);
  // Entrada RENAVE (pós-compra, seminova) abre como página própria — fora do
  // pop-up do Processo, mesmo padrão do ATPV-e do pós-venda (AtpvDialog).
  const [renaveEntradaOpen, setRenaveEntradaOpen] = useState(false);

  // Moto edit state
  const [editMotoOpen, setEditMotoOpen] = useState(false);
  const [editMarcaId, setEditMarcaId] = useState('');
  const [editModeloId, setEditModeloId] = useState('');
  const [editPlaca, setEditPlaca] = useState('');
  const [editChassi, setEditChassi] = useState('');
  const [editRenavam, setEditRenavam] = useState('');
  const [editKm, setEditKm] = useState('');
  const [editAnoFab, setEditAnoFab] = useState('');
  const [editAnoMod, setEditAnoMod] = useState('');
  const [editCor, setEditCor] = useState('');
  const [editCategoria, setEditCategoria] = useState('');
  const [editCilindrada, setEditCilindrada] = useState('');
  const [editObservacoes, setEditObservacoes] = useState('');
  const [editTemManual, setEditTemManual] = useState(false);
  const [editTemChaveReserva, setEditTemChaveReserva] = useState(false);
  const [editManutencaoVencida, setEditManutencaoVencida] = useState(false);
  const [editTemAcessorios, setEditTemAcessorios] = useState(false);
  const [editAcessoriosDescricao, setEditAcessoriosDescricao] = useState('');
  const [savingMoto, setSavingMoto] = useState(false);

  const { marcas: marcasCatalogo, getModelosByMarcaId } = useMarcasModelos();

  const openEditMoto = () => {
    if (!moto) return;
    setEditMarcaId((moto as any).marca_id || '');
    setEditModeloId((moto as any).modelo_id || '');
    setEditPlaca(moto.placa || '');
    setEditChassi(moto.chassi || '');
    setEditRenavam(moto.renavam || '');
    setEditKm(moto.km ? (parseInt(moto.km.replace(/\D/g,''),10) || 0).toLocaleString('pt-BR') : '');
    setEditAnoFab(moto.ano_fabricacao || '');
    setEditAnoMod(moto.ano_modelo || '');
    setEditCor(moto.cor || '');
    setEditCategoria(moto.categoria || '');
    setEditCilindrada(moto.cilindrada ? (parseInt(moto.cilindrada.replace(/\D/g,''),10) || 0).toLocaleString('pt-BR') : '');
    setEditObservacoes(moto.observacoes || '');
    setEditTemManual(moto.tem_manual ?? false);
    setEditTemChaveReserva(moto.tem_chave_reserva ?? false);
    setEditManutencaoVencida(moto.manutencao_vencida ?? false);
    setEditTemAcessorios(moto.tem_acessorios ?? false);
    setEditAcessoriosDescricao(moto.acessorios_descricao || '');
    setEditMotoOpen(true);
  };

  const handleSaveMoto = async () => {
    if (!editMarcaId || !editModeloId) {
      toast.error('Marca e Modelo são obrigatórios');
      return;
    }
    // Placa fora do padrao nao bloqueia o salvamento -- e apenas um aviso
    // visual no campo (ver PlacaInput).
    const chassiCheck = validateChassi(editChassi);
    if (!chassiCheck.valid) {
      toast.error(chassiCheck.message || 'Chassi inválido');
      return;
    }
    const renavamCheck = validateRenavam(editRenavam);
    if (!renavamCheck.valid) {
      toast.error(renavamCheck.message || 'RENAVAM inválido');
      return;
    }
    setSavingMoto(true);
    const updateData: any = {
      placa: normalizePlaca(editPlaca) || null,
      chassi: normalizeChassi(editChassi) || null,
      renavam: normalizeRenavam(editRenavam) || null,
      km: editKm.replace(/\D/g, '') || null,
      ano_fabricacao: editAnoFab.trim() || null,
      ano_modelo: editAnoMod.trim() || null,
      marca_id: editMarcaId,
      modelo_id: editModeloId,
      cor: editCor.trim() || null,
      categoria: editCategoria.trim() || null,
      cilindrada: editCilindrada.replace(/\D/g, '') || null,
      observacoes: editObservacoes.trim() || null,
      tem_manual: editTemManual,
      tem_chave_reserva: editTemChaveReserva,
      manutencao_vencida: editManutencaoVencida,
      tem_acessorios: editTemAcessorios,
      acessorios_descricao: editTemAcessorios ? (editAcessoriosDescricao.trim() || null) : null,
    };
    // Com CRLV anexado, os dados extraídos do documento são imutáveis.
    if (crlvUrl) {
      delete updateData.marca_id;
      delete updateData.modelo_id;
      delete updateData.ano_fabricacao;
      delete updateData.ano_modelo;
      delete updateData.placa;
      delete updateData.chassi;
      delete updateData.renavam;
    }
    const { error } = await supabase.from('avaliacoes').update(updateData).eq('id', moto.id);
    setSavingMoto(false);
    if (error) {
      toast.error('Erro ao salvar dados da moto');
      console.error(error);
    } else {
      // estoque_motos deriva as specs da avaliação — nada a sincronizar aqui.
      // Update local state
      if (avaliacao) {
        Object.assign(avaliacao, updateData);
      }
      toast.success('Dados da moto atualizados!');
      setEditMotoOpen(false);
    }
  };

  const openEditCliente = () => {
    if (!at) return;
    setEditClienteOpen(true);
  };

  const formatCpfCnpj = (v: string) => {
    const d = v.replace(/\D/g, '').slice(0, 14);
    if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    return d.replace(/(\d{2})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1/$2').replace(/(\d{4})(\d{1,2})$/, '$1-$2');
  };
  const formatCep = (v: string) => {
    const d = v.replace(/\D/g, '').slice(0, 8);
    return d.length > 5 ? d.replace(/(\d{5})(\d)/, '$1-$2') : d;
  };

  const [vendedorNome, setVendedorNome] = useState<string | null>(null);
  const [avaliadorNome, setAvaliadorNome] = useState<string | null>(null);
  const [avaliadorId, setAvaliadorId] = useState<string>('');
  const [avaliadores, setAvaliadores] = useState<{ id: string; nome: string }[]>([]);

  useEffect(() => {
    (supabase as any)
      .from('user_roles')
      .select('user_id, nome')
      .eq('projeto_id', 'd007a2c2-7576-4a60-ba1b-c506a9c4fcac')
      .eq('ativo', true)
      .then(({ data }: { data: Array<{ user_id: string; nome: string | null }> | null }) => {
        const porId = new Map<string, string>();
        (data || []).forEach((r) => { if (r.user_id && !porId.has(r.user_id)) porId.set(r.user_id, r.nome || ''); });
        setAvaliadores(
          [...porId.entries()]
            .map(([id, nome]) => ({ id, nome: firstLastName(nome) }))
            .filter((v) => v.nome)
            .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
        );
      });
  }, []);

  const refreshHistory = async () => {
    if (!avaliacao) return;
    const atId = avaliacao.atendimento_id;
    const [{ data: histAval }, { data: histShowroom }, { data: histConsignacao }] = await Promise.all([
      supabase.from('status_history').select('*').in('entity_type', ['avaliacao', 'consulta', 'pos_compra']).eq('entity_id', avaliacao.id).order('created_at', { ascending: true }),
      supabase.from('status_history').select('*').in('entity_type', ['showroom', 'contrato']).eq('entity_id', atId).order('created_at', { ascending: true }),
      supabase.from('status_history').select('*').eq('entity_type', 'consignacao').eq('entity_id', avaliacao.id).order('created_at', { ascending: true }),
    ]);
    const merged = [...(histAval || []), ...(histShowroom || []), ...(histConsignacao || [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    // Alguns status (ex.: "dispensada") são registrados em dois entity_types ao
    // mesmo tempo (avaliação + showroom). Mostra só uma linha por movimentação.
    const semEspelho: typeof merged = [];
    for (const h of merged) {
      const espelho = semEspelho.some((k) =>
        k.status === h.status &&
        k.changed_by === h.changed_by &&
        k.entity_type !== h.entity_type &&
        Math.abs(new Date(k.created_at).getTime() - new Date(h.created_at).getTime()) < 15000,
      );
      if (!espelho) semEspelho.push(h);
    }
    setHistory(semEspelho);
  };

  // form fields (stored as masked strings)
  const [valorFipe, setValorFipe] = useState('');
  const [menorValor, setMenorValor] = useState('');
  const [maiorValor, setMaiorValor] = useState('');
  const [quantoPede, setQuantoPede] = useState('');
  const [quantoVende, setQuantoVende] = useState('');
  const [quantoVendeErrado, setQuantoVendeErrado] = useState('');
  const [avalConsig, setAvalConsig] = useState('');
  const [avalCompra, setAvalCompra] = useState('');
  const [prevCustosLoja, setPrevCustosLoja] = useState('');
  const [prevCustosCliente, setPrevCustosCliente] = useState('');
  const [valorQuitacao, setValorQuitacao] = useState('');
  // Banco / consórcio da quitação (obrigatório com quitação > 0) — fornecedor do
  // compromisso separado da quitação (2026-11-12).
  const [quitacaoInstituicaoId, setQuitacaoInstituicaoId] = useState('');
  const [valorTradeIn, setValorTradeIn] = useState('');
  // Trade-in (bônus da montadora) só existe em TROCA por moto 0km: o cliente
  // leva uma 0km do estoque (motos_interesse.estoque_tipo = '0km') — pedido do
  // usuário, 2026-10-19 (antes dependia só de a loja ser Ducati).
  const [trocaPor0km, setTrocaPor0km] = useState(false);
  const [motoInteresseTroca, setMotoInteresseTroca] = useState<string | null>(null);
  const [classificacao, setClassificacao] = useState('');
  const [obsAvaliador, setObsAvaliador] = useState('');
  const [valorFechamentoEdit, setValorFechamentoEdit] = useState('');
  const [precoAcaoEdit, setPrecoAcaoEdit] = useState('');
  const [precoTabelaEdit, setPrecoTabelaEdit] = useState('');
  const [estoqueId, setEstoqueId] = useState<string | null>(null);
  const [dispensadaMotivo, setDispensadaMotivo] = useState<string | null>(null);
  const [savingDispensada, setSavingDispensada] = useState(false);
  const [estoqueVendido, setEstoqueVendido] = useState(false);

  const loadAvaliacao = async () => {
    const { data: raw } = await supabase
      .from('avaliacoes')
      .select(`
        *, ${MARCA_MODELO_SELECT},
        atendimentos_motos!avaliacoes_atendimento_id_fkey(id, loja_id, empresa_id, loja_empresas:loja_id(loja), vendedor_id, interesse, tipo_atendimento, origem, temperatura, created_at, cliente_id, cliente:clientes_fornecedores(nome_razao_social, telefone, sexo, data_nascimento, cpf_cnpj, tipo_pessoa, email, clientes_fornecedores_enderecos(cep, logradouro, uf)))
      `)
      .eq('id', avaliacaoId)
      .single();
    const data = raw ? flattenMarcaModelo(raw as any) : raw;

    if (data) {
      const am = data.atendimentos_motos as any;
      setAvaliacao({ ...data, atendimento: { ...am, loja: am?.loja_empresas?.loja } });
      const clienteId = (data.atendimentos_motos as any)?.cliente_id;
      const pj = (((data.atendimentos_motos as any)?.cliente?.cpf_cnpj || '').replace(/\D/g, '').length > 11)
        || (data.atendimentos_motos as any)?.cliente?.tipo_pessoa === 'juridica';
      setClientePj(pj);
      if (clienteId) {
        const { data: cnhDoc } = await supabase.from('clientes_fornecedores_documentos').select('id, arquivo_url').eq('cliente_fornecedor_id', clienteId).eq('tipo_documento', pj ? 'cartao_cnpj' : 'cnh').maybeSingle();
        setCnhUrl(cnhDoc?.arquivo_url || null);
        setCnhDocId(cnhDoc?.id || null);
      } else {
        setCnhUrl(null);
        setCnhDocId(null);
      }
      setCrlvUrl(data.crlv_url || null);
      setAtpvUrl(data.atpv_url || null);
      setProcuracaoUrl(data.procuracao_url || null);
      setConsultaRealizada(!!data.consulta_realizada);
      setConsultaSolicitada(!!data.consulta_solicitada);
      setResultadoConsulta(data.resultado_consulta || null);
      setValorFipe(numberToCurrencyMask(data.valor_fipe));
      setMenorValor(numberToCurrencyMask(data.menor_valor));
      setMaiorValor(numberToCurrencyMask(data.maior_valor));
      setQuantoPede(numberToCurrencyMask(data.quanto_pede));
      setQuantoVende(numberToCurrencyMask(data.quanto_vende));
      setQuantoVendeErrado(numberToCurrencyMask(data.quanto_vende_errado));
      setAvalConsig(numberToCurrencyMask(data.avaliacao_consignacao));
      setAvalCompra(numberToCurrencyMask(data.avaliacao_compra));
      setPrevCustosLoja(numberToCurrencyMask(data.previsao_custos_loja));
      setValorQuitacao(numberToCurrencyMask((data as any).valor_quitacao));
      setQuitacaoInstituicaoId((data as any).quitacao_instituicao_id || '');
      setPrevCustosCliente(numberToCurrencyMask(data.previsao_custos_cliente));
      setValorTradeIn(numberToCurrencyMask((data as any).trade_in));
      setClassificacao((data as any).classificacao || '');
      setValorFechamentoEdit(numberToCurrencyMask(data.valor_fechamento));

      // Observação do avaliador: nota escrita no pop-up "Avaliação Comercial",
      // guardada na própria linha da avaliação (avaliacoes.observacao_avaliador).
      setObsAvaliador((data as any).observacao_avaliador || '');

      // Fetch estoque data if available
      if (data.id) {
        const { data: estoqueData } = await supabase.from('estoque_motos').select('id, preco_acao, status').eq('avaliacao_id', data.id).maybeSingle();
        if (estoqueData) {
          setEstoqueId(estoqueData.id);
          setPrecoAcaoEdit(numberToCurrencyMask(estoqueData.preco_acao));
          setPrecoTabelaEdit(numberToCurrencyMask((data as any).quanto_pede));
          setEstoqueVendido(estoqueData.status === 'vendido' || estoqueData.status === 'sinal');
        }
      }

      // Fetch vendedor name
      const vendedorId = (data.atendimentos_motos as any)?.vendedor_id;
      if (vendedorId) {
        const { data: vendedorData } = await (supabase as any).from('user_roles').select('nome').eq('user_id', vendedorId).eq('projeto_id', BPM_PROJETO_ID).maybeSingle();
        if (vendedorData?.nome) setVendedorNome(firstLastName(vendedorData.nome));
      }

      // Fetch avaliador name
      setAvaliadorId(data.avaliador_id || '');
      if (data.avaliador_id) {
        const { data: avaliadorData } = await (supabase as any).from('user_roles').select('nome').eq('user_id', data.avaliador_id).eq('projeto_id', BPM_PROJETO_ID).maybeSingle();
        if (avaliadorData?.nome) setAvaliadorNome(firstLastName(avaliadorData.nome));
      }

      const { data: fotosData } = await supabase.from('moto_fotos').select('*').eq('avaliacao_id', data.id);
      if (fotosData) setFotos(fotosData);

      // Fetch history: avaliacao + consulta (by avaliacao id) + showroom (by atendimento_id)
      const [{ data: histAval }, { data: histShowroom }, { data: histConsignacao }] = await Promise.all([
        supabase
          .from('status_history')
          .select('*')
          .in('entity_type', ['avaliacao', 'consulta', 'pos_compra'])
          .eq('entity_id', data.id)
          .order('created_at', { ascending: true }),
        supabase
          .from('status_history')
          .select('*')
          .in('entity_type', ['showroom', 'contrato'])
          .eq('entity_id', data.atendimento_id)
          .order('created_at', { ascending: true }),
        supabase
          .from('status_history')
          .select('*')
          .eq('entity_type', 'consignacao')
          .eq('entity_id', data.id)
          .order('created_at', { ascending: true }),
      ]);
      const merged = [...(histAval || []), ...(histShowroom || []), ...(histConsignacao || [])].sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
      setHistory(merged);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadAvaliacao();
  }, [avaliacaoId]);

  // Troca: moto(s) de interesse do cliente — "PLACA - MARCA MODELO" no card Dados
  // do Atendimento (0km sem placa mostra o chassi) — e se é troca por 0km, que
  // libera o campo Trade-in na avaliação.
  useEffect(() => {
    const atId = avaliacao?.atendimento?.id;
    if (!atId || avaliacao?.atendimento?.interesse !== 'trocar') { setTrocaPor0km(false); setMotoInteresseTroca(null); return; }
    let ativo = true;
    (async () => {
      // estoque_tipo ainda não está nos tipos gerados do Supabase.
      const { data } = await (supabase as any)
        .from('motos_interesse')
        .select(`id, estoque_moto_id, estoque_tipo, chassi, ${MARCA_MODELO_SELECT}`)
        .eq('atendimento_id', atId)
        .order('created_at');
      const mis = ((data as any[]) || []).map((m) => flattenMarcaModelo(m));
      const ids = mis
        .filter((m: any) => m.estoque_moto_id)
        .map((m: any) => ({ id: m.estoque_moto_id as string, tipo: (m.estoque_tipo === '0km' ? '0km' : 'seminova') as 'seminova' | '0km' }));
      const estoque = ids.length ? await fetchEstoqueUnificado({ ids }) : [];
      const porId = new Map(estoque.map((e: any) => [e.id, e]));
      const textos = mis.map((m: any) => {
        const e: any = m.estoque_moto_id ? porId.get(m.estoque_moto_id) : null;
        const ident = (e?.placa || '').replace(/-/g, '') || e?.chassi || m.chassi || '';
        const nome = [e?.marca || m.marca, e?.modelo || m.modelo].filter(Boolean).join(' ').toUpperCase();
        return [ident, nome].filter(Boolean).join(' - ');
      }).filter(Boolean);
      if (!ativo) return;
      setTrocaPor0km(mis.some((m: any) => m.estoque_tipo === '0km'));
      setMotoInteresseTroca(textos.length ? textos.join(' / ') : null);
    })();
    return () => { ativo = false; };
  }, [avaliacao?.atendimento?.id, avaliacao?.atendimento?.interesse]);

  // Realtime: atualizar quando valor_fechamento ou outros campos mudarem externamente
  useEffect(() => {
    const channel = supabase
      .channel(`avaliacao-${avaliacaoId}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'avaliacoes',
        filter: `id=eq.${avaliacaoId}`,
      }, (payload) => {
        const newData = payload.new as any;
        setAvaliacao((prev: any) => prev ? { ...prev, ...newData } : prev);
        setValorFechamentoEdit(numberToCurrencyMask(newData.valor_fechamento));
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [avaliacaoId]);

  const handleCurrencyChange = (setter: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setter(applyCurrencyMask(e.target.value));
  };

  const allFieldsFilled = () => {
    return [valorFipe, menorValor, maiorValor, quantoPede, quantoVende, quantoVendeErrado, avalConsig, avalCompra, prevCustosLoja, prevCustosCliente].every(v => v.trim() !== '') && classificacao !== '';
  };

  const handleSave = async () => {
    if (!allFieldsFilled()) {
      toast.error('Preencha todos os campos');
      return;
    }
    if (!nfeCompraEmitida && (parseCurrencyToNumber(valorQuitacao) ?? 0) > 0 && !quitacaoInstituicaoId) {
      toast.error('Selecione o banco / consórcio da quitação');
      return;
    }
    setSaving(true);
    // Situação lida do banco na hora de salvar: uma tela aberta há tempo (ainda "sem avaliar")
    // não pode desfazer a aquisição feita depois (2026-11-23).
    const { data: atualBanco } = await supabase.from('avaliacoes').select('situacao').eq('id', avaliacaoId).maybeSingle();
    const situacaoAtual: string | undefined = (atualBanco as any)?.situacao ?? avaliacao?.situacao;
    const updateData: any = {
      valor_fipe: parseCurrencyToNumber(valorFipe),
      menor_valor: parseCurrencyToNumber(menorValor),
      maior_valor: parseCurrencyToNumber(maiorValor),
      // "Preço de Tabela" (editável quando a moto já está no estoque) é o próprio quanto_pede.
      quanto_pede: (estoqueId && precoTabelaEdit.trim() !== '')
        ? parseCurrencyToNumber(precoTabelaEdit)
        : parseCurrencyToNumber(quantoPede),
      quanto_vende: parseCurrencyToNumber(quantoVende),
      quanto_vende_errado: parseCurrencyToNumber(quantoVendeErrado),
      avaliacao_consignacao: parseCurrencyToNumber(avalConsig),
      avaliacao_compra: parseCurrencyToNumber(avalCompra),
      previsao_custos_loja: parseCurrencyToNumber(prevCustosLoja),
      previsao_custos_cliente: parseCurrencyToNumber(prevCustosCliente),
      trade_in: parseCurrencyToNumber(valorTradeIn) || null,
      classificacao: classificacao || null,
      observacao_avaliador: obsAvaliador.trim() || null,
      // Na 1ª avaliação o avaliador é quem está salvando; na edição respeita a seleção.
      avaliador_id: (situacaoAtual !== 'sem_avaliar' && avaliadorId) ? avaliadorId : user!.id,
      situacao: situacaoAtual === 'sem_avaliar' ? 'em_aberto' : situacaoAtual ?? 'em_aberto',
      // Após a NF-e ou a aprovação da aquisição, "Valor de Quitação" e "Valor de Fechamento" ficam congelados (não são regravados).
      ...(!nfeCompraEmitida ? {
        valor_quitacao: parseCurrencyToNumber(valorQuitacao),
        quitacao_instituicao_id: (parseCurrencyToNumber(valorQuitacao) ?? 0) > 0 ? (quitacaoInstituicaoId || null) : null,
      } : {}),
      ...(!valorFechamentoTravado && (situacaoAtual === 'adquirida' || situacaoAtual === 'estoque') && valorFechamentoEdit.trim() !== '' ? { valor_fechamento: parseCurrencyToNumber(valorFechamentoEdit) } : {}),
    };

    const { error } = await supabase.from('avaliacoes').update(updateData).eq('id', avaliacaoId);

    if (error) {
      toast.error('Erro ao salvar avaliação');
    } else {
      // Atualizar preço ação e valor de fechamento (preco) no estoque se aplicável
      if (estoqueId && precoAcaoEdit.trim() !== '') {
        await supabase.from('estoque_motos').update({ preco_acao: parseCurrencyToNumber(precoAcaoEdit) }).eq('id', estoqueId);
      }
      // Registrar no histórico
      const isFirstEvaluation = situacaoAtual === 'sem_avaliar';
      if (avaliacao?.id) {
        await supabase.from('status_history').insert({
          entity_type: 'avaliacao',
          entity_id: avaliacao.id,
          status: isFirstEvaluation ? 'avaliada' : 'avaliacao_editada',
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
        } as any);
      }
      // Notificar o vendedor responsável
      const vendedorId = (avaliacao as any)?.atendimento?.vendedor_id || (avaliacao as any)?.atendimentos?.vendedor_id;
      const motoInfo = avaliacao;
      if (vendedorId && vendedorId !== user?.id) {
        await supabase.from('notifications').insert({
          user_id: vendedorId,
          title: 'Avaliação Finalizada',
          message: `A avaliação da moto ${motoInfo?.marca || ''} ${motoInfo?.modelo || ''} ${motoInfo?.placa ? `(${motoInfo.placa})` : ''} foi concluída. | Por: ${userName || user?.email || 'Usuário'}`,
          entity_id: avaliacao?.atendimento_id || (avaliacao as any)?.atendimento?.id,
          entity_type: 'avaliacao',
        });
      }
      // Quitação / banco mudou numa moto já adquirida: cria/atualiza o compromisso
      // separado da quitação (no nome do banco) e acerta o repasse.
      const quitAntes = Number((avaliacao as any)?.valor_quitacao ?? 0);
      const quitDepois = Number(updateData.valor_quitacao ?? quitAntes);
      const instAntes = (avaliacao as any)?.quitacao_instituicao_id ?? null;
      const instDepois = 'quitacao_instituicao_id' in updateData ? updateData.quitacao_instituicao_id : instAntes;
      if (avaliacao?.id && ['adquirida', 'estoque', 'oficina'].includes(String(situacaoAtual))
          && (Math.abs(quitAntes - quitDepois) > 0.005 || instAntes !== instDepois)) {
        supabase.functions.invoke('gerar-compromissos-proposta', { body: { acao: 'quitacao', avaliacao_id: avaliacao.id } })
          .then(({ error: e }) => { if (e) console.error('quitacao (avaliacao)', e); });
      }
      toast.success('Avaliação salva!');
      setShowEvalDialog(false);
      setAvaliacao((prev: any) => ({ ...prev, ...updateData }));
      refreshHistory();
    }
    setSaving(false);
  };

  const [tipoAquisicaoPopup, setTipoAquisicaoPopup] = useState(false);
  const [valorFechamentoAquisicao, setValorFechamentoAquisicao] = useState('');
  const [valorQuitacaoAquisicao, setValorQuitacaoAquisicao] = useState('');
  const [quitacaoInstituicaoAquisicao, setQuitacaoInstituicaoAquisicao] = useState('');
  const [tipoSelecionado, setTipoSelecionado] = useState<string | null>(null);
  const [savingAquisicao, setSavingAquisicao] = useState(false);
  const [obsMotaAquisicao, setObsMotaAquisicao] = useState('');
  const [aquisManual, setAquisManual] = useState('');
  const [aquisChaveReserva, setAquisChaveReserva] = useState('');
  const [aquisRevisaoVencida, setAquisRevisaoVencida] = useState('');
  const [aquisAcessorios, setAquisAcessorios] = useState('');
  const [aquisAcessoriosDescricao, setAquisAcessoriosDescricao] = useState('');
  const [isConvertendo, setIsConvertendo] = useState(false);
  const handleStatusChange = async (newStatus: SituacaoAvaliacao, tipoAquisicao?: string, valorFechamento?: number, observacoes?: string) => {
    const updateData: any = { situacao: newStatus };
    if (tipoAquisicao) updateData.tipo_aquisicao = tipoAquisicao;
    if (valorFechamento && valorFechamento > 0) updateData.valor_fechamento = valorFechamento;
    // Aquisição como própria entra na fila de aprovação do Pós-Compra — exceto troca
    // (moto como parte de pagamento), que não passa por aprovação e já entra aprovada.
    if (newStatus === 'adquirida' && isTipoPropria(tipoAquisicao) && tipoAquisicao !== 'convertida') {
      const ehTroca = (avaliacao as any)?.atendimento?.interesse === 'trocar';
      updateData.aprovacao_status = ehTroca ? 'aprovada' : 'aguardando';
    }
   const { error } = await supabase.from('avaliacoes').update(updateData).eq('id', avaliacaoId);
    if (error) {
      toast.error('Erro ao alterar status');
    } else {
      const label = SITUACOES_AVALIACAO.find(s => s.value === newStatus)?.label;
      toast.success(`Status alterado para ${label}`);
      setAvaliacao((prev: any) => ({ ...prev, situacao: newStatus }));

      // Registrar no histórico
      if (avaliacao?.id) {
        const historyObs = observacoes?.trim() || null;
        await supabase.from('status_history').insert({
          entity_type: 'avaliacao',
          entity_id: avaliacao.id,
          status: newStatus,
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: historyObs,
        } as any);
      }
      refreshHistory();

      // Sync: dispensada em avaliação → dispensada no showroom + registrar histórico
      if (newStatus === 'dispensada' && avaliacao?.atendimento_id) {
        await supabase.from('atendimentos_motos').update({ situacao: 'dispensada' }).eq('id', avaliacao.atendimento_id);
        await supabase.from('status_history').insert({
          entity_type: 'showroom',
          entity_id: avaliacao.atendimento_id,
          status: 'dispensada',
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: observacoes || null,
        } as any);
      }

      // Sync: reabrir em avaliação (dispensada → em aberto) → reabrir no showroom
      if (newStatus === 'em_aberto' && avaliacao?.atendimento_id) {
        const { data: atData } = await supabase.from('atendimentos_motos').select('situacao').eq('id', avaliacao.atendimento_id).maybeSingle();
        if (atData?.situacao === 'dispensada') {
          await supabase.from('atendimentos_motos').update({ situacao: 'em_aberto' }).eq('id', avaliacao.atendimento_id);
          await supabase.from('status_history').insert({
            entity_type: 'showroom',
            entity_id: avaliacao.atendimento_id,
            status: 'em_aberto',
            changed_by: user?.id,
            changed_by_name: userName || user?.email || null,
            observacoes: observacoes || null,
          } as any);
        }
      }
    }
  };

  const confirmarAprovacao = async () => {
    if (!aprovacaoPopup || !avaliacao?.id) return;
    const motivo = aprovacaoPopup.motivo.trim();
    if (!motivo) { toast.error('Informe o motivo'); return; }
    if (aprovacaoPopup.modo === 'perdido') {
      if (!podeMarcarPerdido) { toast.error('Você não tem permissão para marcar como perdido'); return; }
    } else if (aprovacaoPopup.modo === 'desaprovar') {
      // Desaprovar: masters e gerentes (pedido do usuário, 2026-11-22).
      if (role !== 'master' && role !== 'gerente') { toast.error('Você não tem permissão para desaprovar'); return; }
    } else if (!podeAprovar(user?.id)) {
      toast.error('Você não tem permissão para aprovar/recusar');
      return;
    }
    // Desaprovar só trava na NF-e de PRODUÇÃO (homologação pode ser desfeita);
    // aprovar/recusar seguem travando em qualquer NF-e já emitida.
    if (aprovacaoPopup.modo === 'desaprovar') {
      if (nfeEmitidaProducao) { toast.error('Não é possível desaprovar depois da NF-e emitida em produção.'); return; }
      setSavingAprovacao(true);
      try {
        const { error } = await supabase.from('avaliacoes').update({
          aprovacao_status: 'aguardando',
          aprovacao_observacao: motivo,
          aprovado_por: user?.id,
          aprovado_em: new Date().toISOString(),
        } as any).eq('id', avaliacao.id);
        if (error) throw error;
        await supabase.from('status_history').insert({
          entity_type: 'pos_compra',
          entity_id: avaliacao.id,
          status: 'desaprovada',
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: motivo,
        } as any);
        setAvaliacao((prev: any) => ({ ...prev, aprovacao_status: 'aguardando', aprovacao_observacao: motivo }));
        toast.success('Aprovação desfeita — voltou para aguardando aprovação');
        setAprovacaoPopup(null);
        refreshHistory();
      } catch (e) {
        console.error(e);
        toast.error('Erro ao registrar a decisão');
      } finally {
        setSavingAprovacao(false);
      }
      return;
    }
    if (aprovacaoPopup.modo === 'perdido') {
      // Disponível em qualquer etapa até a NF-e de compra sair em PRODUÇÃO —
      // diferente do gate de "recusar" (que trava em qualquer NF-e, mesmo de
      // homologação), aqui só a autorização real em produção fecha a porta.
      if (nfeEmitidaProducao) { toast.error('Não é possível marcar como perdido após a NF-e emitida em produção.'); return; }
      setSavingAprovacao(true);
      try {
        if (avaliacao.atendimento_id) {
          await marcarAtendimentoPerdido({ atendimentoId: avaliacao.atendimento_id, motivo, user, userName });
        } else {
          // Avaliação sem atendimento (caso raro) — marca só ela, sem cascata.
          await supabase.from('avaliacoes').update({ situacao: 'perdido' } as any).eq('id', avaliacao.id);
        }
        toast.success('Avaliação marcada como perdida');
        setAprovacaoPopup(null);
        onClose();
      } catch (e) {
        console.error(e);
        toast.error('Erro ao marcar como perdido');
      } finally {
        setSavingAprovacao(false);
      }
      return;
    }
    if (nfeCompraEmitida) { toast.error('Não é possível recusar após a emissão da NF-e.'); return; }
    setSavingAprovacao(true);
    try {
      if (aprovacaoPopup.modo === 'aprovar') {
        const { error } = await supabase.from('avaliacoes').update({
          aprovacao_status: 'aprovada',
          aprovacao_observacao: motivo,
          aprovado_por: user?.id,
          aprovado_em: new Date().toISOString(),
          // Pós-compra inicia já na coluna "Aprovada" e segue o fluxo a partir daí.
          pos_compra_status: 'aprovada',
        } as any).eq('id', avaliacao.id);
        if (error) throw error;
        await supabase.from('status_history').insert({
          entity_type: 'pos_compra',
          entity_id: avaliacao.id,
          status: 'aprovada',
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: motivo,
        } as any);
        setAvaliacao((prev: any) => ({ ...prev, aprovacao_status: 'aprovada', aprovacao_observacao: motivo }));
        toast.success('Aquisição aprovada');
        setAprovacaoPopup(null);
        refreshHistory();
      } else {
        const { error } = await supabase.from('avaliacoes').update({
          aprovacao_status: 'recusada',
          aprovacao_observacao: motivo,
          aprovado_por: user?.id,
          aprovado_em: new Date().toISOString(),
        } as any).eq('id', avaliacao.id);
        if (error) throw error;
        await supabase.from('status_history').insert({
          entity_type: 'pos_compra',
          entity_id: avaliacao.id,
          status: 'recusada',
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: motivo,
        } as any);
        if (avaliacao.atendimento_id) {
          await marcarAtendimentoPerdido({ atendimentoId: avaliacao.atendimento_id, motivo, user, userName });
        }
        toast.success('Aquisição recusada — atendimento marcado como perdido');
        setAprovacaoPopup(null);
        onClose();
      }
    } catch (e) {
      console.error(e);
      toast.error('Erro ao registrar a decisão');
    } finally {
      setSavingAprovacao(false);
    }
  };

  const confirmarPerdidoRetirada = async () => {
    if (!avaliacao?.id || !avaliacao?.atendimento_id) return;
    const motivo = motivoPerdidoRetirada.trim();
    if (!motivo) { toast.error('Informe o motivo'); return; }
    setSavingPerdidoRetirada(true);
    try {
      await marcarAquisicaoRetirada({
        avaliacaoId: avaliacao.id,
        atendimentoId: avaliacao.atendimento_id,
        processoTable: context === 'consignacao' ? 'consignacao_processos' : 'pos_compra_processos',
        statusField: context === 'consignacao' ? 'consignacao_status' : 'pos_compra_status',
        motivo, user, userName,
      });
      toast.success('Marcado como perdido — moto retirada.');
      setPerdidoRetiradaOpen(false);
      onClose();
    } catch (e) {
      console.error(e);
      toast.error('Erro ao marcar como perdido');
    } finally {
      setSavingPerdidoRetirada(false);
    }
  };

  const handleSaveAquisicao = async () => {
    if (!tipoSelecionado) {
      toast.error('Selecione o tipo de aquisição');
      return;
    }
    if (tipoSelecionado === 'consignada' && !permiteConsignar) {
      toast.error('Esta empresa não recebe moto em consignação.');
      return;
    }
    // Para tipos que não são consignada, exigir CNH, CRLV e consulta realizada
    // (ATPV e Procuração são opcionais — anexo disponível, não bloqueia a aquisição).
    if (tipoSelecionado !== 'consignada') {
      const faltando = [
        !cnhUrl && docIdentLabel,
        !crlvUrl && 'CRLV',
      ].filter(Boolean);
      if (faltando.length > 0) {
        toast.error(`Anexe ${faltando.join(', ')} antes de adquirir como ${getTipoAquisicaoLabel(tipoSelecionado) || tipoSelecionado}`);
        return;
      }
      if (!consultaRealizada) {
        toast.error('A consulta precisa ser realizada antes de adquirir como ' + (getTipoAquisicaoLabel(tipoSelecionado) || tipoSelecionado));
        return;
      }
    }
    const valor = parseCurrencyToNumber(valorFechamentoAquisicao);
    const quitacao = parseCurrencyToNumber(valorQuitacaoAquisicao);
    // Fechamento e Quitação obrigatórios na aquisição — 0 é aceito.
    if (valor === null || valorFechamentoAquisicao.trim() === '') {
      toast.error('Informe o valor de fechamento (pode ser 0)');
      return;
    }
    if (quitacao === null || valorQuitacaoAquisicao.trim() === '') {
      toast.error('Informe o valor de quitação (pode ser 0)');
      return;
    }
    if (quitacao > 0 && !quitacaoInstituicaoAquisicao) {
      toast.error('Selecione o banco / consórcio da quitação');
      return;
    }
    setSavingAquisicao(true);
    // Salvar dados da moto (observações + manual/chave/revisão + valores)
    if (avaliacao?.id) {
      const motoUpdate: any = { valor_fechamento: valor, valor_quitacao: quitacao, quitacao_instituicao_id: quitacao > 0 ? quitacaoInstituicaoAquisicao : null };
      if (obsMotaAquisicao.trim()) motoUpdate.observacoes = obsMotaAquisicao.trim().toUpperCase();
      if (aquisManual) motoUpdate.tem_manual = aquisManual === 'sim';
      if (aquisChaveReserva) motoUpdate.tem_chave_reserva = aquisChaveReserva === 'sim';
      if (aquisRevisaoVencida) motoUpdate.manutencao_vencida = aquisRevisaoVencida === 'sim';
      if (aquisAcessorios) {
        motoUpdate.tem_acessorios = aquisAcessorios === 'sim';
        motoUpdate.acessorios_descricao = aquisAcessorios === 'sim' ? (aquisAcessoriosDescricao.trim() || null) : null;
      }
      await supabase.from('avaliacoes').update(motoUpdate).eq('id', avaliacao.id);
    }
    await handleStatusChange('adquirida', tipoSelecionado, valor && valor > 0 ? valor : undefined, obsMotaAquisicao.trim().toUpperCase() || undefined);
    setSavingAquisicao(false);
    setTipoAquisicaoPopup(false);
    setValorFechamentoAquisicao('');
    setValorQuitacaoAquisicao('');
    setTipoSelecionado(null);
    setObsMotaAquisicao('');
    setIsConvertendo(false);
  };

  const handleSaveConversao = async () => {
    if (nfeCompraEmitida) {
      toast.error('Não é possível converter após a emissão da NF-e.');
      return;
    }
    if (!tipoSelecionado) {
      toast.error('Selecione o tipo de aquisição');
      return;
    }
    const valor = parseCurrencyToNumber(valorFechamentoAquisicao);
    if (!valor || valor <= 0) {
      toast.error('Informe o valor de fechamento');
      return;
    }

    const currentTipo = avaliacao?.tipo_aquisicao;
    // consignada → convertida; any propria-like → consignada
    const newTipo = isTipoConsignada(currentTipo) ? 'convertida' : 'consignada';

    if (newTipo === 'consignada' && !permiteConsignar) {
      toast.error('Esta empresa não recebe moto em consignação.');
      return;
    }

    // Converter para própria (convertida) exige a mesma documentação de uma aquisição própria
    // (CNH + CRLV + consulta; ATPV e Procuração são opcionais).
    if (newTipo === 'convertida') {
      const faltando = [
        !cnhUrl && docIdentLabel,
        !crlvUrl && 'CRLV',
      ].filter(Boolean);
      if (faltando.length > 0) {
        toast.error(`Anexe ${faltando.join(', ')} antes de converter para própria`);
        return;
      }
      if (!consultaRealizada) {
        toast.error('A consulta precisa ser realizada antes de converter para própria');
        return;
      }
    }

    setSavingAquisicao(true);

    if (avaliacao?.id) {
      const motoUpdate: any = {};
      if (obsMotaAquisicao.trim()) motoUpdate.observacoes = obsMotaAquisicao.trim().toUpperCase();
      if (aquisManual) motoUpdate.tem_manual = aquisManual === 'sim';
      if (aquisChaveReserva) motoUpdate.tem_chave_reserva = aquisChaveReserva === 'sim';
      if (aquisRevisaoVencida) motoUpdate.manutencao_vencida = aquisRevisaoVencida === 'sim';
      if (aquisAcessorios) {
        motoUpdate.tem_acessorios = aquisAcessorios === 'sim';
        motoUpdate.acessorios_descricao = aquisAcessorios === 'sim' ? (aquisAcessoriosDescricao.trim() || null) : null;
      }
      if (Object.keys(motoUpdate).length > 0) {
        await supabase.from('avaliacoes').update(motoUpdate).eq('id', avaliacao.id);
      }
    }

    const { error } = await supabase.from('avaliacoes').update({
      tipo_aquisicao: newTipo,
      valor_fechamento: valor,
    }).eq('id', avaliacaoId);

    if (error) {
      toast.error('Erro ao converter aquisição');
    } else {
      const tipoLabel = getTipoAquisicaoLabel(newTipo) || newTipo;
      const fromLabel = getTipoAquisicaoLabel(currentTipo) || currentTipo;
      if (avaliacao?.id) {
        await supabase.from('status_history').insert({
          entity_type: 'avaliacao',
          entity_id: avaliacao.id,
          status: tipoLabel,
          changed_by: user?.id,
          changed_by_name: userName || user?.email || null,
          observacoes: `Conversão de ${fromLabel} para ${tipoLabel}`,
        } as any);
      }
      toast.success(`Moto convertida para ${tipoLabel}!`);
      setAvaliacao((prev: any) => ({ ...prev, tipo_aquisicao: newTipo, valor_fechamento: valor }));
      refreshHistory();
    }
    
    setSavingAquisicao(false);
    setTipoAquisicaoPopup(false);
    setValorFechamentoAquisicao('');
    setTipoSelecionado(null);
    setObsMotaAquisicao('');
    setIsConvertendo(false);
  };

  // Barra de etapas da compra: abre a Proposta ou o Processo uma vez, ao carregar.
  const acaoInicialFeita = React.useRef(false);
  useEffect(() => {
    if (!acaoInicial || loading || !avaliacao || acaoInicialFeita.current) return;
    acaoInicialFeita.current = true;
    const consig = isTipoConsignada(avaliacao.tipo_aquisicao);
    if (acaoInicial === 'contrato') {
      if (consig) setContratoConsignacaoOpen(true); else setContratoCompraOpen(true);
    } else if (context === 'consignacao') setProcessoConsignacaoOpen(true);
    else if (context === 'pos_compra') setProcessoPosCompraOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [acaoInicial, loading, avaliacao]);

  if (loading) {
    return <DetailSkeleton onClose={onClose} cards={6} />;
  }

  // Contratos abrem como página (não como pop-up).
  // O mesmo componente, em modo 'nfe', serve para revisar e emitir a NF-e.
  if ((contratoCompraOpen || nfeCompraOpen) && avaliacao) {
    return (
      <ContratoCompraDialog
        open
        avaliacao={avaliacao}
        modo={nfeCompraOpen ? 'nfe' : 'contrato'}
        onOpenChange={() => { setContratoCompraOpen(false); setNfeCompraOpen(false); refreshHistory(); loadAvaliacao(); recarregarNfe(); }}
      />
    );
  }
  if (contratoVendaCtx) {
    return (
      <ContratoDialog
        open
        modo="contrato"
        atendimento={contratoVendaCtx.atendimento}
        motosInteresse={contratoVendaCtx.motosInteresse}
        motosAvaliacao={contratoVendaCtx.motosAvaliacao}
        estoqueData={contratoVendaCtx.estoqueData}
        avaliacoes={contratoVendaCtx.avaliacoes}
        onOpenChange={(v: boolean) => { if (!v) { setContratoVendaCtx(null); refreshHistory(); loadAvaliacao(); } }}
        onSaved={() => { setContratoVendaCtx(null); refreshHistory(); loadAvaliacao(); }}
      />
    );
  }
  if ((contratoConsignacaoOpen || nfeConsignacaoOpen) && avaliacao) {
    return (
      <ContratoConsignacaoDialog
        open
        avaliacao={avaliacao}
        modo={nfeConsignacaoOpen ? 'nfe' : 'contrato'}
        onOpenChange={() => { setContratoConsignacaoOpen(false); setNfeConsignacaoOpen(false); refreshHistory(); loadAvaliacao(); recarregarNfe(); }}
      />
    );
  }

  const moto = avaliacao;
  const at = avaliacao?.atendimento;
  const podeTradeIn = at?.interesse === 'trocar' && (trocaPor0km || (avaliacao as any)?.trade_in != null);
  const sit = SITUACOES_AVALIACAO.find(s => s.value === avaliacao?.situacao);
  const interesse = at?.interesse;

  const hasEvaluation = !!(avaliacao?.valor_fipe || avaliacao?.avaliacao_compra || avaliacao?.avaliacao_consignacao || avaliacao?.quanto_pede);
  const contratoGerado = history.some((h: any) => h.status === 'contrato_compra_gerado');
  const nfeCompraEmitida = nfeEmitida;

  // Empresa do atendimento faz consignação? (FAG e afins só vendem moto nova)
  const permiteConsignar = empresaConsignaMoto((avaliacao as any)?.atendimento?.empresa_id);

  // Com CRLV anexado: marca, modelo, anos e placa da moto ficam travados.
  const crlvBloqueado = !!crlvUrl;

  // Troca no pós-compra: moto que entra como parte de pagamento não passa por aprovação
  // (vai direto pra 'aprovada') e o "Contrato" é o de venda do atendimento.
  const ehTrocaPosCompra = context === 'pos_compra' && (avaliacao as any)?.atendimento?.interesse === 'trocar';
  // Etapa de aprovação (só no contexto de Pós-Compra, para motos próprias — exceto troca)
  const apSt: string | null = avaliacao?.aprovacao_status ?? null;
  // Convertida (consignação que virou compra) também não passa por aprovação (2026-10-14).
  const precisaAprovacao = context === 'pos_compra' && isTipoPropria(avaliacao?.tipo_aquisicao) && avaliacao?.tipo_aquisicao !== 'convertida' && !ehTrocaPosCompra;
  const aguardandoAprovacao = precisaAprovacao && apSt !== 'aprovada' && apSt !== 'recusada';
  const aprovado = precisaAprovacao && apSt === 'aprovada';
  // Valor de Fechamento congela após a aquisição ser aprovada (troca já nasce aprovada
  // junto com a venda) ou após a NF-e de compra emitida — o que ocorrer primeiro.
  // Consignação é exceção: só trava com a NF-e de venda dessa moto em produção.
  const valorFechamentoTravado = ehConsignadaLock
    ? nfeVendaConsignacao.emitida
    : (nfeCompraEmitida || apSt === 'aprovada');
  // Remoção de documento travada: aquisição aprovada (inclui troca auto-aprovada
  // junto com a venda) OU NF-e em produção. Anexar documento ausente segue liberado.
  const docRemocaoTravada = apSt === 'aprovada' || nfeEmitidaProducao;
  const souAprovador = podeAprovar(user?.id);
  // "Marcar como perdido" é uma ação operacional (desistência do negócio), não
  // uma decisão financeira de compra — não precisa ficar restrita ao mesmo
  // usuário único que aprova/recusa aquisições. Qualquer gerente/master que
  // acessa o Pós-Compra pode usar.
  const podeMarcarPerdido = role === 'master' || role === 'gerente' || role === 'avaliador';
  // "Perdido" (abaixo do histórico) cobre consignação e própria-por-troca —
  // os dois cenários de `ehProcesso` que não passam por aprovação. Some depois
  // da avaliação já perdida/dispensada ou da NF de entrada emitida.
  const podeMarcarPerdidoRetirada = ehProcesso && !precisaAprovacao
    && avaliacao?.situacao !== 'perdido' && avaliacao?.situacao !== 'dispensada' && !nfeCompraEmitida;
  // Pedido do usuário, 2026-09-29: própria-sem-troca em pós-compra (fluxo de
  // aprovação) também usa o mesmo botão "Perdido" abaixo do histórico, não um
  // botão separado no topo — disponível em qualquer etapa (aguardando ou já
  // aprovada) até a NF-e de compra sair em PRODUÇÃO. Continua chamando
  // marcarAtendimentoPerdido (via aprovacaoPopup), não a cascata de retirada
  // de estoque: nessa etapa a moto ainda não passou pela Preparação/Liberação,
  // então não há linha em estoque_motos pra retirar.
  const podeMarcarPerdidoAprovacao = precisaAprovacao && podeMarcarPerdido
    && avaliacao?.situacao !== 'perdido' && avaliacao?.situacao !== 'dispensada' && !nfeEmitidaProducao;
  // Após aprovação (ou emissão da NF-e): nada pode ser editado nem arquivo removido.
  const travado = aprovado || nfeCompraEmitida;
  // Exceção: mesmo após a NF-e, os valores da avaliação comercial continuam editáveis
  // (só "Valor de Quitação" e "Valor de Fechamento" ficam bloqueados — ver diálogo abaixo).
  const podeEditarAvaliacao = !travado || nfeCompraEmitida;
  // Botões de contrato / processo / financeiro liberados: consignação sempre;
  // pós-compra só após aprovar — exceto troca e convertida (consignação que
  // virou compra), que não passam por aprovação e liberam direto. Sem a
  // convertida aqui, os botões Processo/Proposta sumiam (achado OVQ9B54,
  // 2026-10-14, efeito do #315).
  const ehConvertidaPosCompra = context === 'pos_compra' && avaliacao?.tipo_aquisicao === 'convertida';
  const liberadoProcesso = context === 'consignacao' || aprovado || ehTrocaPosCompra || ehConvertidaPosCompra;

  const abrirContratoVenda = async () => {
    const atId = (avaliacao as any)?.atendimento?.id;
    if (!atId) return;
    setAbrindoContratoVenda(true);
    try {
      const [{ data: atFull }, { data: misRaw }, { data: avsRaw }] = await Promise.all([
        supabase.from('atendimentos_motos')
          .select(`*, loja_empresas:loja_id(loja), cliente:clientes_fornecedores(*, clientes_fornecedores_enderecos(*))`)
          .eq('id', atId).maybeSingle(),
        supabase.from('motos_interesse').select(`*, ${MARCA_MODELO_SELECT}`).eq('atendimento_id', atId),
        // Troca pode ter várias motos do cliente: o contrato precisa de todas (abatimento = soma).
        supabase.from('avaliacoes').select(`*, ${MARCA_MODELO_SELECT}`).eq('atendimento_id', atId).order('created_at', { ascending: true }),
      ]);
      const outrasAvs = ((avsRaw as any[]) || []).map((a) => flattenMarcaModelo(a)).filter((a: any) => a.id !== (avaliacao as any).id);
      const motosAv = [avaliacao, ...outrasAvs].sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
      const mis = ((misRaw as any[]) || []).map((m) => flattenMarcaModelo(m));
      const ids = mis
        .filter((m: any) => m.origem === 'estoque' && m.estoque_moto_id)
        .map((m: any) => ({ id: m.estoque_moto_id as string, tipo: (m.estoque_tipo === '0km' ? '0km' : 'seminova') as 'seminova' | '0km' }));
      const lista = ids.length ? await fetchEstoqueUnificado({ ids }) : [];
      const estoqueData: Record<string, any> = {};
      for (const e of lista) estoqueData[e.id] = e;
      setContratoVendaCtx({
        atendimento: { ...(atFull as any), loja: (atFull as any)?.loja_empresas?.loja },
        motosInteresse: mis,
        motosAvaliacao: motosAv,
        estoqueData,
        avaliacoes: Object.fromEntries(motosAv.map((a: any) => [a.id, a])),
      });
    } catch (e) {
      toast.error('Não foi possível abrir o contrato de venda.');
    } finally {
      setAbrindoContratoVenda(false);
    }
  };

  const whatsappUrl = (() => {
    if (!at?.cliente?.telefone) return '';
    const digits = at.cliente.telefone.replace(/\D/g, '');
    const number = digits.startsWith('55') ? digits : `55${digits}`;
    return `https://wa.me/${number}`;
  })();

  const handleCnhUploaded = async (url: string) => {
    if (!at?.cliente_id) return;
    const prevUrl = cnhUrl;
    const docId = await upsertCnhDoc(at.cliente_id, url, docIdentificacaoTipo(clientePj));
    setCnhDocId(docId);
    setCnhUrl(url);

    const { aceita, resultado } = await processarCnhAnexada({
      clienteId: at.cliente_id,
      url,
      ehPessoaJuridica: clientePj,
      bucketPath: `docs/${at.cliente_id}/${docIdentificacaoBucket(clientePj)}`,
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
    if (aceita && resultado?.extraido && at?.cliente) {
      if (resultado.nome) (at.cliente as any).nome_razao_social = resultado.nome;
      if (resultado.atualizou_cpf && resultado.cpf) (at.cliente as any).cpf_cnpj = resultado.cpf;
      if (resultado.atualizou_rg && resultado.rg) (at.cliente as any).rg = resultado.rg;
      if (resultado.data_nascimento) (at.cliente as any).data_nascimento = resultado.data_nascimento;
      setAvaliacao((prev: any) => (prev ? { ...prev } : prev));
    }
  };

  const handleCnhRemoved = async () => {
    if (cnhDocId) {
      await supabase.from('clientes_fornecedores_documentos').delete().eq('id', cnhDocId);
      setCnhDocId(null);
    }
    setCnhUrl(null);
  };

  const solicitarConsulta = async () => {
    if (!moto?.id) return;
    setSolicitandoConsulta(true);
    await supabase.from('avaliacoes').update({
      consulta_solicitada: true,
      consulta_realizada: false,
      resultado_consulta: null,
    } as any).eq('id', moto.id);
    await supabase.from('status_history').insert({
      entity_type: 'consulta',
      entity_id: moto.id,
      status: 'consulta_solicitada',
      changed_by: user?.id,
      changed_by_name: userName || user?.email || null,
    });
    setConsultaSolicitada(true);
    setConsultaRealizada(false);
    refreshHistory();
    await supabase.rpc('notify_consulta', {
      _title: 'Consulta Solicitada',
      _message: `${moto?.marca} ${moto?.modelo}${moto?.placa ? ` (${moto.placa})` : ''} | Por: ${userName || user?.email || 'Usuário'}`,
      _entity_id: moto.id,
      _entity_type: 'consulta',
    });
    setSolicitandoConsulta(false);
    setShowResultadoConsulta(false);
    toast.success('Consulta solicitada com sucesso!');
  };

  /** Retorna false quando o CRLV NÃO é da moto (o anexo deve ser desfeito). */
  const extrairDadosCrlv = async (avaliacaoId: string, url: string): Promise<boolean> => {
    const toastId = toast.loading('Conferindo o CRLV e extraindo os dados da moto…');
    try {
      const { data, error } = await supabase.functions.invoke('extrair-dados-crlv', {
        body: { avaliacao_id: avaliacaoId, url, ocr_texto: await lerTextoDocumento(url) },
      });
      if (error || !data) {
        toast.warning('Não foi possível validar o CRLV automaticamente — confira os dados da moto manualmente.', { id: toastId });
        return true;
      }
      if (data.match === false) {
        toast.error(data.motivo || 'O CRLV não é da mesma moto. Anexo removido.', { id: toastId });
        return false;
      }
      if (!data.extraido) {
        console.warn('extrair-dados-crlv não extraiu:', data?.motivo || data);
        toast.warning('Não foi possível validar o CRLV automaticamente — confira os dados da moto manualmente.', { id: toastId, description: data?.motivo || undefined });
        return true;
      }
      const campos: Record<string, string> = {};
      if (data.ano_fabricacao) campos.ano_fabricacao = data.ano_fabricacao;
      if (data.ano_modelo) campos.ano_modelo = data.ano_modelo;
      if (data.placa) campos.placa = data.placa;
      if (data.chassi) campos.chassi = data.chassi;
      if (data.renavam) campos.renavam = data.renavam;
      if (data.numero_crv) campos.numero_crv = data.numero_crv;
      if (Object.keys(campos).length > 0) {
        setAvaliacao((prev: any) => (prev ? { ...prev, ...campos } : prev));
      }
      toast.success('CRLV conferido', { id: toastId });
      if (Array.isArray(data.divergencias) && data.divergencias.length) {
        toast.warning(`CRLV: ${data.divergencias.join('; ')}. Ajuste manualmente se necessário.`);
      }
      return true;
    } catch {
      toast.warning('Não foi possível validar o CRLV automaticamente — confira os dados da moto manualmente.', { id: toastId });
      return true;
    }
  };

  const InfoItem = ({ label, value, valueClassName }: { label: string; value: string | null | undefined; valueClassName?: string }) => (
    value ? (
      <div className="flex flex-col gap-0.5">
        <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">{label}</span>
        <span className={`text-sm font-semibold ${valueClassName || ''}`}>{value}</span>
      </div>
    ) : null
  );

  const getInteresseLabel = (int: string) => {
    switch (int) {
      case 'comprar': return 'Comprar';
      case 'vender': return 'Vender';
      case 'trocar': return 'Trocar';
      default: return int;
    }
  };

  // Status buttons config - filter out current status
  // "Adquirida" not available if interesse is "trocar"
  // No contexto de processo (pós-compra/consignação) não há ações de status de avaliação.
  const statusButtons = ehProcesso ? [] : [
    { value: 'em_aberto' as SituacaoAvaliacao, label: 'Em Aberto', icon: <Clock className="h-4 w-4" />, color: '#2EC5FF' },
    { value: 'adquirida' as SituacaoAvaliacao, label: 'Adquirida', icon: <CheckCircle className="h-4 w-4" />, color: '#169d53' },
    { value: 'dispensada' as SituacaoAvaliacao, label: 'Dispensada', icon: <XCircle className="h-4 w-4" />, color: '#FF3B30' },
  ]
    .filter(b => b.value !== avaliacao?.situacao)
    .filter(b => !(b.value === 'adquirida' && interesse === 'trocar'))
    .filter(b => !(b.value === 'adquirida' && !hasEvaluation))
    .filter(b => !(b.value === 'adquirida' && !hasEvaluation))
    .filter(b => !(b.value === 'adquirida' && (avaliacao?.situacao === 'adquirida' || avaliacao?.situacao === 'estoque')))
    .filter(b => !(b.value === 'em_aberto' && avaliacao?.situacao !== 'dispensada'))
    .filter(b => !(b.value === 'dispensada' && avaliacao?.situacao === 'estoque'));


  // Entrada RENAVE abre como página própria (substitui todo o conteúdo
  // daqui, inclusive fechando o pop-up do Processo por trás) — igual ao
  // ATPV-e do pós-venda. Fica fora do PosCompraProcessoDialog de propósito:
  // se ficasse dentro, herdaria o modal/backdrop do próprio Processo.
  if (context === 'pos_compra' && renaveEntradaOpen) {
    return (
      <RenaveEntradaUsadoDialog
        open
        onOpenChange={setRenaveEntradaOpen}
        avaliacaoId={avaliacaoId}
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
              <h1 className="text-lg sm:text-xl font-bold truncate">{formatNomeCliente(at?.cliente?.nome_razao_social, at?.cliente?.tipo_pessoa, at?.cliente?.cpf_cnpj)}</h1>
              {sit && <Badge className={`${sit.color} text-[10px] shrink-0`}>{sit.label}</Badge>}
              {avaliacao?.tipo_aquisicao && (
                <Badge variant="outline" className={`text-[10px] shrink-0 ${getTipoAquisicaoBadgeClass(avaliacao.tipo_aquisicao)}`}>
                  {getTipoAquisicaoLabel(avaliacao.tipo_aquisicao)}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {avaliacao?.created_at && format(new Date(avaliacao.created_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            {/* Etapa de aprovação (Pós-Compra) */}
            {precisaAprovacao && souAprovador && apSt !== 'recusada' && apSt !== 'aprovada' && !nfeCompraEmitida && (
              <>
                {aguardandoAprovacao && (
                  <Button size="sm" onClick={() => setAprovacaoPopup({ modo: 'aprovar', motivo: '' })} className="gap-1.5 bg-green-600 hover:bg-green-700 text-white">
                    <ThumbsUp className="h-4 w-4" /> Aprovar
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setAprovacaoPopup({ modo: 'recusar', motivo: '' })} className="gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive">
                  <ThumbsDown className="h-4 w-4" /> Recusar
                </Button>
              </>
            )}
            {/* Desaprovar: só depois de já aprovada, e só até a NF-e sair em produção. */}
            {precisaAprovacao && (role === 'master' || role === 'gerente') && apSt === 'aprovada' && !nfeEmitidaProducao && (
              <Button size="sm" variant="outline" onClick={() => setAprovacaoPopup({ modo: 'desaprovar', motivo: '' })} className="gap-1.5 border-amber-500 text-amber-600 hover:bg-amber-500/10 hover:text-amber-600">
                <RotateCw className="h-4 w-4" /> Desaprovar
              </Button>
            )}
            {ehProcesso && aguardandoAprovacao && !souAprovador && (
              <Badge variant="outline" className="text-[10px] border-gray-400 text-gray-500 gap-1">
                <Clock className="h-3 w-3" /> Aguardando Aprovação
              </Badge>
            )}

            {/* Contrato / Processo (liberado após aprovar; consignação sempre) */}
            {ehProcesso ? (
              liberadoProcesso && (
                <>
                  {context === 'pos_compra' && mostraBotao('processo') && (
                    <Button size="sm" variant="outline" onClick={() => setProcessoPosCompraOpen(true)} className="gap-1.5">
                      <ClipboardList className="h-4 w-4" /> Processo
                    </Button>
                  )}
                  {context === 'consignacao' && mostraBotao('processo') && (
                    <Button size="sm" variant="outline" onClick={() => setProcessoConsignacaoOpen(true)} className="gap-1.5">
                      <ClipboardList className="h-4 w-4" /> Processo
                    </Button>
                  )}
                  {context === 'consignacao' && mostraBotao('proposta') && (
                    <Button size="sm" onClick={() => setContratoConsignacaoOpen(true)} className="gap-1.5">
                      <FileText className="h-4 w-4" /> Proposta
                    </Button>
                  )}
                  {context === 'pos_compra' && mostraBotao('proposta') && (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => (ehTrocaPosCompra ? abrirContratoVenda() : setContratoCompraOpen(true))}
                      disabled={abrindoContratoVenda}
                      className="gap-1.5"
                    >
                      <FileText className="h-4 w-4" /> {ehTrocaPosCompra ? 'Proposta de Venda' : 'Proposta'}
                    </Button>
                  )}
                </>
              )
            ) : (
              <>
                {mostraBotao('proposta') && (avaliacao?.situacao === 'adquirida' || avaliacao?.situacao === 'estoque') && avaliacao?.tipo_aquisicao === 'consignada' && (
                  <Button size="sm" onClick={() => setContratoConsignacaoOpen(true)} className="gap-1.5">
                    <FileText className="h-4 w-4" /> Proposta
                  </Button>
                )}
                {mostraBotao('proposta') && (avaliacao?.situacao === 'adquirida' || avaliacao?.situacao === 'estoque') && isTipoPropria(avaliacao?.tipo_aquisicao) && (
                  <Button
                    size="sm"
                    variant={contratoGerado ? 'default' : 'outline'}
                    onClick={() => setContratoCompraOpen(true)}
                    className="gap-1.5"
                  >
                    <FileText className="h-4 w-4" /> Proposta
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <Separator />

      {/* Na tela com barra de etapas a página inteira rola — sem cabeçalho congelado. */}
      <AreaRolagem className={rolagemNaPagina ? undefined : 'h-[calc(100dvh-9rem)] md:h-[calc(100dvh-8rem)]'}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-6 pr-3">
          {/* Dados do Cliente */}
          <Card className="flex flex-col">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <User className="h-4 w-4 text-primary" /> Dados do Cliente
                {!travado && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 ml-auto" onClick={openEditCliente} title="Editar dados do cliente">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </CardTitle>
              <Separator className="mt-2" />
            </CardHeader>
            <CardContent className="flex-1 flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-4">
                <InfoItem label="Nome" value={formatNomeCliente(at?.cliente?.nome_razao_social, at?.cliente?.tipo_pessoa, at?.cliente?.cpf_cnpj)} />
                <div>
                  <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Telefone</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold">{at?.cliente?.telefone ? formatPhone(at.cliente.telefone) : '-'}</span>
                    {at?.cliente?.telefone && (
                      <button
                        onClick={() => window.open(whatsappUrl, '_blank')}
                        className="text-green-600 hover:text-green-700 transition-colors"
                        title="Abrir WhatsApp"
                      >
                        <MessageCircle className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
                <InfoItem label="Sexo" value={rotuloSexo(at?.cliente?.sexo)} />
                <InfoItem label="Data de Nascimento" value={formatDataNascimento((at?.cliente as any)?.data_nascimento)} />
                <InfoItem label="UF" value={(at?.cliente as any)?.clientes_fornecedores_enderecos?.[0]?.uf} />
                {(at?.cliente as any)?.cpf_cnpj && <InfoItem label="CPF/CNPJ" value={formatCpfCnpj((at.cliente as any).cpf_cnpj)} />}
                {(at?.cliente as any)?.email && <InfoItem label="E-mail" value={(at.cliente as any).email} />}
                {(at?.cliente as any)?.clientes_fornecedores_enderecos?.[0]?.cep && <InfoItem label="CEP" value={formatCep((at.cliente as any).clientes_fornecedores_enderecos[0].cep)} />}
                {(at?.cliente as any)?.clientes_fornecedores_enderecos?.[0]?.logradouro && <InfoItem label="Endereço" value={(at.cliente as any).clientes_fornecedores_enderecos[0].logradouro} />}
              </div>
              {at?.cliente_id && (
                <>
                  <Separator className="mt-auto" />
                  <DocumentUpload
                    label={docIdentLabel}
                    className="w-fit min-w-[25%] self-start"
                    currentUrl={cnhUrl}
                    bucketPath={`docs/${at.cliente_id}/${docIdentificacaoBucket(clientePj)}`}
                    onUploaded={handleCnhUploaded}
                    onRemoved={handleCnhRemoved}
                    bloquearRemocao={docRemocaoTravada}
                    deferPreview
                  />
                </>
              )}
            </CardContent>
          </Card>

          {/* Dados do Atendimento */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Store className="h-4 w-4 text-primary" /> Dados do Atendimento
              </CardTitle>
              <Separator className="mt-2" />
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 gap-4">
                <InfoItem label="Vendedor" value={vendedorNome} valueClassName="text-primary" />
                <InfoItem label="Loja" value={at?.loja} />
                <InfoItem label="Tipo" value={at?.tipo_atendimento} />
                <InfoItem label="Interesse" value={at?.interesse ? getInteresseLabel(at.interesse) : null} />
                <InfoItem label="Origem" value={at?.origem} />
                <InfoItem label="Temperatura" value={at?.temperatura} />
                {at?.interesse === 'trocar' && (
                  <div className="col-span-2">
                    <InfoItem label="Moto de Interesse" value={motoInteresseTroca} />
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Dados da Moto */}
          <Card className="flex flex-col">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
                <Tag className="h-4 w-4 text-primary" /> Moto do Cliente
                {consultaSolicitada && !consultaRealizada && (
                  <Badge variant="secondary" className="text-xs bg-amber-500/15 text-amber-600 gap-1">
                    <Clock className="h-3 w-3" /> Consulta Solicitada
                  </Badge>
                )}
                {canEdit && !travado && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 ml-auto" onClick={openEditMoto} title="Editar dados da moto">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </CardTitle>
              <Separator className="mt-2" />
            </CardHeader>
            <CardContent className="flex-1 flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-4">
                <InfoItem label="Marca" value={moto?.marca} />
                <InfoItem label="Modelo" value={(moto?.modelo || '').toUpperCase()} />
                <InfoItem label="Ano Fabricação" value={moto?.ano_fabricacao} />
                <InfoItem label="Ano Modelo" value={moto?.ano_modelo} />
                <InfoItem label="Categoria" value={moto?.categoria} />
                <InfoItem label="Cor" value={moto?.cor} />
                <InfoItem label="Placa" value={moto?.placa?.replace(/-/g, '')} />
                <InfoItem label="KM" value={formatKm(moto?.km)} />
                {moto?.chassi && <InfoItem label="Chassi" value={moto.chassi} />}
                {moto?.renavam && <InfoItem label="RENAVAM" value={moto.renavam} />}
                {moto?.observacoes && (
                  <div className="col-span-2">
                    <InfoItem label="Observações" value={moto.observacoes} />
                  </div>
                )}
              </div>
              <MaintenanceBadges
                temManual={moto?.tem_manual}
                temChaveReserva={moto?.tem_chave_reserva}
                manutencaoVencida={moto?.manutencao_vencida}
                temAcessorios={moto?.tem_acessorios}
                acessoriosDescricao={moto?.acessorios_descricao}
              />
              <div className="flex gap-2 flex-wrap">
                <Button size="sm" variant="outline" className={`flex-1 gap-1.5 ${fotos.length > 0 ? 'border-green-500 text-green-600 hover:bg-green-50' : ''}`} onClick={() => setShowPhotosDialog(true)}>
                  <Camera className="h-4 w-4" /> {fotos.length > 0 ? `Fotos (${fotos.length}) ✓` : 'Fotos'}
                </Button>
                {!travado && cnhUrl && crlvUrl && hasEvaluation && !consultaSolicitada && !consultaRealizada && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="flex-1 gap-1.5"
                    disabled={solicitandoConsulta}
                    onClick={solicitarConsulta}
                  >
                    <Search className="h-4 w-4" /> Consultar
                  </Button>
                )}
                {consultaRealizada && (() => {
                  const atencao = String(resultadoConsulta || '').includes('⚠️');
                  return (
                    <Button
                      size="sm"
                      variant="outline"
                      className={`flex-1 gap-1.5 ${atencao
                        ? 'border-amber-500 text-amber-600 hover:bg-amber-50'
                        : 'border-green-500 text-green-600 hover:bg-green-50'}`}
                      onClick={() => setShowResultadoConsulta(true)}
                    >
                      {atencao ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />} Consulta{atencao ? '' : ' ✓'}
                    </Button>
                  );
                })()}

                <DocumentUpload
                  label="CRLV"
                  className="flex-1"
                  bloquearRemocao={docRemocaoTravada}
                  currentUrl={crlvUrl}
                  bucketPath={`docs/${moto?.id}/crlv`}
                  deferPreview
                  onUploaded={async (url) => {
                    await supabase.from('avaliacoes').update({ crlv_url: url } as any).eq('id', moto?.id);
                    setCrlvUrl(url);
                    if (moto?.id) {
                      const ok = await extrairDadosCrlv(moto.id, url);
                      if (!ok) {
                        await supabase.from('avaliacoes').update({ crlv_url: null } as any).eq('id', moto.id);
                        setCrlvUrl(null);
                        await removerCrlvDoStorage(moto.id);
                      }
                    }
                  }}
                  onRemoved={async () => {
                    await supabase.from('avaliacoes').update({ crlv_url: null } as any).eq('id', moto?.id);
                    setCrlvUrl(null);
                  }}
                />
                <DocumentUpload
                  label="ATPV"
                  // Moto adquirida (anexo travado): só "Substituir", conferido pela IA.
                  onSubstituir={async (url) => {
                    if (!moto?.id) return false;
                    const ok = await substituirAtpv(moto?.id, url);
                    if (ok) setAtpvUrl(url);
                    return ok;
                  }}
                  className="flex-1"
                  bloquearRemocao={docRemocaoTravada}
                  currentUrl={atpvUrl}
                  bucketPath={`docs/${moto?.id}/atpv`}
                  deferPreview
                  onUploaded={async (url) => {
                    await supabase.from('avaliacoes').update({ atpv_url: url } as any).eq('id', moto?.id);
                    setAtpvUrl(url);
                    if (moto?.id) {
                      const { ok } = await conferirDocVeiculo(moto.id, url, 'atpv');
                      if (!ok) {
                        await supabase.from('avaliacoes').update({ atpv_url: null } as any).eq('id', moto.id);
                        setAtpvUrl(null);
                        await removerDocDoStorage(`docs/${moto.id}/atpv`);
                      }
                    }
                  }}
                  onRemoved={async () => {
                    await supabase.from('avaliacoes').update({ atpv_url: null } as any).eq('id', moto?.id);
                    setAtpvUrl(null);
                  }}
                />
                <DocumentUpload
                  label="Procuração"
                  className="flex-1"
                  bloquearRemocao={docRemocaoTravada}
                  currentUrl={procuracaoUrl}
                  bucketPath={`docs/${moto?.id}/procuracao`}
                  deferPreview
                  onUploaded={async (url) => {
                    await supabase.from('avaliacoes').update({ procuracao_url: url } as any).eq('id', moto?.id);
                    setProcuracaoUrl(url);
                    if (moto?.id) {
                      const { ok } = await conferirDocVeiculo(moto.id, url, 'procuracao');
                      if (!ok) {
                        await supabase.from('avaliacoes').update({ procuracao_url: null } as any).eq('id', moto.id);
                        setProcuracaoUrl(null);
                        await removerDocDoStorage(`docs/${moto.id}/procuracao`);
                      }
                    }
                  }}
                  onRemoved={async () => {
                    await supabase.from('avaliacoes').update({ procuracao_url: null } as any).eq('id', moto?.id);
                    setProcuracaoUrl(null);
                  }}
                />
              </div>
              {/* Histórico da Moto (DB 299) — mesmo trecho do card do atendimento, abaixo dos documentos. */}
              <HistoricoVeiculoMoto avaliacaoId={avaliacaoId} atendimentoAtualId={avaliacao?.atendimento_id ?? undefined} />
            </CardContent>
          </Card>

          {/* Avaliação Comercial */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <DollarSign className="h-4 w-4 text-primary" /> Avaliação Comercial
                {canEdit && hasEvaluation && podeEditarAvaliacao && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 ml-auto" onClick={() => setShowEvalDialog(true)} title="Editar Avaliação">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </CardTitle>
              <Separator className="mt-2" />
            </CardHeader>
            <CardContent>
              {hasEvaluation ? (
                <div className="space-y-3">
                  <div className="space-y-3">
                    <InfoItem label="Avaliador" value={avaliadorNome} valueClassName="text-primary" />
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <InfoItem label="Valor FIPE" value={formatCurrency(avaliacao?.valor_fipe)} />
                      <InfoItem label="Menor Valor" value={formatCurrency(avaliacao?.menor_valor)} />
                      <InfoItem label="Maior Valor" value={formatCurrency(avaliacao?.maior_valor)} />
                    </div>
                    <Separator />
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <InfoItem label="Quanto Pede" value={formatCurrency(avaliacao?.quanto_pede)} />
                      <InfoItem label="Quanto Vende" value={formatCurrency(avaliacao?.quanto_vende)} />
                      <InfoItem label="Se Der Errado" value={formatCurrency(avaliacao?.quanto_vende_errado)} />
                    </div>
                    <Separator />
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <InfoItem label="Aval. Consignação" value={formatCurrency(avaliacao?.avaliacao_consignacao)} />
                      <InfoItem label="Custos Cliente" value={formatCurrency(avaliacao?.previsao_custos_cliente)} />
                      <InfoItem label="Custos Loja" value={formatCurrency(avaliacao?.previsao_custos_loja)} />
                      <InfoItem label="Quitação" value={formatCurrency((avaliacao as any)?.valor_quitacao)} />
                      <div>
                        <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Repasse Cliente</span>
                        <p className="text-sm font-semibold text-primary">
                          {formatCurrency(
                            (avaliacao?.avaliacao_consignacao ?? 0) - (avaliacao?.previsao_custos_loja ?? 0) - ((avaliacao as any)?.valor_quitacao ?? 0)
                          )}
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <InfoItem label="Aval. Compra" value={formatCurrency(avaliacao?.avaliacao_compra)} />
                      <InfoItem label="Custos Cliente" value={formatCurrency(avaliacao?.previsao_custos_cliente)} />
                      <InfoItem label="Custos Loja" value={formatCurrency(avaliacao?.previsao_custos_loja)} />
                      <InfoItem label="Quitação" value={formatCurrency((avaliacao as any)?.valor_quitacao)} />
                      <div>
                        <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Repasse Cliente</span>
                        <p className="text-sm font-semibold text-primary">
                          {formatCurrency(
                            (avaliacao?.avaliacao_compra ?? 0) - (avaliacao?.previsao_custos_loja ?? 0) - ((avaliacao as any)?.valor_quitacao ?? 0)
                          )}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs font-medium text-primary">REPASSE CLIENTE = AVALIAÇÃO - CUSTOS LOJA - QUITAÇÃO</p>
                    {(avaliacao as any)?.observacao_avaliador && (
                      <>
                        <Separator />
                        <InfoItem label="Observação do Avaliador" value={(avaliacao as any).observacao_avaliador} />
                      </>
                    )}
                    <Separator />
                    {/* Destaque: Quanto Vende, Valor de Fechamento, Margem Prevista */}
                    {(() => {
                      const quantoVendeVal = avaliacao?.quanto_vende ?? 0;
                      const fechamentoVal = avaliacao?.valor_fechamento ?? 0;
                      const margem = quantoVendeVal - fechamentoVal;
                      const margemPct = quantoVendeVal > 0 ? Math.round((margem / quantoVendeVal) * 1000) / 10 : 0;
                      const margemPositiva = margem >= 0;
                      const tradeInVal = interesse === 'trocar' ? (avaliacao as any)?.trade_in : null;
                      return (
                        <div className="rounded-lg border-2 border-primary/20 bg-primary/5 p-4">
                          <div className={`grid ${tradeInVal != null ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'} gap-4 text-center`}>
                            <div>
                              <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium">Quanto Vende</span>
                              <p className="text-base font-bold text-primary">{formatCurrency(quantoVendeVal)}</p>
                            </div>
                            {tradeInVal != null && (
                              <div>
                                <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium">Trade-in</span>
                                <p className="text-base font-bold text-primary">{formatCurrency(tradeInVal)}</p>
                              </div>
                            )}
                            <div>
                              <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium">Valor Fechamento</span>
                              <p className="text-base font-bold text-primary">{formatCurrency(fechamentoVal)}</p>
                            </div>
                            <div>
                              <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium">Margem Prevista</span>
                              <p className={`text-base font-bold ${margemPositiva ? 'text-primary' : 'text-destructive'}`}>
                                {formatCurrency(margem)}{quantoVendeVal > 0 && ` (${margemPct.toFixed(1)}%)`}
                              </p>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              ) : (
                <div className="text-center py-6 space-y-3">
                  <p className="text-sm text-muted-foreground">Avaliação ainda não realizada</p>
                  {canEdit && !travado && (
                    <Button size="sm" className="gap-1.5" onClick={() => setShowEvalDialog(true)}>
                      <DollarSign className="h-4 w-4" /> Fazer Avaliação
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Observações */}
          {avaliacao?.atendimento_id && <AtendimentoObservacoes idOperacao={avaliacao.atendimento_id} />}

          {/* Histórico de Movimentações */}
          <Card className="md:col-span-2">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Clock className="h-4 w-4 text-primary" /> Histórico de Movimentações
              </CardTitle>
            </CardHeader>
            <CardContent>
              <StatusTimeline history={history} formatLabel={(raw) => {
                const remap: Record<string, string> = { vendido: 'adquirida', aprovada: 'aprovada', recusada: 'recusada', desaprovada: 'desaprovada', contrato_compra_gerado: 'CONTRATO GERADO', 'Em Andamento': 'Pós-Compra em andamento', em_andamento: 'Pós-Compra em andamento' };
                return remap[raw] || defaultFormatStatusLabel(raw);
              }} renderPopupExtra={(h) => {
                if (h.observacoes) {
                  return (
                    <div>
                      <span className="text-xs text-muted-foreground">
                        {h.status === 'consulta_realizada' ? 'Resultado da Consulta'
                          : h.status === 'aprovada' ? 'Motivo da Aprovação'
                          : h.status === 'recusada' ? 'Motivo da Recusa'
                          : h.status === 'desaprovada' ? 'Motivo da Desaprovação'
                          : (h.status === 'nfe_compra_emitida' || h.status === 'nfe_consignacao_emitida') ? 'Dados da NF-e'
                          : 'Observações'}
                      </span>
                      <p className="text-sm mt-0.5 whitespace-pre-wrap">{h.observacoes}</p>
                    </div>
                  );
                }
                return null;
              }} />
            </CardContent>
          </Card>

          {(podeMarcarPerdidoRetirada || podeMarcarPerdidoAprovacao) && (
            <div className="md:col-span-2 flex justify-center">
              <Button
                size="sm"
                variant="outline"
                onClick={() => podeMarcarPerdidoAprovacao ? setAprovacaoPopup({ modo: 'perdido', motivo: '' }) : setPerdidoRetiradaOpen(true)}
                className="gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <XCircle className="h-4 w-4" /> Perdido
              </Button>
            </div>
          )}

           <div className="md:col-span-2 flex flex-col items-center gap-3">
            <div className="flex gap-2 flex-wrap justify-center">
              {!ehProcesso && (avaliacao?.situacao === 'adquirida' || avaliacao?.situacao === 'estoque') && avaliacao?.tipo_aquisicao && !estoqueVendido && !nfeCompraEmitida && (permiteConsignar || isTipoConsignada(avaliacao?.tipo_aquisicao)) && !(isTipoConsignada(avaliacao?.tipo_aquisicao) && temNfConsignacao) && (
                <Button
                  size="sm"
                  className="gap-2 text-white hover:opacity-90"
                  style={{ backgroundColor: '#1E3A5F' }}
                  onClick={() => {
                    setIsConvertendo(true);
                    setObsMotaAquisicao('');
                    setValorFechamentoAquisicao('');
                    const ma = avaliacao;
                    setAquisManual(ma?.tem_manual ? 'sim' : ma?.tem_manual === false ? 'nao' : '');
                    setAquisChaveReserva(ma?.tem_chave_reserva ? 'sim' : ma?.tem_chave_reserva === false ? 'nao' : '');
                    setAquisRevisaoVencida(ma?.manutencao_vencida ? 'sim' : ma?.manutencao_vencida === false ? 'nao' : '');
                    setAquisAcessorios(ma?.tem_acessorios ? 'sim' : ma?.tem_acessorios === false ? 'nao' : '');
                    setAquisAcessoriosDescricao(ma?.acessorios_descricao || '');
                    // Pre-select the only available option
                    const currentTipo = avaliacao.tipo_aquisicao;
                    const oppositeTipo = (currentTipo === 'consignada') ? 'propria' : 'consignada';
                    setTipoSelecionado(oppositeTipo);
                    setTipoAquisicaoPopup(true);
                  }}
                >
                  <ArrowLeftRight className="h-4 w-4" /> Converter
                </Button>
              )}
              {statusButtons.map(btn => (
                <Button
                  key={btn.value}
                  size="sm"
                  variant="outline"
                  className="gap-2 min-w-[150px] justify-center bg-transparent hover:bg-transparent hover:opacity-70"
                  style={{ borderColor: btn.color, color: btn.color }}
                  onClick={() => {
                    if (btn.value === 'adquirida') {
                      setIsConvertendo(false);
                      setObsMotaAquisicao('');
                      setValorFechamentoAquisicao('');
                      setValorQuitacaoAquisicao(numberToCurrencyMask((avaliacao as any)?.valor_quitacao));
                      setQuitacaoInstituicaoAquisicao((avaliacao as any)?.quitacao_instituicao_id || '');
                      const ma = avaliacao;
                      setAquisManual(ma?.tem_manual ? 'sim' : ma?.tem_manual === false ? 'nao' : '');
                      setAquisChaveReserva(ma?.tem_chave_reserva ? 'sim' : ma?.tem_chave_reserva === false ? 'nao' : '');
                      setAquisRevisaoVencida(ma?.manutencao_vencida ? 'sim' : ma?.manutencao_vencida === false ? 'nao' : '');
                    setAquisAcessorios(ma?.tem_acessorios ? 'sim' : ma?.tem_acessorios === false ? 'nao' : '');
                    setAquisAcessoriosDescricao(ma?.acessorios_descricao || '');
                      setTipoAquisicaoPopup(true);
                      return;
                    }
                    if (btn.value === 'dispensada') {
                      setDispensadaMotivo('');
                      return;
                    }
                    handleStatusChange(btn.value);
                  }}
                >
                  {btn.icon}
                  {btn.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </AreaRolagem>

      {/* Dialog de Avaliação Comercial */}
      <Dialog open={showEvalDialog} onOpenChange={setShowEvalDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <DollarSign className="h-5 w-5" /> Avaliação Comercial
            </DialogTitle>
          </DialogHeader>
          {avaliacao?.situacao !== 'sem_avaliar' && (
            <div className="space-y-1.5 pt-2 max-w-xs">
              <Label>Avaliador</Label>
              <Select value={avaliadorId} onValueChange={setAvaliadorId}>
                <SelectTrigger><SelectValue placeholder="Selecione o avaliador" /></SelectTrigger>
                <SelectContent>
                  {avaliadores.map((a) => (
                    <SelectItem key={a.id} value={a.id}>{a.nome}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            <CurrencyField label="Valor FIPE" value={valorFipe} onChange={handleCurrencyChange(setValorFipe)} />
            <CurrencyField label="Menor Valor" value={menorValor} onChange={handleCurrencyChange(setMenorValor)} />
            <CurrencyField label="Maior Valor" value={maiorValor} onChange={handleCurrencyChange(setMaiorValor)} />
            <CurrencyField label="Quanto Pede?" value={quantoPede} onChange={handleCurrencyChange(setQuantoPede)} />
            <CurrencyField label="Quanto Vende?" value={quantoVende} onChange={handleCurrencyChange(setQuantoVende)} />
            <CurrencyField label="Quanto Vende (se der errado)?" value={quantoVendeErrado} onChange={handleCurrencyChange(setQuantoVendeErrado)} />
            <CurrencyField label="Avaliação Consignação" value={avalConsig} onChange={handleCurrencyChange(setAvalConsig)} />
            <CurrencyField label="Avaliação Compra" value={avalCompra} onChange={handleCurrencyChange(setAvalCompra)} />
            <CurrencyField label="Previsão Custos Loja" value={prevCustosLoja} onChange={handleCurrencyChange(setPrevCustosLoja)} />
            <CurrencyField label="Previsão Custos Cliente" value={prevCustosCliente} onChange={handleCurrencyChange(setPrevCustosCliente)} />
            <CurrencyField label="Valor de Quitação" opcional value={valorQuitacao} onChange={handleCurrencyChange(setValorQuitacao)} disabled={nfeCompraEmitida} />
            {(parseCurrencyToNumber(valorQuitacao) ?? 0) > 0 && (
              <div className="space-y-1.5">
                <Label>Banco / Consórcio da Quitação <span className="text-destructive">*</span></Label>
                <QuitacaoInstituicaoSelect
                  className="h-10"
                  value={quitacaoInstituicaoId}
                  onChange={setQuitacaoInstituicaoId}
                  disabled={nfeCompraEmitida}
                  invalido={!quitacaoInstituicaoId}
                />
              </div>
            )}
            {estoqueId && (
              <div className="space-y-1.5">
                <Label>Preço Ação</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
                  <Input
                    value={precoAcaoEdit}
                    onChange={handleCurrencyChange(setPrecoAcaoEdit)}
                    className="pl-10"
                    placeholder="0,00"
                    inputMode="numeric"
                  />
                </div>
              </div>
            )}
            {estoqueId && (
              <div className="space-y-1.5">
                <Label>Preço de Tabela</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
                  <Input
                    value={precoTabelaEdit}
                    onChange={handleCurrencyChange(setPrecoTabelaEdit)}
                    className="pl-10"
                    placeholder="0,00"
                    inputMode="numeric"
                  />
                </div>
              </div>
            )}
            {(() => {
              const mostraFechamento = avaliacao?.situacao === 'adquirida' || avaliacao?.situacao === 'estoque';
              if (!podeTradeIn && !mostraFechamento) return null;
              // Trade-in fica na mesma linha do Valor de Fechamento, à esquerda.
              return (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {podeTradeIn && (
                    <CurrencyField label="Trade-in (bônus 0km)" opcional value={valorTradeIn} onChange={handleCurrencyChange(setValorTradeIn)} />
                  )}
                  {mostraFechamento && (
                    <CurrencyField label="Valor de Fechamento (moto avaliada)" value={valorFechamentoEdit} onChange={handleCurrencyChange(setValorFechamentoEdit)} disabled={valorFechamentoTravado} />
                  )}
                </div>
              );
            })()}
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Classificação da Moto <span className="text-destructive">*</span></Label>
              <div className="flex gap-2">
                {['A+', 'A', 'B', 'C'].map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setClassificacao(c)}
                    className={`px-4 py-1.5 rounded-md text-sm font-medium border transition-colors ${classificacao === c ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/50 text-muted-foreground border-border hover:bg-muted'}`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Observação do Avaliador</Label>
              <Textarea
                value={obsAvaliador}
                onChange={e => setObsAvaliador(e.target.value.toUpperCase())}
                placeholder="Observação do avaliador..."
                rows={3}
                className="uppercase"
              />
            </div>
          </div>
          <div className="flex gap-3 justify-end pt-4">
            <Button variant="outline" onClick={() => setShowEvalDialog(false)}>Cancelar</Button>
            <Button onClick={handleSave} disabled={saving} className="gap-2">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Salvar
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog de Fotos */}
      <Dialog open={showPhotosDialog} onOpenChange={setShowPhotosDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Camera className="h-5 w-5" /> Fotos da Moto
            </DialogTitle>
          </DialogHeader>
          {fotos.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2">
              {fotos.map(f => (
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
            <Button size="sm" variant="outline" onClick={() => setShowPhotosDialog(false)}>Fechar</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={tipoAquisicaoPopup} onOpenChange={(o) => { if (!o) { setTipoAquisicaoPopup(false); setValorFechamentoAquisicao(''); setValorQuitacaoAquisicao(''); setTipoSelecionado(null); setObsMotaAquisicao(''); setIsConvertendo(false); } }}>
        <DialogContent className="w-[96vw] max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {isConvertendo ? <ArrowLeftRight className="h-5 w-5" /> : <CheckCircle className="h-5 w-5" />}
              {isConvertendo ? 'Conversão' : 'Aquisição'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-sm font-medium text-foreground">Valor de Fechamento (R$) <span className="text-destructive">*</span></label>
                <div className="relative mt-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
                  <Input
                    className="pl-10"
                    placeholder="0,00"
                    value={valorFechamentoAquisicao}
                    onChange={(e) => setValorFechamentoAquisicao(applyCurrencyMask(e.target.value))}
                    inputMode="numeric"
                  />
                </div>
              </div>
              {!isConvertendo && (
                <div className="space-y-1">
                  <label className="text-sm font-medium text-foreground">Valor de Quitação (R$) <span className="text-destructive">*</span></label>
                  <div className="relative mt-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
                    <Input
                      className="pl-10"
                      placeholder="0,00"
                      value={valorQuitacaoAquisicao}
                      onChange={(e) => setValorQuitacaoAquisicao(applyCurrencyMask(e.target.value))}
                      inputMode="numeric"
                    />
                  </div>
                </div>
              )}
              {!isConvertendo && (parseCurrencyToNumber(valorQuitacaoAquisicao) ?? 0) > 0 && (
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-sm font-medium text-foreground">Banco / Consórcio da Quitação <span className="text-destructive">*</span></label>
                  <QuitacaoInstituicaoSelect
                    className="mt-1 h-10"
                    value={quitacaoInstituicaoAquisicao}
                    onChange={setQuitacaoInstituicaoAquisicao}
                    invalido={!quitacaoInstituicaoAquisicao}
                  />
                </div>
              )}
            </div>
            <div className="space-y-1">
              <label className="text-sm font-medium text-foreground">Tipo de Aquisição <span className="text-destructive">*</span></label>
              <div className={`grid ${isConvertendo ? 'grid-cols-2' : 'grid-cols-3'} gap-2.5 mt-2.5`}>
                {isConvertendo ? (
                  (() => {
                    const currentTipo = avaliacao?.tipo_aquisicao;
                    const oppositeLabel = currentTipo === 'consignada' ? 'Própria' : 'Consignada';
                    return (
                      <Button
                        variant="default"
                        className="col-span-2"
                        disabled
                      >
                        {oppositeLabel}
                      </Button>
                    );
                  })()
                ) : (
                  <>
                    <Button
                      variant={tipoSelecionado === 'propria' ? 'default' : 'outline'}
                      className={`w-full gap-2 ${tipoSelecionado === 'propria' ? 'bg-green-600 hover:bg-green-700 text-white border-green-600' : 'border-green-500 text-green-600 hover:bg-green-50'}`}
                      onClick={() => setTipoSelecionado('propria')}
                    >
                      <ShieldCheck className="h-4 w-4" /> Própria
                    </Button>
                    {/* Repasse: fluxo igual ao da própria (pós-compra, NF-e, estoque);
                        só o financeiro muda de plano de contas (2.4.09 compra /
                        1.8.03 venda — ver emitir-nfe-compra e gerar-compromissos-proposta). */}
                    <Button
                      variant={tipoSelecionado === 'repasse' ? 'default' : 'outline'}
                      className={`w-full gap-2 ${tipoSelecionado === 'repasse' ? 'bg-gray-600 hover:bg-gray-700 text-white border-gray-600' : 'border-gray-500 text-gray-600 hover:bg-gray-50'}`}
                      onClick={() => setTipoSelecionado('repasse')}
                    >
                      <Repeat className="h-4 w-4" /> Repasse
                    </Button>
                    <Button
                      variant={tipoSelecionado === 'consignada' ? 'default' : 'outline'}
                      className={`w-full gap-2 ${tipoSelecionado === 'consignada' ? 'bg-purple-600 hover:bg-purple-700 text-white border-purple-600' : 'border-purple-500 text-purple-600 hover:bg-purple-50'}`}
                      onClick={() => setTipoSelecionado('consignada')}
                      disabled={!permiteConsignar}
                      title={permiteConsignar ? undefined : 'Esta empresa não recebe moto em consignação'}
                    >
                      <Handshake className="h-4 w-4" /> Consignada
                    </Button>
                  </>
                )}
              </div>
              {!isConvertendo && !permiteConsignar && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 mt-2.5 text-xs font-medium text-amber-700 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> Esta empresa não recebe moto em consignação — só é possível dar entrada como aquisição própria.
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-2">
                <Label className="text-xs">Manual</Label>
                <RadioGroup value={aquisManual} onValueChange={setAquisManual} className="flex gap-3">
                  <div className="flex items-center gap-1"><RadioGroupItem value="sim" id="aq-manual-sim" /><Label htmlFor="aq-manual-sim" className="text-xs">Sim</Label></div>
                  <div className="flex items-center gap-1"><RadioGroupItem value="nao" id="aq-manual-nao" /><Label htmlFor="aq-manual-nao" className="text-xs">Não</Label></div>
                </RadioGroup>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Chave Reserva</Label>
                <RadioGroup value={aquisChaveReserva} onValueChange={setAquisChaveReserva} className="flex gap-3">
                  <div className="flex items-center gap-1"><RadioGroupItem value="sim" id="aq-chave-sim" /><Label htmlFor="aq-chave-sim" className="text-xs">Sim</Label></div>
                  <div className="flex items-center gap-1"><RadioGroupItem value="nao" id="aq-chave-nao" /><Label htmlFor="aq-chave-nao" className="text-xs">Não</Label></div>
                </RadioGroup>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Revisão Vencida</Label>
                <RadioGroup value={aquisRevisaoVencida} onValueChange={setAquisRevisaoVencida} className="flex gap-3">
                  <div className="flex items-center gap-1"><RadioGroupItem value="sim" id="aq-rev-sim" /><Label htmlFor="aq-rev-sim" className="text-xs">Sim</Label></div>
                  <div className="flex items-center gap-1"><RadioGroupItem value="nao" id="aq-rev-nao" /><Label htmlFor="aq-rev-nao" className="text-xs">Não</Label></div>
                </RadioGroup>
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Acessórios</Label>
                <RadioGroup value={aquisAcessorios} onValueChange={setAquisAcessorios} className="flex gap-3">
                  <div className="flex items-center gap-1"><RadioGroupItem value="sim" id="aq-acess-sim" /><Label htmlFor="aq-acess-sim" className="text-xs">Sim</Label></div>
                  <div className="flex items-center gap-1"><RadioGroupItem value="nao" id="aq-acess-nao" /><Label htmlFor="aq-acess-nao" className="text-xs">Não</Label></div>
                </RadioGroup>
              </div>
            </div>
            {aquisAcessorios === 'sim' && (
              <div>
                <label className="text-sm font-medium text-foreground">Quais acessórios?</label>
                <Input
                  className="mt-1"
                  value={aquisAcessoriosDescricao}
                  onChange={(e) => setAquisAcessoriosDescricao(e.target.value.toUpperCase())}
                  placeholder="Ex: BAÚ, PROTETOR DE MOTOR..."
                />
              </div>
            )}
            <div>
              <label className="text-sm font-medium text-foreground">Observações da Moto</label>
              <Textarea
                className="mt-1"
                placeholder="Ex: Manual, chave reserva, acessórios..."
                value={obsMotaAquisicao}
                onChange={(e) => setObsMotaAquisicao(e.target.value.toUpperCase())}
                rows={2}
              />
            </div>
            <Separator />
            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              <Button
                variant="secondary"
                className="w-full sm:flex-1 gap-2"
                onClick={() => { setTipoAquisicaoPopup(false); setValorFechamentoAquisicao(''); setValorQuitacaoAquisicao(''); setTipoSelecionado(null); setObsMotaAquisicao(''); setIsConvertendo(false); }}
              >
                <ArrowLeft className="h-4 w-4" /> Voltar
              </Button>
              {valorFechamentoAquisicao.trim() !== '' && parseCurrencyToNumber(valorFechamentoAquisicao) !== null && (!isConvertendo || parseCurrencyToNumber(valorFechamentoAquisicao)! > 0) && (isConvertendo || (valorQuitacaoAquisicao.trim() !== '' && parseCurrencyToNumber(valorQuitacaoAquisicao) !== null && ((parseCurrencyToNumber(valorQuitacaoAquisicao) ?? 0) <= 0 || !!quitacaoInstituicaoAquisicao))) && tipoSelecionado && (
                <Button
                  className="w-full sm:flex-1 gap-2"
                  onClick={isConvertendo ? handleSaveConversao : handleSaveAquisicao}
                  disabled={savingAquisicao}
                >
                  {savingAquisicao ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  {savingAquisicao ? 'Salvando...' : 'Salvar'}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Menu do contrato de compra (quando já foi gerado) */}

      {context === 'pos_compra' && (
        <>
          <PosCompraProcessoDialog
            open={processoPosCompraOpen}
            onOpenChange={setProcessoPosCompraOpen}
            avaliacaoId={avaliacaoId}
            onStatusChanged={() => { loadAvaliacao(); }}
            onEmitirNfe={() => { setProcessoPosCompraOpen(false); setNfeCompraOpen(true); }}
            onAbrirEntradaRenave={() => setRenaveEntradaOpen(true)}
          />
        </>
      )}
      {context === 'consignacao' && (
        <ConsignacaoProcessoDialog
          open={processoConsignacaoOpen}
          onOpenChange={setProcessoConsignacaoOpen}
          avaliacaoId={avaliacaoId}
          onStatusChanged={() => { loadAvaliacao(); }}
          onEmitirNfe={() => { setProcessoConsignacaoOpen(false); setNfeConsignacaoOpen(true); }}
        />
      )}

      <Dialog open={showResultadoConsulta} onOpenChange={setShowResultadoConsulta}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Search className="h-5 w-5 text-primary" /> Resultado da Consulta
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/30 p-4">
              <p className="text-sm whitespace-pre-wrap">{resultadoConsulta || 'Nenhum resultado registrado.'}</p>
              {resultadoConsulta && <ConsultaAutoria avaliacaoId={avaliacaoId} className="mt-3" />}
            </div>
            {!travado && (
              <>
                <Separator className="mt-1" />
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 w-full"
                  disabled={solicitandoConsulta}
                  onClick={solicitarConsulta}
                >
                  <RotateCw className="h-4 w-4" /> Nova Consulta
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog motivo dispensada */}
      <Dialog open={dispensadaMotivo !== null} onOpenChange={(open) => { if (!open) setDispensadaMotivo(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <XCircle className="h-5 w-5 text-destructive" /> Dispensar Avaliação
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Label>Motivo <span className="text-destructive">*</span></Label>
            <Textarea
              value={dispensadaMotivo || ''}
              onChange={(e) => setDispensadaMotivo(e.target.value)}
              placeholder="Informe o motivo..."
              rows={3}
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDispensadaMotivo(null)}>Cancelar</Button>
              <Button
                variant="destructive"
                disabled={!dispensadaMotivo?.trim() || savingDispensada}
                onClick={async () => {
                  if (!dispensadaMotivo?.trim()) {
                    toast.error('Informe o motivo');
                    return;
                  }
                  setSavingDispensada(true);
                  await handleStatusChange('dispensada', undefined, undefined, dispensadaMotivo.trim().toUpperCase());
                  setSavingDispensada(false);
                  setDispensadaMotivo(null);
                }}
              >
                {savingDispensada ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Confirmar
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {/* Dialog aprovar / recusar aquisição */}
      <Dialog open={aprovacaoPopup !== null} onOpenChange={(open) => { if (!open) setAprovacaoPopup(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {aprovacaoPopup?.modo === 'recusar'
                ? <><ThumbsDown className="h-5 w-5 text-destructive" /> Recusar Aquisição</>
                : aprovacaoPopup?.modo === 'desaprovar'
                ? <><RotateCw className="h-5 w-5 text-amber-600" /> Desaprovar Aquisição</>
                : aprovacaoPopup?.modo === 'perdido'
                ? <><XCircle className="h-5 w-5 text-destructive" /> Perdido</>
                : <><ThumbsUp className="h-5 w-5 text-green-600" /> Aprovar Aquisição</>}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Label>{aprovacaoPopup?.modo === 'recusar' ? 'Motivo da recusa' : aprovacaoPopup?.modo === 'desaprovar' ? 'Motivo da desaprovação' : aprovacaoPopup?.modo === 'perdido' ? 'Motivo da perda' : 'Observação da aprovação'} <span className="text-destructive">*</span></Label>
            <Textarea
              value={aprovacaoPopup?.motivo || ''}
              onChange={(e) => setAprovacaoPopup(p => p ? { ...p, motivo: e.target.value } : p)}
              placeholder="Informe o motivo..."
              rows={3}
            />
            {aprovacaoPopup?.modo === 'recusar' && (
              <p className="text-xs text-muted-foreground">O atendimento e a avaliação serão marcados como <strong>perdido</strong>.</p>
            )}
            {aprovacaoPopup?.modo === 'desaprovar' && (
              <p className="text-xs text-muted-foreground">Volta para <strong>aguardando aprovação</strong>. O atendimento não é afetado.</p>
            )}
            {aprovacaoPopup?.modo === 'perdido' && (
              <p className="text-xs text-muted-foreground">O atendimento, a avaliação e os processos em andamento (pós-compra/consignação/preparação) serão marcados como <strong>perdido</strong>. Não é possível desfazer.</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setAprovacaoPopup(null)}>Cancelar</Button>
              <Button
                variant={aprovacaoPopup?.modo === 'recusar' || aprovacaoPopup?.modo === 'perdido' ? 'destructive' : 'default'}
                className={aprovacaoPopup?.modo === 'aprovar' ? 'bg-green-600 hover:bg-green-700 text-white' : aprovacaoPopup?.modo === 'desaprovar' ? 'bg-amber-500 hover:bg-amber-600 text-white' : ''}
                disabled={!aprovacaoPopup?.motivo.trim() || savingAprovacao}
                onClick={confirmarAprovacao}
              >
                {savingAprovacao ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Confirmar
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog Perdido (retirada) — consignação/própria-troca, antes da NF de entrada */}
      <Dialog open={perdidoRetiradaOpen} onOpenChange={(o) => { if (!o) setMotivoPerdidoRetirada(''); setPerdidoRetiradaOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><XCircle className="h-5 w-5 text-destructive" /> Perdido</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Label>Motivo <span className="text-destructive">*</span></Label>
            <Textarea value={motivoPerdidoRetirada} onChange={(e) => setMotivoPerdidoRetirada(e.target.value)} placeholder="Informe o motivo..." rows={3} />
            <p className="text-xs text-muted-foreground">
              A moto será marcada como <strong>retirada</strong>, o atendimento e a avaliação como <strong>perdido</strong>, e os processos em aberto serão fechados. Não é possível desfazer.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPerdidoRetiradaOpen(false)}>Cancelar</Button>
              <Button variant="destructive" disabled={!motivoPerdidoRetirada.trim() || savingPerdidoRetirada} onClick={confirmarPerdidoRetirada}>
                {savingPerdidoRetirada ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Confirmar
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog Editar Cliente */}
      <ClienteEditDialog
        clienteId={at?.cliente_id || null}
        open={editClienteOpen}
        onOpenChange={setEditClienteOpen}
        onSaved={loadAvaliacao}
      />

      {/* Dialog Editar Moto */}
      <Dialog open={editMotoOpen} onOpenChange={setEditMotoOpen}>
        <DialogContent className="max-w-xl max-h-[85dvh] flex flex-col overflow-hidden p-0">
          <DialogHeader className="shrink-0 px-6 pt-6 pb-2">
            <DialogTitle>Editar Dados da Moto</DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-2 pr-7" style={{ scrollbarWidth: 'thin' }}>
            <div className="space-y-3 pb-4">
              {crlvBloqueado && (
                <p className="text-xs text-muted-foreground">
                  Marca, modelo, anos, placa, chassi e RENAVAM vêm do CRLV anexado e não podem ser alterados aqui.
                </p>
              )}
              <div>
                <Label>Marca <span className="text-destructive">*</span></Label>
                <Select value={editMarcaId} onValueChange={(v) => { setEditMarcaId(v); setEditModeloId(''); }} disabled={crlvBloqueado}>
                  <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                  <SelectContent>{marcasCatalogo.map(m => <SelectItem key={m.id} value={m.id}>{m.nome}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Modelo <span className="text-destructive">*</span></Label>
                <Select value={editModeloId} onValueChange={setEditModeloId} disabled={crlvBloqueado || !editMarcaId}>
                  <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                  <SelectContent>{getModelosByMarcaId(editMarcaId).map(m => <SelectItem key={m.id} value={m.id}>{m.nome}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Placa</Label>
                  <PlacaInput value={editPlaca} onChange={setEditPlaca} disabled={crlvBloqueado} />
                </div>
                <div>
                  <Label>KM</Label>
                  <Input value={editKm} onChange={e => { const d = e.target.value.replace(/\D/g, ''); setEditKm(d ? parseInt(d,10).toLocaleString('pt-BR') : ''); }} placeholder="0" inputMode="numeric" />
                </div>
              </div>
              <ChassiRenavamFields
                chassi={editChassi}
                renavam={editRenavam}
                onChassiChange={setEditChassi}
                onRenavamChange={setEditRenavam}
                disabled={crlvBloqueado}
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Ano Fab.</Label>
                  <Select value={editAnoFab} onValueChange={setEditAnoFab} disabled={crlvBloqueado}>
                    <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                    <SelectContent>{ANOS_MOTO.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Ano Mod.</Label>
                  <Select value={editAnoMod} onValueChange={setEditAnoMod} disabled={crlvBloqueado}>
                    <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                    <SelectContent>{ANOS_MOTO.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Cor</Label>
                  <Select value={editCor} onValueChange={setEditCor}>
                    <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                    <SelectContent>{CORES_MOTO.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Cilindrada</Label>
                  <Input value={editCilindrada} onChange={e => { const d = e.target.value.replace(/\D/g, ''); setEditCilindrada(d ? parseInt(d,10).toLocaleString('pt-BR') : ''); }} placeholder="0" inputMode="numeric" />
                </div>
              </div>
              <div>
                <Label>Categoria</Label>
                <Select value={editCategoria} onValueChange={setEditCategoria}>
                  <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                  <SelectContent>{CATEGORIAS_MOTO.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
                <div className="space-y-1.5">
                  <Label>Manual</Label>
                  <RadioGroup value={editTemManual ? 'sim' : 'nao'} onValueChange={(v) => setEditTemManual(v === 'sim')} className="flex gap-4">
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="sim" id="edit-moto-manual-sim" />
                      <Label htmlFor="edit-moto-manual-sim" className="cursor-pointer font-normal">Sim</Label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="nao" id="edit-moto-manual-nao" />
                      <Label htmlFor="edit-moto-manual-nao" className="cursor-pointer font-normal">Não</Label>
                    </div>
                  </RadioGroup>
                </div>
                <div className="space-y-1.5">
                  <Label>Chave Reserva</Label>
                  <RadioGroup value={editTemChaveReserva ? 'sim' : 'nao'} onValueChange={(v) => setEditTemChaveReserva(v === 'sim')} className="flex gap-4">
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="sim" id="edit-moto-chave-sim" />
                      <Label htmlFor="edit-moto-chave-sim" className="cursor-pointer font-normal">Sim</Label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="nao" id="edit-moto-chave-nao" />
                      <Label htmlFor="edit-moto-chave-nao" className="cursor-pointer font-normal">Não</Label>
                    </div>
                  </RadioGroup>
                </div>
                <div className="space-y-1.5">
                  <Label>Revisão Vencida</Label>
                  <RadioGroup value={editManutencaoVencida ? 'sim' : 'nao'} onValueChange={(v) => setEditManutencaoVencida(v === 'sim')} className="flex gap-4">
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="sim" id="edit-moto-manut-sim" />
                      <Label htmlFor="edit-moto-manut-sim" className="cursor-pointer font-normal">Sim</Label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="nao" id="edit-moto-manut-nao" />
                      <Label htmlFor="edit-moto-manut-nao" className="cursor-pointer font-normal">Não</Label>
                    </div>
                  </RadioGroup>
                </div>
                <div className="space-y-1.5">
                  <Label>Acessórios</Label>
                  <RadioGroup value={editTemAcessorios ? 'sim' : 'nao'} onValueChange={(v) => setEditTemAcessorios(v === 'sim')} className="flex gap-4">
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="sim" id="edit-moto-acess-sim" />
                      <Label htmlFor="edit-moto-acess-sim" className="cursor-pointer font-normal">Sim</Label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <RadioGroupItem value="nao" id="edit-moto-acess-nao" />
                      <Label htmlFor="edit-moto-acess-nao" className="cursor-pointer font-normal">Não</Label>
                    </div>
                  </RadioGroup>
                </div>
              </div>
              {editTemAcessorios && (
                <div className="space-y-1.5">
                  <Label>Quais acessórios?</Label>
                  <Input
                    value={editAcessoriosDescricao}
                    onChange={(e) => setEditAcessoriosDescricao(e.target.value.toUpperCase())}
                    placeholder="Ex: BAÚ, PROTETOR DE MOTOR..."
                  />
                </div>
              )}
              <div className="space-y-1.5 pt-3">
                <Label>Observações</Label>
                <Textarea
                  value={editObservacoes}
                  onChange={e => setEditObservacoes(e.target.value.toUpperCase())}
                  placeholder="Observações sobre a moto..."
                  rows={3}
                  className="uppercase"
                />
              </div>
            </div>
          </div>
          <div className="shrink-0 border-t bg-background px-6 py-4">
            <Button onClick={handleSaveMoto} disabled={savingMoto} className="w-full gap-2">
              {savingMoto ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              Salvar
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AvaliacaoForm;
