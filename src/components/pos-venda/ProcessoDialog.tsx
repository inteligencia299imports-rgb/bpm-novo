import React, { useState, useEffect, useMemo } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { CalendarIcon, ClipboardList, X, Loader2, Clock, Save, FileText, RefreshCw, AlertTriangle, ArrowLeftRight, PackageMinus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import ContratoConsignanteDialog from '@/components/intermediacao/ContratoConsignanteDialog';
import ConverterConsignacaoDialog from '@/components/avaliacoes/ConverterConsignacaoDialog';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { supabase } from '@/lib/supabase';
import { persistChecklistRows } from '@/lib/persistChecklistRows';
import { useNfeCompra } from '@/hooks/useNfeCompra';
import { useNfeDevolvida } from '@/hooks/useNfeDevolvida';
import { nfeBotaoClasse } from '@/lib/nfeTag';
import { TIPOS_PROPRIA } from '@/lib/tipoAquisicao';
import { MARCA_MODELO_SELECT, flattenMarcaModelo } from '@/lib/marcaModelo';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import AbatimentosPanel from '@/components/shared/AbatimentosPanel';

const NF_VENDA = 'NF-E DE VENDA';
const NF_TROCA = 'NF-E DE ENTRADA (TROCA)';
// Desde 2026-11-04 não existe mais a etapa "NF-E DE TRANSFERÊNCIA (MMATOS)":
// a moto que entra na troca da FAG continua na FAG (pedido do usuário).
// Última etapa do pós-venda: seminova encerra em "TRANSFERÊNCIA FINALIZADA"
// (checkbox manual); moto 0km encerra em "ATPV-E" (emitido via RENAVE).
const TRANSF_FINALIZADA = 'TRANSFERÊNCIA FINALIZADA';
const ATPV_E = 'ATPV-E';
// Seminova própria com entrada no RENAVE: a saída de estoque (SERPRO) entra
// antes da TRANSFERÊNCIA FINALIZADA — ver RenaveSaidaUsadoDialog.
const SAIDA_RENAVE = 'SAÍDA RENAVE';
// Intermediação Parte 1 (moto consignada vendida) — devolução simbólica ao
// consignante, depois compra, antes de liberar o resto do processo de
// transferência. Reaparecem aqui (eram um botão solto na avaliação, depois
// uma única etapa combinada "DEVOLUÇÃO SIMBÓLICA / COMPRA") como duas etapas
// SEPARADAS — pedido do usuário, 2026-09-30, mesmo padrão de NF_TROCA/NF_VENDA
// acima (cada NF-e com sua própria linha no checklist). As duas continuam
// abrindo o mesmo ConverterConsignacaoDialog (já mostra os 2 passos).
const DEVOLUCAO_CONSIGNACAO = 'DEVOLUÇÃO SIMBÓLICA';
const NF_COMPRA_CONSIGNACAO = 'NF-E DE COMPRA';
// Pós-venda de moto 0km (pedido do usuário, 2026-11-11): só NF de troca (se
// houver), NF de venda, liberação da BIN (o mesmo check do Estoque,
// etapa normal com data/hora; o trigger trg_pos_venda_bin_sync espelha em
// estoque_motos_novas.bin_liberada/bin_liberada_em), ATPV-e e EMPLACAMENTO/TRANSFERÊNCIA —
// esta última encerra o pós-venda e pode ser marcada assim que todas as NF-e estiverem
// emitidas (desde 2026-12-07 não exige o ATPV-e: a transferência pode ter sido feita fora).
const BIN_0KM = 'LIBERAÇÃO DA BIN';
const EMPLACAMENTO_0KM = 'EMPLACAMENTO/TRANSFERÊNCIA';
const etapas0km = (temNfTroca: boolean) => [...(temNfTroca ? [NF_TROCA] : []), NF_VENDA, BIN_0KM, ATPV_E, EMPLACAMENTO_0KM];

const DEFAULT_ETAPAS = [
  'CHECK-LIST',
  'VISTORIA',
  'COMUNICADO DE VENDA',
  'DOC. FORMALIZADO',
  'DOCUMENTAÇÃO COM DESPACHANTE',
  'DOC. OUTRA UF',
  'PENDENTE (BOLETO)',
  TRANSF_FINALIZADA,
];

interface EtapaData {
  id?: string;
  etapa: string;
  concluida: boolean;
  data_conclusao: string | null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  atendimentoId: string;
  customEtapas?: string[];
  statusField?: string;
  statusRules?: {
    concluded?: string;
    special?: { etapa: string; status: string };
    default?: string;
  };
  onStatusChanged?: (newStatus: string) => void;
  showContratoConsignante?: boolean;
  onContratoSaved?: () => void;
  /** Abre a tela de revisão da NF-e de venda (etapa NF-E DE VENDA). */
  onEmitirNfe?: () => void;
  /** Abre a tela de emissão da NF-e de entrada da moto de troca (etapa NF-E DE ENTRADA (TROCA)). */
  onEmitirNfeTroca?: (avaliacaoId: string) => void;
  /** Abre a tela de emissão do ATPV-e (etapa ATPV-E) — só moto 0km (RENAVE). */
  onEmitirAtpv?: () => void;
  /** Abre a tela da saída RENAVE (etapa SAÍDA RENAVE) — só seminova própria. */
  onAbrirSaidaRenave?: () => void;
  /** Navega para o Pós-Compra da avaliação da moto de troca. */
  onNavigateToPosCompra?: (avaliacaoId: string) => void;
  /** Venda aguardando/recusada na aprovação do master — bloqueia salvar e emitir NF-e. */
  vendaBloqueadaAprovacao?: boolean;
}

const ProcessoDialog: React.FC<Props> = ({
  open, onOpenChange, atendimentoId,
  customEtapas,
  statusField = 'pos_venda_status',
  statusRules,
  onStatusChanged,
  showContratoConsignante,
  onContratoSaved,
  onEmitirNfe,
  onEmitirNfeTroca,
  onEmitirAtpv,
  onAbrirSaidaRenave,
  onNavigateToPosCompra,
  vendaBloqueadaAprovacao,
}) => {
  const { user, userName } = useAuth();
  const isPosVenda = !customEtapas;
  const [etapas, setEtapas] = useState<EtapaData[]>(
    (customEtapas || DEFAULT_ETAPAS).map(e => ({ etapa: e, concluida: false, data_conclusao: null }))
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState<string | null>(null);
  const [datasSalvas, setDatasSalvas] = useState<Record<string, string | null>>({});
  const [contratoConsignanteOpen, setContratoConsignanteOpen] = useState(false);

  // ---- Intermediação Parte 2: devolução simbólica / compra da consignada vendida ----
  const hasConverterEtapa = (customEtapas || []).includes(DEVOLUCAO_CONSIGNACAO) || (customEtapas || []).includes(NF_COMPRA_CONSIGNACAO);

  // Intermediação Parte 2: aba Abatimentos (mesmo painel do Pós-Compra), sobre a
  // avaliação da moto consignada vendida (estoque_motos.atendimento_venda_id).
  const [aba, setAba] = useState<'processo' | 'abatimentos'>('processo');
  const [avaliacaoAbatId, setAvaliacaoAbatId] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !showContratoConsignante) return;
    setAba('processo');
    let ativo = true;
    supabase.from('estoque_motos').select('avaliacao_id').eq('atendimento_venda_id', atendimentoId).limit(1).maybeSingle()
      .then(({ data }) => { if (ativo) setAvaliacaoAbatId((data as any)?.avaliacao_id ?? null); });
    return () => { ativo = false; };
  }, [open, showContratoConsignante, atendimentoId]);
  const [avaliacaoConsignadaId, setAvaliacaoConsignadaId] = useState<string>('');
  const [avaliacaoConsignada, setAvaliacaoConsignada] = useState<any>(null);
  const [converterConsignacaoOpen, setConverterConsignacaoOpen] = useState(false);
  // Só é elegível pra "Converter em Compra" depois que a NF de ENTRADA em
  // consignação estiver autorizada em produção (mesma regra de antes, na
  // avaliação) — sem isso não dá pra referenciar a chave na devolução. Tem
  // que ser a NF de operacao='consignacao' especificamente — useNfeCompra já
  // filtra por operação (não pode usar useNfeEmitida aqui: ela pega só a
  // linha mais recente da avaliação, então uma tentativa de devolução com
  // erro, mais recente que a consignação, mascarava a consignação já
  // autorizada e a etapa ficava presa em "Aguardando NF de consignação em
  // produção" pra sempre — achado 2026-09-11).
  const nfeConsignacaoConv = useNfeCompra(avaliacaoConsignadaId, open && !!avaliacaoConsignadaId, 'consignacao', 'avaliacao');
  const consignacaoEmProducao = nfeConsignacaoConv.emitida && nfeConsignacaoConv.nfe?.ambiente === 'producao';
  const nfeDevolucaoConv = useNfeCompra(avaliacaoConsignadaId, open && !!avaliacaoConsignadaId, 'devolucao_consignacao', 'avaliacao');
  const nfeCompraConv = useNfeCompra(avaliacaoConsignadaId, open && !!avaliacaoConsignadaId, 'compra', 'avaliacao');
  const devolucaoConvProducaoOk = nfeDevolucaoConv.emitida && nfeDevolucaoConv.nfe?.ambiente === 'producao';
  const converterConcluido = nfeCompraConv.emitida && nfeCompraConv.nfe?.ambiente === 'producao';

  // ---- Contexto pós-venda (moto vendida + troca) ----
  const [estoqueMoto, setEstoqueMoto] = useState<any>(null);
  const [interesse, setInteresse] = useState<string | null>(null);
  const [contratoVendaGerado, setContratoVendaGerado] = useState(false);
  const [trocaAvaliacaoId, setTrocaAvaliacaoId] = useState<string>('');
  // Moto de troca de REPASSE: sem NF-e de entrada (troca) — 2026-10-15.
  const [trocaRepasse, setTrocaRepasse] = useState(false);
  // Troca com várias motos: a etapa de NF de entrada anda
  // uma moto por vez — trocaAvaliacaoId é a moto atual; a etapa só conclui quando
  // não restar nenhuma moto sem NF.
  const [trocaTotal, setTrocaTotal] = useState(0);
  const [trocaPosicao, setTrocaPosicao] = useState(0);
  const [trocaRestantes, setTrocaRestantes] = useState(0);
  const [recarregarTroca, setRecarregarTroca] = useState(0);

  const eh0km = estoqueMoto?.fonte === '0km';
  // Saída RENAVE: seminova própria (não consignada) — a avaliação da moto é
  // onde vive o estoque RENAVE (ver load abaixo).
  const saidaRenaveAv = estoqueMoto?.fonte === 'seminova' ? estoqueMoto?.avaliacao : null;
  // Venda de moto de REPASSE: sem saída RENAVE (não entrou no RENAVE) e a
  // transferência é finalizada sem NF (pedido do usuário, 2026-10-15). A NF-e de
  // venda é OPCIONAL (2026-12-03, mesma regra da NF de compra do repasse): fica no
  // checklist para quem quiser emitir, mas não conta para concluir o processo.
  const vendaRepasse = saidaRenaveAv?.tipo_aquisicao === 'repasse';
  const etapaOpcional = (etapa: string) => vendaRepasse && etapa === NF_VENDA;
  const temSaidaRenave = !!saidaRenaveAv && TIPOS_PROPRIA.includes(saidaRenaveAv.tipo_aquisicao) && !vendaRepasse;
  const tipoVenda = eh0km ? 'venda_0km' : 'venda_seminova';
  // Intermediação Parte 1 também tem a etapa NF-E DE VENDA no checklist
  // (mesmo padrão do Pós-Venda) — precisa do mesmo contexto (estoque/contrato/
  // NF-e) mesmo fora do fluxo normal (customEtapas).
  const hasNfVendaEtapa = isPosVenda || (customEtapas || []).includes(NF_VENDA);
  const nfeVenda = useNfeCompra(hasNfVendaEtapa ? atendimentoId : '', open && hasNfVendaEtapa, tipoVenda, 'atendimento');
  const nfeTroca = useNfeCompra(trocaAvaliacaoId, open && !!trocaAvaliacaoId, 'compra', 'avaliacao');
  // NF devolvida (pós-24h): o botão do checklist deve ficar vermelho igual à
  // cancelada, mesmo com a NF original ainda 'processada' (ver useNfeDevolvida).
  const nfeVendaDevolvida = useNfeDevolvida(tipoVenda, atendimentoId, nfeVenda.nfe?.created_at, open && hasNfVendaEtapa && nfeVenda.emitida && nfeVenda.nfe?.ambiente === 'producao');
  const nfeTrocaDevolvida = useNfeDevolvida('compra', trocaAvaliacaoId, nfeTroca.nfe?.created_at, open && !!trocaAvaliacaoId && nfeTroca.emitida && nfeTroca.nfe?.ambiente === 'producao');

  // Moto em demonstração (2026-12-09): é vendida pela empresa que enviou — a NF-e de venda
  // só libera depois do retorno da demonstração (Estoque > Transferir) e sai pelo CNPJ dela.
  const motoEmDemonstracao = !!estoqueMoto?.demonstracao_empresa_id && !estoqueMoto?.demonstracao_retorno_nfe_id;
  const podeEmitirNfeVenda =
    !!estoqueMoto && ['vendido', 'sinal'].includes(estoqueMoto.status) && contratoVendaGerado && !motoEmDemonstracao;

  const etapaNames = useMemo(() => {
    if (customEtapas) return customEtapas;
    if (eh0km) return etapas0km(interesse === 'trocar' && !!trocaAvaliacaoId && !trocaRepasse);
    const names = [...DEFAULT_ETAPAS];
    // Moto 0km: o ATPV-e (RENAVE) entra no lugar da transferência, antes do
    // PENDENTE (BOLETO).
    if (eh0km) {
      const i = names.indexOf(TRANSF_FINALIZADA);
      if (i >= 0) names.splice(i, 1);
      const p = names.indexOf('PENDENTE (BOLETO)');
      names.splice(p >= 0 ? p : names.length, 0, ATPV_E);
    }
    if (temSaidaRenave) {
      const t = names.indexOf(TRANSF_FINALIZADA);
      names.splice(t >= 0 ? t : names.length, 0, SAIDA_RENAVE);
    }
    if (estoqueMoto) {
      // NF-e depois da VISTORIA. Quando há troca, a NF-e de entrada (troca)
      // vem ANTES da NF-e de venda.
      const anchor = names.indexOf('VISTORIA');
      const pos = anchor >= 0 ? anchor + 1 : names.length;
      names.splice(pos, 0, NF_VENDA);
      if (interesse === 'trocar' && trocaAvaliacaoId && !trocaRepasse) names.splice(pos, 0, NF_TROCA);
    }
    return names;
  }, [customEtapas, estoqueMoto, eh0km, temSaidaRenave, vendaRepasse, interesse, trocaAvaliacaoId, trocaRepasse]);

  useEffect(() => {
    if (!open) return;
    let cancel = false;
    const load = async () => {
      setLoading(true);

      const names = customEtapas ? [...customEtapas] : [...DEFAULT_ETAPAS];
      let estMoto: any = null;
      let inter: string | null = null;
      let trocaAvId = '';
      let trocaEhRepasse = false;
      let trocaTot = 0;
      let trocaPos = 0;
      let trocaRest = 0;
      let contratoVenda = false;
      let avConsigId = '';
      let avConsig: any = null;

      if (hasConverterEtapa) {
        // Moto consignada vendida (Intermediação Parte 2) — acha a avaliação
        // de origem pelo mesmo caminho de sempre (motos_interesse ->
        // estoque_motos.avaliacao_id). Só seminova entra em consignação, não 0km.
        const { data: mi } = await supabase
          .from('motos_interesse')
          .select('estoque_moto_id, estoque_tipo')
          .eq('atendimento_id', atendimentoId)
          .not('estoque_moto_id', 'is', null)
          .limit(1)
          .maybeSingle();
        if ((mi as any)?.estoque_moto_id && (mi as any)?.estoque_tipo !== '0km') {
          const { data: em } = await supabase
            .from('estoque_motos')
            .select('avaliacao_id')
            .eq('id', (mi as any).estoque_moto_id)
            .maybeSingle();
          avConsigId = (em as any)?.avaliacao_id ?? '';
          if (avConsigId) {
            const { data: av } = await supabase
              .from('avaliacoes')
              .select(`id, placa, valor_consignacao_nota, avaliacao_consignacao, ${MARCA_MODELO_SELECT}`)
              .eq('id', avConsigId)
              .maybeSingle();
            avConsig = av ? flattenMarcaModelo(av as any) : null;
          }
        }
      }

      if (isPosVenda || hasNfVendaEtapa) {
        const [{ data: at }, { data: mi }, { data: contratos }] = await Promise.all([
          supabase.from('atendimentos_motos').select('interesse').eq('id', atendimentoId).maybeSingle(),
          supabase.from('motos_interesse').select('estoque_moto_id, estoque_tipo').eq('atendimento_id', atendimentoId)
            .not('estoque_moto_id', 'is', null).limit(1).maybeSingle(),
          supabase.from('contratos').select('id, ipva_tipo').eq('atendimento_id', atendimentoId),
        ]);
        inter = (at as any)?.interesse ?? null;
        contratoVenda = ((contratos as any[]) || []).some(c => (c.ipva_tipo ?? '') !== 'COMPRA');

        if ((mi as any)?.estoque_moto_id) {
          const eh0km = (mi as any).estoque_tipo === '0km';
          const cols = eh0km
            ? 'id, status, demonstracao_empresa_id, demonstracao_retorno_nfe_id, demonstracao_empresa:demonstracao_empresa_id(nome), bin_liberada, bin_liberada_em, renave_id_estoque, renave_estado, renave_atpv_numero, renave_atpv_url, renave_ultimo_erro, renave_atualizado_em'
            : 'id, status, demonstracao_empresa_id, demonstracao_retorno_nfe_id, demonstracao_empresa:demonstracao_empresa_id(nome), avaliacao:avaliacao_id(id, tipo_aquisicao, renave_id_estoque, renave_saida_em, renave_saida_ultimo_erro, renave_saida_atpv_numero)';
          const { data: em } = await (supabase as any)
            .from(eh0km ? 'estoque_motos_novas' : 'estoque_motos')
            .select(cols)
            .eq('id', (mi as any).estoque_moto_id)
            .maybeSingle();
          estMoto = em ? { ...(em as any), fonte: eh0km ? '0km' : 'seminova' } : null;
        }

        // Detecção de troca: a moto vendida (seminova própria/0km OU, achado
        // real 2026-09-30, uma consignada da Intermediação) pode ter vindo
        // acompanhada de outra entrando como parte de pagamento — não é
        // exclusividade do Pós-Venda normal.
        if ((isPosVenda || hasConverterEtapa) && inter === 'trocar') {
          const { data: tavs } = await supabase
            .from('avaliacoes')
            .select('id, tipo_aquisicao')
            .eq('atendimento_id', atendimentoId)
            .in('tipo_aquisicao', TIPOS_PROPRIA)
            .in('situacao', ['adquirida', 'estoque', 'oficina'])
            .order('created_at', { ascending: true });
          const todas = ((tavs as any[]) || []);
          // Repasse não tem NF de entrada: só as outras entram na sequência.
          const comNf = todas.filter((a) => a.tipo_aquisicao !== 'repasse');
          const candidatas = comNf.length ? comNf : todas.slice(0, 1);
          // Moto "feita" = NF de compra em produção.
          const { data: nfsTroca } = candidatas.length > 1
            ? await (supabase as any).from('nfe_entradas').select('avaliacao_id')
                .in('avaliacao_id', candidatas.map((a) => a.id))
                .eq('operacao', 'compra')
                .eq('status', 'processada').eq('ambiente', 'producao')
            : { data: [] as any[] };
          const feita = (id: string) => ((nfsTroca as any[]) || []).some((n) => n.avaliacao_id === id);
          // Moto atual = a primeira ainda sem NF; todas feitas → a última.
          const pendente = candidatas.findIndex((a) => !feita(a.id));
          const idxAtual = pendente >= 0 ? pendente : candidatas.length - 1;
          const atual = candidatas[idxAtual];
          trocaAvId = (atual as any)?.id ?? '';
          trocaEhRepasse = (atual as any)?.tipo_aquisicao === 'repasse';
          trocaTot = candidatas.length;
          trocaPos = idxAtual + 1;
          trocaRest = candidatas.filter((a) => a.id !== trocaAvId && !feita(a.id)).length;
        }

        if (isPosVenda && estMoto?.fonte === '0km') {
          names.splice(0, names.length, ...etapas0km(inter === 'trocar' && !!trocaAvId && !trocaEhRepasse));
        } else if (isPosVenda) {
          if (estMoto?.fonte === '0km') {
            // Moto 0km: ATPV-e (RENAVE) no lugar da transferência, antes do
            // PENDENTE (BOLETO).
            const i = names.indexOf(TRANSF_FINALIZADA);
            if (i >= 0) names.splice(i, 1);
            const p = names.indexOf('PENDENTE (BOLETO)');
            names.splice(p >= 0 ? p : names.length, 0, ATPV_E);
          }

          const estRepasse = estMoto?.fonte === 'seminova' && estMoto.avaliacao?.tipo_aquisicao === 'repasse';
          if (estMoto?.fonte === 'seminova' && estMoto.avaliacao && TIPOS_PROPRIA.includes(estMoto.avaliacao.tipo_aquisicao) && !estRepasse) {
            const t = names.indexOf(TRANSF_FINALIZADA);
            names.splice(t >= 0 ? t : names.length, 0, SAIDA_RENAVE);
          }

          if (estMoto) {
            // NF_VENDA e o que vem antes dela (troca) ainda
            // não existem na lista dinâmica — ancora depois da VISTORIA.
            const anchor = names.indexOf('VISTORIA');
            const pos = anchor >= 0 ? anchor + 1 : names.length;
            names.splice(pos, 0, NF_VENDA);
            if (inter === 'trocar' && trocaAvId && !trocaEhRepasse) names.splice(pos, 0, NF_TROCA);
          }
        } else if (hasConverterEtapa && trocaAvId) {
          // Intermediação (moto consignada vendida) com troca: NF-E DE VENDA
          // já vem fixa em customEtapas — insere a NF de entrada (troca) logo
          // antes dela (mesmo lugar de sempre, ver bloco acima), nunca
          // reaproveitando as etapas "NF-E DE COMPRA"/"DEVOLUÇÃO SIMBÓLICA"
          // (essas são da conversão da PRÓPRIA consignada, não da moto que
          // entra como parte de pagamento).
          const pos = names.indexOf(NF_VENDA);
          names.splice(pos >= 0 ? pos : names.length, 0, NF_TROCA);
        }
      }

      const { data } = await supabase
        .from('pos_venda_processos')
        .select('id, etapa, concluida, data_conclusao')
        .eq('atendimento_id', atendimentoId);

      if (cancel) return;

      setEstoqueMoto(estMoto);
      setInteresse(inter);
      setContratoVendaGerado(contratoVenda);
      setTrocaAvaliacaoId(trocaAvId);
      setTrocaRepasse(trocaEhRepasse);
      setTrocaTotal(trocaTot);
      setTrocaPosicao(trocaPos);
      setTrocaRestantes(trocaRest);
      setAvaliacaoConsignadaId(avConsigId);
      setAvaliacaoConsignada(avConsig);

      const map: Record<string, EtapaData> = {};
      if (data) {
        for (const d of data) map[d.etapa] = d as EtapaData;
      }
      const built = names.map(e => map[e] || { etapa: e, concluida: false, data_conclusao: null });
      // BIN liberada no Estoque antes desta etapa existir (menu BIN antigo):
      // a etapa já abre marcada, com a data gravada no estoque (se houver).
      const binEst = estMoto?.fonte === '0km' && !!(estMoto as any)?.bin_liberada;
      const built2 = built.map((b: any) => (b.etapa === BIN_0KM && binEst && !b.concluida
        ? { ...b, concluida: true, data_conclusao: b.data_conclusao ?? (estMoto as any)?.bin_liberada_em ?? null }
        : b));
      binInicialRef.current = !!built2.find((b: any) => b.etapa === BIN_0KM)?.concluida;
      setEtapas(built2);
      const salvas: Record<string, string | null> = {};
      built2.forEach((b: any) => { salvas[b.etapa] = (b.concluida || b.data_conclusao) ? (b.data_conclusao ?? null) : null; });
      setDatasSalvas(salvas);
      setLoading(false);
    };
    load();
    return () => { cancel = true; };
  }, [open, atendimentoId, customEtapas, isPosVenda, recarregarTroca]);

  // Carrega a NF-e ao abrir.
  useEffect(() => {
    if (open && hasNfVendaEtapa) nfeVenda.carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, atendimentoId, hasNfVendaEtapa]);
  useEffect(() => {
    if (open && trocaAvaliacaoId) nfeTroca.carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, trocaAvaliacaoId]);
  useEffect(() => {
    if (open && avaliacaoConsignadaId) {
      nfeConsignacaoConv.carregar();
      nfeDevolucaoConv.carregar();
      nfeCompraConv.carregar();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, avaliacaoConsignadaId]);

  // ATPV-e (só moto 0km, via RENAVE). "Emitido" = tem numeroAtpv gravado.
  const is0km = (estoqueMoto as any)?.fonte === '0km';
  const atpvEmitido = !!(estoqueMoto as any)?.renave_atpv_numero;
  const atpvErro = !atpvEmitido && !!(estoqueMoto as any)?.renave_ultimo_erro;
  const saidaRenaveFeita = !!saidaRenaveAv?.renave_saida_em;
  const saidaRenaveErro = !saidaRenaveFeita && !!saidaRenaveAv?.renave_saida_ultimo_erro;
  // A saída/ATPV-e no RENAVE exige a NF-e de venda autorizada em produção —
  // a opção fica travada (sem clicar, sem tooltip) até lá.
  const nfVendaProducao = nfeVenda.emitida && nfeVenda.nfe?.ambiente === 'producao';
  // Estado da BIN ao abrir — pra registrar no histórico do estoque só quando muda.
  const binInicialRef = React.useRef(false);
  // EMPLACAMENTO/TRANSFERÊNCIA (0km): todas as NF-e (troca e venda) emitidas. O ATPV-e não
  // trava mais (pedido do usuário, 2026-12-07): a transferência pode ser marcada após a NF-e.
  const temNfTrocaEtapa = etapaNames.includes(NF_TROCA);
  const pendenciasEmplacamento: string[] = [];
  if (temNfTrocaEtapa && !(nfeTroca.emitida && nfeTroca.nfe?.ambiente === 'producao' && trocaRestantes === 0)) pendenciasEmplacamento.push('NF-e de entrada (troca)');
  if (!nfVendaProducao) pendenciasEmplacamento.push('NF-e de venda em produção');
  const podeEmplacar = pendenciasEmplacamento.length === 0;

  const nfEmitidaDe = (etapa: string) =>
    etapa === NF_VENDA ? nfeVenda.emitida
    : etapa === NF_TROCA ? nfeTroca.emitida && trocaRestantes === 0
    : (etapa === ATPV_E && is0km) ? atpvEmitido
    : etapa === SAIDA_RENAVE ? saidaRenaveFeita
    : etapa === DEVOLUCAO_CONSIGNACAO ? devolucaoConvProducaoOk
    : etapa === NF_COMPRA_CONSIGNACAO ? converterConcluido
    : false;
  // Etapas "automáticas" (sem checkbox, marcadas por estado externo).
  const isNfEtapa = (etapa: string) =>
    etapa === NF_VENDA || etapa === NF_TROCA || (etapa === ATPV_E && is0km) || etapa === SAIDA_RENAVE || etapa === DEVOLUCAO_CONSIGNACAO || etapa === NF_COMPRA_CONSIGNACAO;

  const bloqueiaEmplacamento = (etapa: string) => {
    if (etapa !== EMPLACAMENTO_0KM || podeEmplacar) return false;
    toast.error(`Antes do emplacamento/transferência: ${pendenciasEmplacamento.join(', ')}.`);
    return true;
  };

  const toggleEtapa = (etapa: string, checked: boolean) => {
    if (checked && bloqueiaEmplacamento(etapa)) return;
    if (isNfEtapa(etapa)) return; // estado dirigido pela emissão da NF-e
    // Pedido do usuário, 2026-09-30: achados 4 casos com TRANSFERÊNCIA
    // FINALIZADA marcada sem NF-e de venda emitida — trava aqui em vez de só
    // deixar visível no checklist.
    if (etapa === TRANSF_FINALIZADA && checked && !nfVendaProducao && !vendaRepasse) {
      toast.error('Emita a NF-e de venda em produção antes de marcar a transferência como finalizada.');
      return;
    }
    setEtapas(prev =>
      prev.map(e =>
        e.etapa === etapa
          ? { ...e, concluida: checked, data_conclusao: checked ? (e.data_conclusao || new Date().toISOString()) : null }
          : e
      )
    );
  };

  const setDate = (etapa: string, date: Date | undefined) => {
    if (!date) return;
    if (bloqueiaEmplacamento(etapa)) return;
    setEtapas(prev =>
      prev.map(e => {
        if (e.etapa !== etapa) return e;
        const existing = e.data_conclusao ? new Date(e.data_conclusao) : new Date();
        date.setHours(existing.getHours(), existing.getMinutes());
        return { ...e, data_conclusao: date.toISOString(), concluida: true };
      })
    );
  };

  const setTime = (etapa: string, hours: number, minutes: number) => {
    if (bloqueiaEmplacamento(etapa)) return;
    setEtapas(prev =>
      prev.map(e => {
        if (e.etapa !== etapa) return e;
        const d = e.data_conclusao ? new Date(e.data_conclusao) : new Date();
        d.setHours(hours, minutes);
        return { ...e, data_conclusao: d.toISOString(), concluida: true };
      })
    );
  };

  // Parte 2 da Intermediação: a previsão de pagamento só é exibida (data das formas de pagamento).
  const previsaoPelasFormas = !!showContratoConsignante;

  const clearDate = (etapa: string) => {
    setEtapas(prev =>
      prev.map(e =>
        e.etapa === etapa ? { ...e, data_conclusao: null, concluida: false } : e
      )
    );
  };

  const handleSave = async () => {
    if (vendaBloqueadaAprovacao) {
      toast.error('Venda aguardando aprovação de um master — não é possível avançar o processo.');
      return;
    }
    setSaving(true);
    try {
      // Intermediação Parte 2: a PREVISÃO DE PAGAMENTO vem das formas de pagamento do contrato do
      // consignante (gerar-compromissos-proposta grava a etapa) — o processo não grava por cima.
      const rows = etapas.filter(e => !(previsaoPelasFormas && e.etapa === 'PREVISÃO DE PAGAMENTO')).map(e => ({
        id: e.id,
        atendimento_id: atendimentoId,
        etapa: e.etapa,
        concluida: isNfEtapa(e.etapa) ? nfEmitidaDe(e.etapa) : e.concluida,
        data_conclusao: e.etapa === NF_VENDA
          ? (nfeVenda.nfe?.data_emissao ?? null)
          : e.etapa === NF_TROCA
            ? (nfeTroca.nfe?.data_emissao ?? null)
            : e.etapa === DEVOLUCAO_CONSIGNACAO
                ? (nfeDevolucaoConv.nfe?.data_emissao ?? null)
                : e.etapa === NF_COMPRA_CONSIGNACAO
                  ? (nfeCompraConv.nfe?.data_emissao ?? null)
                  : e.etapa === ATPV_E
                    ? ((estoqueMoto as any)?.renave_atualizado_em ?? null)
                    : e.etapa === SAIDA_RENAVE
                      ? (saidaRenaveAv?.renave_saida_em ?? null)
                      : e.data_conclusao,
      }));

      const { error: persistError } = await persistChecklistRows({
        table: 'pos_venda_processos',
        rows,
        historico: {
          entityType: 'pos_venda',
          entityId: atendimentoId,
          userId: user?.id ?? null,
          userName: userName || user?.email || null,
          ignorarEtapas: etapas.filter(e => isNfEtapa(e.etapa)).map(e => e.etapa),
        },
      });

      if (persistError) {
        toast.error('Erro ao salvar checks: ' + persistError.message);
        return;
      }

      // LIBERAÇÃO DA BIN (0km): o estoque é atualizado pelo trigger; aqui só
      // registra a mudança no histórico da moto, com quem marcou.
      const binEtapa = is0km ? etapas.find(e => e.etapa === BIN_0KM) : undefined;
      if (binEtapa && !!binEtapa.concluida !== binInicialRef.current && (estoqueMoto as any)?.id) {
        await supabase.from('status_history').insert({
          entity_id: (estoqueMoto as any).id,
          entity_type: 'estoque',
          status: binEtapa.concluida ? 'BIN LIBERADA' : 'BIN PENDENTE',
          changed_by: user?.id || null,
          changed_by_name: userName || null,
        });
        binInicialRef.current = !!binEtapa.concluida;
      }

      // O compromisso a pagar do consignante não nasce mais aqui (2026-12-09): é gerado e atualizado
      // pelo contrato do consignante, a cada mudança nas formas de pagamento (ContratoConsignanteDialog).

      // Determine status
      let newStatus = 'em_aberto';
      const anyConcluida = etapas.some(e => (isNfEtapa(e.etapa) ? nfEmitidaDe(e.etapa) : e.concluida));

      if (statusRules) {
        const concludedEtapa = statusRules.concluded ? etapas.find(e => e.etapa === statusRules.concluded)?.concluida : false;
        const specialEtapa = statusRules.special ? etapas.find(e => e.etapa === statusRules.special!.etapa)?.concluida : false;

        if (concludedEtapa) {
          const previsaoEtapa = etapas.find(e => e.etapa === 'PREVISÃO DE PAGAMENTO');
          if (previsaoEtapa?.data_conclusao) {
            const previsaoDate = new Date(previsaoEtapa.data_conclusao);
            const oneDayAfter = new Date(previsaoDate.getTime() + 24 * 60 * 60 * 1000);
            if (new Date() >= oneDayAfter) {
              newStatus = 'concluido';
            } else {
              newStatus = 'autorizacao_pagamento';
            }
          } else {
            newStatus = 'autorizacao_pagamento';
          }
        } else if (specialEtapa && statusRules.special) {
          newStatus = statusRules.special.status;
        } else if (anyConcluida) {
          newStatus = statusRules.default || 'em_andamento';
        }
      } else {
        // Default pos-venda behavior — a última etapa finaliza o processo:
        // 0km encerra no EMPLACAMENTO/TRANSFERÊNCIA (após as NF-e); seminova na TRANSFERÊNCIA
        // FINALIZADA (checkbox manual).
        const finalConcluido = is0km
          ? (podeEmplacar && !!etapas.find(e => e.etapa === EMPLACAMENTO_0KM)?.concluida)
          : !!etapas.find(e => e.etapa === TRANSF_FINALIZADA)?.concluida;
        const docDespachante = etapas.find(e => e.etapa === 'DOCUMENTAÇÃO COM DESPACHANTE')?.concluida;

        if (finalConcluido) {
          newStatus = 'concluido';
        } else if (docDespachante) {
          newStatus = 'doc_despachante';
        } else if (anyConcluida) {
          newStatus = 'em_andamento';
        }
      }

      const { error: updateError } = await supabase
        .from('atendimentos_motos')
        .update({ [statusField]: newStatus } as any)
        .eq('id', atendimentoId);

      if (updateError) {
        toast.error('Erro ao atualizar status: ' + updateError.message);
        return;
      }

      toast.success('Processo salvo com sucesso!');
      onStatusChanged?.(newStatus);
      onOpenChange(false);
    } catch {
      toast.error('Erro ao salvar processo');
    } finally {
      setSaving(false);
    }
  };

  // Contador do processo: só as etapas obrigatórias (opcional não trava "Concluído").
  const concluidas = etapas.filter(e => !etapaOpcional(e.etapa)).filter(e => (isNfEtapa(e.etapa) ? nfEmitidaDe(e.etapa) : e.concluida)).length;
  const totalEtapas = etapaNames.filter(e => !etapaOpcional(e)).length;
  const statusLabel = concluidas === totalEtapas ? 'CONCLUÍDO' : 'EM ABERTO';

  // Contrato do consignante abre ocupando a tela (não como pop-up dentro do processo).
  if (showContratoConsignante && contratoConsignanteOpen) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto">
          <ContratoConsignanteDialog
            open
            onOpenChange={setContratoConsignanteOpen}
            atendimentoId={atendimentoId}
            onSaved={onContratoSaved}
          />
        </DialogContent>
      </Dialog>
    );
  }

  // Devolução simbólica / compra (Intermediação Parte 2) — mesma tela usada
  // antes na avaliação (ConverterConsignacaoDialog), agora aberta como etapa
  // do processo. O componente já tem seu próprio <Dialog>, então troca de
  // lugar com o popup do processo (mesma ideia do contrato do consignante
  // acima) em vez de aninhar um Dialog dentro do outro.
  if (hasConverterEtapa && converterConsignacaoOpen && avaliacaoConsignada) {
    return (
      <ConverterConsignacaoDialog
        open
        onOpenChange={setConverterConsignacaoOpen}
        avaliacao={avaliacaoConsignada}
        onConcluido={() => { nfeCompraConv.carregar(); nfeDevolucaoConv.carregar(); }}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn('max-h-[85vh] overflow-y-auto', showContratoConsignante ? 'max-w-4xl' : 'max-w-3xl')}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-primary" /> Processo
          </DialogTitle>
        </DialogHeader>

        {showContratoConsignante && (
          <div className="w-max mx-auto flex items-center rounded-md bg-muted p-1 text-muted-foreground mb-1">
            {([['processo', 'Processo'], ['abatimentos', 'Abatimentos']] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => setAba(v)}
                className={cn('inline-flex items-center justify-center whitespace-nowrap rounded-sm px-5 py-1.5 text-sm font-medium transition-all focus-visible:outline-none', aba === v ? 'bg-primary text-primary-foreground shadow-sm' : 'hover:text-foreground')}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {showContratoConsignante && aba === 'abatimentos' ? (
          <div className="pt-2">
            <AbatimentosPanel avaliacaoId={avaliacaoAbatId} semAvaliacaoMsg="Moto consignada sem avaliação vinculada a esta venda." />
          </div>
        ) : loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-1">
            <div className="text-center mb-4">
              <Badge variant="outline" className="text-xs">
                {statusLabel} ({concluidas}/{totalEtapas})
              </Badge>
            </div>

            {etapas.map((e, idx) => {
              const isPrevisaoPagamento = e.etapa === 'PREVISÃO DE PAGAMENTO';
              const isEntregaMoto = e.etapa === 'ENTREGA DA MOTO';
              const isDateOnly = isPrevisaoPagamento || isEntregaMoto;
              const isNfVenda = e.etapa === NF_VENDA;
              const isNfTroca = e.etapa === NF_TROCA;
              const isAtpv = e.etapa === ATPV_E;
              const isAtpvAuto = isAtpv && is0km;   // 0km: emitido via RENAVE (sem checkbox)
              const isDevolucaoConsignacao = e.etapa === DEVOLUCAO_CONSIGNACAO;
              const isNfCompraConsignacao = e.etapa === NF_COMPRA_CONSIGNACAO;
              const isSaidaRenave = e.etapa === SAIDA_RENAVE;
              const isEmplacamento = e.etapa === EMPLACAMENTO_0KM && is0km;
              const emplacamentoTravado = isEmplacamento && !podeEmplacar && !e.concluida;
              const isNf = isNfVenda || isNfTroca || isAtpvAuto || isSaidaRenave || isDevolucaoConsignacao || isNfCompraConsignacao;
              const nfeObj = isNfVenda ? nfeVenda : isNfTroca ? nfeTroca
                : isDevolucaoConsignacao ? nfeDevolucaoConv : isNfCompraConsignacao ? nfeCompraConv : null;
              const nfeObjDevolvida = isNfVenda ? nfeVendaDevolvida : isNfTroca ? nfeTrocaDevolvida : false;
              // O que falta para liberar o botão de emissão desta etapa — as mesmas
              // condições do disabled dos botões abaixo, mostradas sob o nome da etapa.
              const pendenciasEtapa: string[] = [];
              if (isNfVenda && !nfeVenda.emitida && !nfeVenda.pendente) {
                if (vendaBloqueadaAprovacao) pendenciasEtapa.push('Aprovação da venda pelo gestor');
                if (!estoqueMoto) pendenciasEtapa.push('Moto do estoque vinculada à venda');
                else if (!['vendido', 'sinal'].includes(estoqueMoto.status)) pendenciasEtapa.push('Moto marcada como vendida');
                if (!contratoVendaGerado) pendenciasEtapa.push('Proposta de venda gerada');
                if (motoEmDemonstracao) pendenciasEtapa.push(`Retorno da demonstração (Estoque > Transferir); a NF-e sai pela ${estoqueMoto?.demonstracao_empresa?.nome || 'empresa dona'}`);
              }
              if (isNfTroca && !nfeTroca.emitida && !nfeTroca.pendente && vendaBloqueadaAprovacao) {
                pendenciasEtapa.push('Aprovação da venda pelo gestor');
              }
              if (isAtpvAuto && !atpvEmitido && !nfVendaProducao) pendenciasEtapa.push('NF-e de venda em produção');
              const nfMarcada = isAtpvAuto
                ? atpvEmitido
                : isSaidaRenave
                  ? saidaRenaveFeita
                : isDevolucaoConsignacao
                  ? devolucaoConvProducaoOk
                : isNfCompraConsignacao
                  ? converterConcluido
                  // Troca com várias motos: a NF de entrada só fica marcada
                  // quando não restar moto sem NF.
                  : (isNf ? !!nfeObj?.emitida && !(isNfTroca && trocaRestantes > 0) : false);
              const previsaoSoLeitura = isPrevisaoPagamento && previsaoPelasFormas;
              const dataBloqueada = !isNf && !!e.data_conclusao && e.data_conclusao === datasSalvas[e.etapa];
              const dateFmt = isDateOnly ? 'dd/MM/yyyy' : 'dd/MM/yyyy HH:mm';
              return (
              <React.Fragment key={e.etapa}>
                {idx > 0 && <Separator />}
                <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3 py-3">
                  {isPrevisaoPagamento ? (
                    <div className="w-4" />
                  ) : (
                    <Checkbox
                      checked={isNf ? nfMarcada : e.concluida}
                      disabled={isNf || emplacamentoTravado || dataBloqueada}
                      onCheckedChange={(checked) => toggleEtapa(e.etapa, !!checked)}
                    />
                  )}
                  <div className="min-w-0">
                    <p className={`text-sm font-semibold uppercase ${(isNf ? nfMarcada : e.concluida) || (isPrevisaoPagamento && e.data_conclusao) ? 'text-foreground' : 'text-muted-foreground'}`}>
                      {e.etapa}
                      {etapaOpcional(e.etapa) && (
                        <span className="ml-1.5 text-[11px] font-normal normal-case text-muted-foreground">(opcional)</span>
                      )}
                      {isNfTroca && trocaTotal > 1 && (
                        <span className="ml-1 normal-case font-normal text-muted-foreground">— moto {trocaPosicao} de {trocaTotal}</span>
                      )}
                    </p>
                    {isNfTroca && trocaRestantes > 0 && nfeObj?.emitida && (
                      <Button
                        variant="link" size="sm" className="h-auto p-0 text-xs"
                        onClick={() => setRecarregarTroca((c) => c + 1)}
                      >
                        Ir para a próxima moto da troca ({trocaRestantes} restante{trocaRestantes > 1 ? 's' : ''})
                      </Button>
                    )}
                    {isNf && nfeObj?.emitida && (nfeObj.nfe?.numero || nfeObj.nfe?.serie) && (
                      <p className="text-xs text-muted-foreground">
                        Nº {nfeObj.nfe?.numero || '-'} / Série {nfeObj.nfe?.serie || '-'}
                      </p>
                    )}
                    {isAtpvAuto && atpvEmitido && (estoqueMoto as any)?.renave_atpv_numero && (
                      <p className="text-xs text-muted-foreground">
                        Nº {(estoqueMoto as any).renave_atpv_numero}
                      </p>
                    )}
                    {isSaidaRenave && saidaRenaveFeita && saidaRenaveAv?.renave_saida_atpv_numero && (
                      <p className="text-xs text-muted-foreground">
                        ATPV-e Nº {saidaRenaveAv.renave_saida_atpv_numero}
                      </p>
                    )}
                    {isSaidaRenave && saidaRenaveErro && (
                      <p className="text-xs text-destructive flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        {saidaRenaveAv.renave_saida_ultimo_erro}
                      </p>
                    )}
                    {pendenciasEtapa.length > 0 && (
                      <p className="text-xs text-amber-700 flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        <span>Pendente: {pendenciasEtapa.join(' · ')}</span>
                      </p>
                    )}
                    {isNfVenda && nfeVenda.erro && (
                      <p className="text-xs text-destructive flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        {nfeVenda.nfe?.erro_mensagem || 'Falha na emissão da NF-e'}
                      </p>
                    )}
                    {isNfTroca && nfeTroca.erro && (
                      <p className="text-xs text-destructive flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        {nfeTroca.nfe?.erro_mensagem || 'Falha na emissão da NF-e'}
                      </p>
                    )}
                    {isDevolucaoConsignacao && nfeDevolucaoConv.erro && (
                      <p className="text-xs text-destructive flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        {nfeDevolucaoConv.nfe?.erro_mensagem || 'Falha na emissão da NF-e'}
                      </p>
                    )}
                    {isNfCompraConsignacao && nfeCompraConv.erro && (
                      <p className="text-xs text-destructive flex items-start gap-1 mt-0.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                        {nfeCompraConv.nfe?.erro_mensagem || 'Falha na emissão da NF-e'}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2">
                  {isNfVenda && !nfeVenda.emitida ? (
                    nfeVenda.pendente ? (
                      <>
                        <Badge variant="outline" className="gap-1.5 text-xs">
                          <Loader2 className="h-3 w-3 animate-spin" /> Emitindo NF-e…
                        </Badge>
                        <Button variant="ghost" size="sm" className="h-9 gap-1.5" disabled={nfeVenda.loading} onClick={nfeVenda.consultar}>
                          <RefreshCw className={`h-4 w-4 ${nfeVenda.loading ? 'animate-spin' : ''}`} /> Atualizar
                        </Button>
                      </>
                    ) : nfeVenda.erro ? (
                      <Button
                        variant="outline" size="sm"
                        className="h-9 gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={!podeEmitirNfeVenda || nfeVenda.loading || vendaBloqueadaAprovacao}
                        onClick={() => onEmitirNfe?.()}
                      >
                        <RefreshCw className="h-4 w-4" /> Tentar novamente
                      </Button>
                    ) : (
                      <Button
                        variant={podeEmitirNfeVenda ? 'default' : 'outline'} size="sm"
                        className={cn('h-9 gap-2 text-sm', nfeBotaoClasse(nfeVenda.nfe))}
                        disabled={!podeEmitirNfeVenda || nfeVenda.loading || vendaBloqueadaAprovacao}
                        title={podeEmitirNfeVenda ? undefined : 'Disponível após a venda e o contrato gerado'}
                        onClick={() => onEmitirNfe?.()}
                      >
                        <FileText className="h-4 w-4" /> {nfeVenda.cancelada ? 'Reemitir NF-e' : 'Emitir NF-e'}
                      </Button>
                    )
                  ) : isNfTroca && !nfeTroca.emitida ? (
                    nfeTroca.pendente ? (
                      <>
                        <Badge variant="outline" className="gap-1.5 text-xs">
                          <Loader2 className="h-3 w-3 animate-spin" /> Emitindo NF-e…
                        </Badge>
                        <Button variant="ghost" size="sm" className="h-9 gap-1.5" disabled={nfeTroca.loading} onClick={nfeTroca.consultar}>
                          <RefreshCw className={`h-4 w-4 ${nfeTroca.loading ? 'animate-spin' : ''}`} /> Atualizar
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant={nfeTroca.erro ? 'outline' : 'default'} size="sm"
                        className={cn(
                          'h-9 gap-2 text-sm',
                          nfeTroca.erro ? 'border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive' : nfeBotaoClasse(nfeTroca.nfe),
                        )}
                        disabled={!trocaAvaliacaoId || nfeTroca.loading || vendaBloqueadaAprovacao}
                        onClick={() => trocaAvaliacaoId && onEmitirNfeTroca?.(trocaAvaliacaoId)}
                      >
                        {nfeTroca.erro ? <RefreshCw className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                        {nfeTroca.erro ? 'Tentar novamente' : nfeTroca.cancelada ? 'Reemitir NF-e' : 'Emitir NF-e'}
                      </Button>
                    )
                  ) : isAtpvAuto ? (
                    atpvEmitido ? (
                      <span className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
                        <Button
                          size="sm" className="h-7 w-24 gap-1 justify-center text-white bg-emerald-600 hover:bg-emerald-700"
                          onClick={() => onEmitirAtpv?.()}
                        >
                          <FileText className="h-3.5 w-3.5" /> ATPV-e
                        </Button>
                        {(estoqueMoto as any)?.renave_atualizado_em && (
                          <>
                            <CalendarIcon className="h-4 w-4 shrink-0" />
                            {format(new Date((estoqueMoto as any).renave_atualizado_em), 'dd/MM/yyyy HH:mm', { locale: ptBR })}
                          </>
                        )}
                      </span>
                    ) : (
                      <Button
                        variant={atpvErro ? 'outline' : 'default'} size="sm"
                        className={cn(
                          'h-9 gap-2 text-sm',
                          atpvErro && 'border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive',
                        )}
                        disabled={!nfVendaProducao}
                        onClick={() => onEmitirAtpv?.()}
                      >
                        {atpvErro ? <RefreshCw className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                        {atpvErro ? 'Tentar novamente' : 'Emitir ATPV-e'}
                      </Button>
                    )
                  ) : isSaidaRenave ? (
                    saidaRenaveFeita ? (
                      <span className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
                        <Button
                          size="sm" className="h-7 w-24 gap-1 justify-center text-white bg-emerald-600 hover:bg-emerald-700"
                          onClick={() => onAbrirSaidaRenave?.()}
                        >
                          <PackageMinus className="h-3.5 w-3.5" /> Saída
                        </Button>
                        <CalendarIcon className="h-4 w-4 shrink-0" />
                        {format(new Date(saidaRenaveAv.renave_saida_em), 'dd/MM/yyyy HH:mm', { locale: ptBR })}
                      </span>
                    ) : !saidaRenaveAv?.renave_id_estoque ? (
                      <span
                        className="text-sm text-muted-foreground text-right"
                        title="A saída só é possível depois da entrada no RENAVE (Pós-Compra da moto)"
                      >
                        Moto sem entrada no RENAVE
                      </span>
                    ) : (
                      // Pré-requisitos (estoque CONFIRMADO, NF-e de venda em produção
                      // etc.) ficam listados na própria tela da saída.
                      <Button
                        variant={saidaRenaveErro ? 'outline' : 'default'} size="sm"
                        className={cn(
                          'h-9 gap-2 text-sm',
                          saidaRenaveErro && 'border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive',
                        )}
                        disabled={vendaBloqueadaAprovacao}
                        onClick={() => onAbrirSaidaRenave?.()}
                      >
                        {saidaRenaveErro ? <RefreshCw className="h-4 w-4" /> : <PackageMinus className="h-4 w-4" />}
                        {saidaRenaveErro ? 'Tentar novamente' : 'Saída'}
                      </Button>
                    )
                  ) : isDevolucaoConsignacao ? (
                    devolucaoConvProducaoOk ? (
                      <span className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
                        <Button
                          variant={nfeDevolucaoConv.erro ? 'outline' : 'default'} size="sm"
                          className={cn(
                            'h-7 w-28 gap-1 justify-center',
                            nfeDevolucaoConv.erro ? 'border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive' : nfeBotaoClasse(nfeDevolucaoConv.nfe),
                          )}
                          onClick={() => setConverterConsignacaoOpen(true)}
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" /> Devolução
                        </Button>
                        <CalendarIcon className="h-4 w-4 shrink-0" />
                        {nfeDevolucaoConv.nfe?.data_emissao ? format(new Date(nfeDevolucaoConv.nfe.data_emissao), 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '—'}
                      </span>
                    ) : !avaliacaoConsignadaId ? (
                      <span className="text-sm text-muted-foreground">Moto de estoque não encontrada</span>
                    ) : !consignacaoEmProducao ? (
                      <span
                        className="text-sm text-muted-foreground text-right"
                        title="Fiscalmente só dá pra devolver referenciando uma NF-e de consignação com valor fiscal real"
                      >
                        Aguardando NF de consignação em produção
                      </span>
                    ) : nfeDevolucaoConv.pendente ? (
                      <>
                        <Badge variant="outline" className="gap-1.5 text-xs">
                          <Loader2 className="h-3 w-3 animate-spin" /> Emitindo NF-e…
                        </Badge>
                        <Button variant="ghost" size="sm" className="h-9 gap-1.5" disabled={nfeDevolucaoConv.loading} onClick={nfeDevolucaoConv.consultar}>
                          <RefreshCw className={`h-4 w-4 ${nfeDevolucaoConv.loading ? 'animate-spin' : ''}`} /> Atualizar
                        </Button>
                      </>
                    ) : nfeDevolucaoConv.erro ? (
                      <Button
                        variant="outline" size="sm"
                        className="h-9 gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={nfeDevolucaoConv.loading}
                        onClick={() => setConverterConsignacaoOpen(true)}
                      >
                        <RefreshCw className="h-4 w-4" /> Tentar novamente
                      </Button>
                    ) : (
                      <Button
                        variant="default" size="sm"
                        className={cn('h-9 gap-2 text-sm', nfeBotaoClasse(nfeDevolucaoConv.nfe))}
                        onClick={() => setConverterConsignacaoOpen(true)}
                      >
                        <ArrowLeftRight className="h-4 w-4" /> Devolução Simbólica
                      </Button>
                    )
                  ) : isNfCompraConsignacao ? (
                    converterConcluido ? (
                      <span className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
                        <Button
                          variant={nfeCompraConv.erro ? 'outline' : 'default'} size="sm"
                          className={cn(
                            'h-7 w-28 gap-1 justify-center',
                            nfeCompraConv.erro ? 'border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive' : nfeBotaoClasse(nfeCompraConv.nfe),
                          )}
                          onClick={() => setConverterConsignacaoOpen(true)}
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5" /> Compra
                        </Button>
                        <CalendarIcon className="h-4 w-4 shrink-0" />
                        {nfeCompraConv.nfe?.data_emissao ? format(new Date(nfeCompraConv.nfe.data_emissao), 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '—'}
                      </span>
                    ) : !avaliacaoConsignadaId ? (
                      <span className="text-sm text-muted-foreground">Moto de estoque não encontrada</span>
                    ) : !devolucaoConvProducaoOk ? (
                      <span className="text-sm text-muted-foreground text-right">
                        Disponível após a devolução simbólica autorizada em produção
                      </span>
                    ) : nfeCompraConv.pendente ? (
                      <>
                        <Badge variant="outline" className="gap-1.5 text-xs">
                          <Loader2 className="h-3 w-3 animate-spin" /> Emitindo NF-e…
                        </Badge>
                        <Button variant="ghost" size="sm" className="h-9 gap-1.5" disabled={nfeCompraConv.loading} onClick={nfeCompraConv.consultar}>
                          <RefreshCw className={`h-4 w-4 ${nfeCompraConv.loading ? 'animate-spin' : ''}`} /> Atualizar
                        </Button>
                      </>
                    ) : nfeCompraConv.erro ? (
                      <Button
                        variant="outline" size="sm"
                        className="h-9 gap-1.5 border-destructive text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={nfeCompraConv.loading}
                        onClick={() => setConverterConsignacaoOpen(true)}
                      >
                        <RefreshCw className="h-4 w-4" /> Tentar novamente
                      </Button>
                    ) : (
                      <Button
                        variant="default" size="sm"
                        className={cn('h-9 gap-2 text-sm', nfeBotaoClasse(nfeCompraConv.nfe))}
                        onClick={() => setConverterConsignacaoOpen(true)}
                      >
                        <ArrowLeftRight className="h-4 w-4" /> Emitir Compra
                      </Button>
                    )
                  ) : emplacamentoTravado ? (
                    <span className="text-sm text-muted-foreground text-right">Aguardando NF-e e ATPV-e</span>
                  ) : isNf ? (
                    <span className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap">
                      {/* Venda e Entrada (troca): abre a página de emissão da NF-e
                          (lá dentro tem o Baixar DANFE / cancelar / reemitir) —
                          não o DANFE direto aqui. */}
                      <Button
                        size="sm" className={cn('h-7 w-28 gap-1 justify-center', nfeBotaoClasse(nfeObj?.nfe, nfeObjDevolvida))}
                        onClick={() => (
                          isNfTroca ? (trocaAvaliacaoId && onEmitirNfeTroca?.(trocaAvaliacaoId))
                          : onEmitirNfe?.()
                        )}
                      >
                        <FileText className="h-3.5 w-3.5" /> NF-e
                      </Button>
                      <CalendarIcon className="h-4 w-4 shrink-0" />
                      {nfeObj?.nfe?.data_emissao ? format(new Date(nfeObj.nfe.data_emissao), 'dd/MM/yyyy HH:mm', { locale: ptBR }) : '—'}
                    </span>
                  ) : previsaoSoLeitura ? (
                    <span
                      className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap"
                      title="Definida pela data das formas de pagamento do contrato do consignante"
                    >
                      <CalendarIcon className="h-4 w-4 shrink-0" />
                      {e.data_conclusao ? format(new Date(e.data_conclusao), 'dd/MM/yyyy', { locale: ptBR }) : 'Pelas formas de pagamento'}
                    </span>
                  ) : dataBloqueada ? (
                    <span
                      className="flex items-center gap-2 text-sm text-muted-foreground whitespace-nowrap"
                      title="Etapa salva — remova (✕) para alterar"
                    >
                      <CalendarIcon className="h-4 w-4 shrink-0" />
                      {format(new Date(e.data_conclusao!), dateFmt, { locale: ptBR })}
                    </span>
                  ) : isDateOnly ? (
                    <Popover open={calendarOpen === e.etapa} onOpenChange={(o) => setCalendarOpen(o ? e.etapa : null)}>
                      <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="h-9 px-3 gap-2 text-sm">
                          <CalendarIcon className="h-4 w-4" />
                          {e.data_conclusao
                            ? format(new Date(e.data_conclusao), "dd/MM/yyyy", { locale: ptBR })
                            : 'Definir data'
                          }
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="end">
                        <Calendar
                          mode="single"
                          selected={e.data_conclusao ? new Date(e.data_conclusao) : undefined}
                          onSelect={(d) => {
                            if (d) {
                              setEtapas(prev => prev.map(et =>
                                et.etapa === e.etapa ? { ...et, data_conclusao: d.toISOString(), concluida: true } : et
                              ));
                              setCalendarOpen(null);
                            }
                          }}
                          locale={ptBR}
                          initialFocus
                          className="p-3 pointer-events-auto"
                        />
                      </PopoverContent>
                    </Popover>
                  ) : (
                    <Popover open={calendarOpen === e.etapa} onOpenChange={(o) => setCalendarOpen(o ? e.etapa : null)}>
                      <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="h-9 px-3 gap-2 text-sm">
                          <CalendarIcon className="h-4 w-4" />
                          {e.data_conclusao
                            ? format(new Date(e.data_conclusao), "dd/MM/yyyy HH:mm", { locale: ptBR })
                            : 'Data/Hora'
                          }
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="end">
                        <Calendar
                          mode="single"
                          selected={e.data_conclusao ? new Date(e.data_conclusao) : undefined}
                          onSelect={(d) => setDate(e.etapa, d)}
                          closeOnSelect={false}
                          locale={ptBR}
                          initialFocus
                          className="p-3 pointer-events-auto"
                        />
                        <div className="flex items-center gap-2 px-3 pb-3 border-t pt-2">
                          <Clock className="h-4 w-4 text-muted-foreground" />
                          <Input
                            type="time"
                            className="w-auto h-8 text-sm"
                            value={e.data_conclusao ? format(new Date(e.data_conclusao), 'HH:mm') : format(new Date(), 'HH:mm')}
                            onChange={(ev) => {
                              const [h, m] = ev.target.value.split(':').map(Number);
                              setTime(e.etapa, h, m);
                            }}
                          />
                          <Button size="sm" variant="default" className="ml-auto h-8" onClick={() => setCalendarOpen(null)}>
                            OK
                          </Button>
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}
                  {/* Slot do "limpar data" sempre presente (invisível quando não
                      se aplica) — mantém datas e botões alinhados na vertical. */}
                  <Button
                    variant="ghost" size="icon"
                    className={`h-8 w-8 shrink-0 ${!isNf && !previsaoSoLeitura && e.data_conclusao ? '' : 'invisible'}`}
                    tabIndex={!isNf && !previsaoSoLeitura && e.data_conclusao ? 0 : -1}
                    onClick={() => { if (!isNf && !previsaoSoLeitura && e.data_conclusao) clearDate(e.etapa); }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                  </div>
                </div>
              </React.Fragment>
              );
            })}

            <Separator />
            <div className="flex justify-end pt-3">
              <Button onClick={handleSave} disabled={saving || vendaBloqueadaAprovacao} className="gap-1.5">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Salvar
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ProcessoDialog;
