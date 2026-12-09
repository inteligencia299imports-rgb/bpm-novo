import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import QuitacaoInstituicaoSelect from '@/components/shared/QuitacaoInstituicaoSelect';
import { rotuloSexo } from '@/lib/sexo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { FileText, CalendarIcon, Trash2, Plus, Save, Eye, Download, Loader2, RefreshCw, AlertTriangle, User, Bike, MessageSquare, Wallet, ArrowLeft, Pencil, MapPin, Landmark, Building2, Package, DollarSign, Receipt, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { HistoricoVeiculoMoto } from '@/components/showroom/HistoricoVeiculoMoto';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { cn, firstLastName } from '@/lib/utils';
import { vendaLiberada } from '@/lib/aprovacaoVenda';
import { BPM_PROJETO_ID } from '@/lib/projeto';
import type { Atendimento, MotoInteresse, Avaliacao } from '@/types/crm';
import { textoAlienacaoFiduciaria } from '@/lib/contratoPdfUtils';
import { generateContratoPdf, empresaContratoVenda, type ContratoPdfData } from '@/lib/generateContratoPdf';
import { generateContratoCompraPdf } from '@/lib/generateContratoCompraPdf';
import { useNfeCompra } from '@/hooks/useNfeCompra';
import { Checkbox } from '@/components/ui/checkbox';
import { useNfeDevolvida } from '@/hooks/useNfeDevolvida';
import { useAuth } from '@/contexts/AuthContext';
import ClienteForm from '@/components/clientes/ClienteForm';
import { cadastroClienteCompleto, pendenciasCadastroCliente, semPendencias } from '@/lib/clienteCadastro';
import PendenciaTag from '@/components/shared/PendenciaTag';
import CancelarNfeDialog from '@/components/shared/CancelarNfeDialog';
import ObservacoesEditaveis from '@/components/shared/ObservacoesEditaveis';
import { NfeStatusBadge, NfeDanfeButton } from '@/components/shared/NfeCabecalhoAcoes';
import AgregadosContrato, { type Agregado, type AgregadoLinha } from '@/components/showroom/AgregadosContrato';
import {
  ehVoucherEquipamentos,
  listarLojasVendedoresVoucher,
  sincronizarVouchersEquipamentos,
  type LojaVendedorVoucher,
} from '@/lib/voucherEquipamentos';
import { rotuloDocumento, ehCnpj } from '@/lib/documento';
import { pendenciasVeicProd } from '@/lib/veicProd';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  atendimento: Atendimento;
  motosInteresse: MotoInteresse[];
  motosAvaliacao: Avaliacao[];
  estoqueData: Record<string, any>;
  avaliacoes: Record<string, any>;
  onSaved?: () => void;
  /** 'nfe' abre a tela de revisão/emissão da NF-e de venda. */
  modo?: 'contrato' | 'nfe';
}

/** Forma cujo nome é "Financiamento" ganha o bloco de campos extras (entrada/parcelas). */
const ehFinanciamento = (nome: string | null | undefined) =>
  String(nome ?? '').trim().toLowerCase() === 'financiamento';

/** Forma "Crédito" (cartão): parcelável em até 24x (pedido do usuário 2026-11-25). */
const ehCredito = (nome: string | null | undefined) =>
  ['crédito', 'credito'].includes(String(nome ?? '').trim().toLowerCase());
const MAX_PARCELAS_CREDITO = 24;

/** Forma cujo nome é "Consórcio". */
const ehConsorcio =(nome: string | null | undefined) =>
  ['consórcio', 'consorcio'].includes(String(nome ?? '').trim().toLowerCase());

/** Formas que se vinculam a uma instituição (banco / administradora) e têm observação editável. */
const ehFinInstituicao = (nome: string | null | undefined) =>
  ehFinanciamento(nome) || ehConsorcio(nome);

interface InfoFinanceira { razao: string; cnpj: string | null }

interface InstituicaoOpt {
  /** id da linha em formas_pagamento_instituicoes */
  id: string;
  cliente_fornecedor_id: string;
  nome: string;
}

/** Texto fixo da financeira (Financiamento / Consórcio) que vai nas observações da NF-e. */
const textoAlienacao = (info: InfoFinanceira | undefined) =>
  info ? textoAlienacaoFiduciaria(info.razao, info.cnpj) : null;

const formatCurrency = (value: number | null) => {
  if (value === null || value === undefined) return '-';
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

const formatCurrencyInput = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10);
  return (num / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const parseCurrencyInput = (value: string): number => {
  const digits = value.replace(/\D/g, '');
  return parseInt(digits || '0', 10) / 100;
};

/**
 * Percentual: "." e "," são sempre separador decimal. Aceita "12,5", "12.5",
 * "1.234,5" (o último separador é o decimal; os anteriores são milhar).
 */
const parsePct = (v: string): number | null => {
  const cleaned = v.replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  const s = cleaned.replace(/[.,](?=.*[.,])/g, '').replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};

const tipoContaLabel = (v: string | null | undefined) => {
  if (v === 'corrente') return 'Corrente';
  if (v === 'poupanca') return 'Poupança';
  if (v === 'pagamento') return 'Pagamento';
  return v || undefined;
};

const fmtDataNasc = (v: string | null | undefined) =>
  v ? String(v).replace(/^(\d{4})-(\d{2})-(\d{2}).*/, '$3/$2/$1') : undefined;

const fmtRegimeTributario = (v: string | null | undefined) => {
  if (v === 'simples') return 'Simples Nacional';
  if (v === 'lucro_presumido') return 'Lucro Presumido';
  if (v === 'lucro_real') return 'Lucro Real';
  if (v === 'mei') return 'MEI';
  return v || undefined;
};

const formatCpfCnpj = (value: string): string => {
  const digits = value.replace(/\D/g, '');
  if (digits.length <= 11) {
    return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{0,2})/, (_, a, b, c, d) =>
      d ? `${a}.${b}.${c}-${d}` : c ? `${a}.${b}.${c}` : b ? `${a}.${b}` : a
    );
  }
  return digits.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{0,2})/, (_, a, b, c, d, e) =>
    e ? `${a}.${b}.${c}/${d}-${e}` : d ? `${a}.${b}.${c}/${d}` : c ? `${a}.${b}.${c}` : b ? `${a}.${b}` : a
  );
};

const CurrencyField = ({ label, value, onChange, required, disabled, descricao }: { label: string; value: string; onChange: (v: string) => void; required?: boolean; disabled?: boolean; descricao?: string }) => (
  <div>
    <label className="text-sm font-medium text-foreground">{label}{required && <span className="text-destructive ml-0.5">*</span>}</label>
    {descricao && <p className="text-[11px] leading-tight text-muted-foreground">{descricao}</p>}
    <div className="relative mt-1">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">R$</span>
      <Input
        className="pl-10"
        placeholder="0,00"
        value={value}
        onChange={(e) => onChange(formatCurrencyInput(e.target.value))}
        inputMode="numeric"
        disabled={disabled}
      />
    </div>
  </div>
);

/**
 * Textarea que cresce verticalmente conforme o texto (sem alça de redimensionar) e
 * refaz a altura quando a largura muda (ex.: tela encolhe e o texto quebra em mais
 * linhas) — nunca deixa conteúdo cortado.
 */
const AutoTextarea = ({ value, onChange, placeholder, disabled }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const larguraRef = useRef(0);
  const ajustarAltura = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  };
  // Recalcula ao digitar / carregar valor.
  useLayoutEffect(ajustarAltura, [value]);
  // Recalcula quando a LARGURA do campo muda (resize da janela / do container).
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    larguraRef.current = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w !== larguraRef.current) { larguraRef.current = w; ajustarAltura(); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <Textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      disabled={disabled}
      rows={2}
      className="resize-none overflow-hidden"
    />
  );
};

const formatPhone = (phone: string | null | undefined) => {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11) return `(${digits.slice(0,2)}) ${digits.slice(2,7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0,2)}) ${digits.slice(2,6)}-${digits.slice(6)}`;
  return phone;
};

const InfoDisplay = ({ label, value, valueClassName, descricao }: { label: string; value: string | null | undefined; valueClassName?: string; descricao?: string }) => (
  value ? (
    <div>
      <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">{label}</span>
      {descricao && <p className="text-[11px] leading-tight text-muted-foreground">{descricao}</p>}
      <p className={cn('text-sm font-semibold', valueClassName)}>{value}</p>
    </div>
  ) : null
);

interface FormaPagamento {
  id?: string;
  forma_pagamento_id: string | null;
  /** nome da forma (denormalizado) */
  tipo: string;
  valor_total: number | null;
  valor_entrada: number | null;
  financeira: string | null;
  numero_parcelas: number | null;
  valor_parcelas: number | null;
  /** Parcela balão (opcional) — só para Financiamento. */
  parcela_balao: number | null;
  valor_financiado: number | null;
  /** Taxa de retorno (%) — só para Financiamento. */
  taxa_retorno_pct: number | null;
  /** data do pagamento (yyyy-MM-dd) — vira data_vencimento da parcela do compromisso a receber */
  data_pagamento: string | null;
  /** instituição (banco / administradora) escolhida — só para Financiamento / Consórcio */
  cliente_fornecedor_id: string | null;
  /** observação da forma, editável (texto livre do contrato) */
  observacoes: string | null;
}

/** Converte uma linha de formas_pagamento_contrato (insert/update/select) para o formato usado no estado. */
const mapFormaRow = (data: any): FormaPagamento => ({
  id: data.id,
  forma_pagamento_id: data.forma_pagamento_id ?? null,
  tipo: data.tipo || '',
  valor_total: data.valor_total,
  valor_entrada: data.valor_entrada,
  financeira: data.financeira,
  numero_parcelas: data.numero_parcelas,
  valor_parcelas: data.valor_parcelas,
  parcela_balao: data.parcela_balao != null ? Number(data.parcela_balao) : null,
  valor_financiado: data.valor_financiado,
  taxa_retorno_pct: data.taxa_retorno_pct != null ? Number(data.taxa_retorno_pct) : null,
  data_pagamento: data.data_pagamento ?? null,
  cliente_fornecedor_id: data.cliente_fornecedor_id ?? null,
  observacoes: data.observacoes ?? '',
});

const ContratoDialog: React.FC<Props> = ({
  open, onOpenChange, atendimento, motosInteresse, motosAvaliacao, estoqueData, avaliacoes, onSaved,
  modo = 'contrato',
}) => {
  const { userName, user } = useAuth();
  const ehNfe = modo === 'nfe';
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [contratoId, setContratoId] = useState<string | null>(null);
  const [jaGerado, setJaGerado] = useState(false);
  const [vendedorNome, setVendedorNome] = useState<string | null>(null);

  // "Vendedor" exibido é o usuário registrado no atendimento (vendedor_id),
  // não necessariamente quem está emitindo a NF-e agora.
  useEffect(() => {
    if (!open || !atendimento?.vendedor_id) { setVendedorNome(null); return; }
    let cancel = false;
    (supabase as any)
      .from('user_roles')
      .select('nome')
      .eq('user_id', atendimento.vendedor_id)
      .eq('projeto_id', BPM_PROJETO_ID)
      .maybeSingle()
      .then(({ data }: any) => { if (!cancel) setVendedorNome(data?.nome ? firstLastName(data.nome) : null); });
    return () => { cancel = true; };
  }, [open, atendimento?.vendedor_id]);

  // ---- NF-e de venda ----
  const motoIntNfe = motosInteresse[0];
  const estItemNfe = motoIntNfe?.origem === 'estoque' && motoIntNfe?.estoque_moto_id ? estoqueData[motoIntNfe.estoque_moto_id] : null;
  const eh0kmVenda = motoIntNfe?.estoque_tipo === '0km' || estItemNfe?.tipo === '0km';
  // 0km: primeiro emplacamento, não "transferência" de propriedade (isso só existe p/ seminova).
  // "Valor do Emplacamento" (masc.) x "Valor da Transferência" (fem.) — concordância.
  const transferenciaLabel = eh0kmVenda ? 'Emplacamento' : 'Transferência';
  const transferenciaValorLabel = eh0kmVenda ? 'Valor do Emplacamento' : 'Valor da Transferência';
  const estoqueTabela = eh0kmVenda ? 'estoque_motos_novas' : 'estoque_motos';
  const tipoVenda = eh0kmVenda ? 'venda_0km' : 'venda_seminova';
  // Specs do grupo veicProd (0km) incompletas: a NF sai sem o grupo estruturado
  // do veículo, e o DETRAN rejeita a transferência depois — trava a emissão
  // até os dados estarem completos (ver estoque > "Dados Fiscais (NF-e)").
  const veicProdFaltando = eh0kmVenda ? pendenciasVeicProd(estItemNfe) : [];
  const veicProdBloqueado = eh0kmVenda && veicProdFaltando.length > 0;
  // Após a NF-e de venda autorizada, volta para a tela de Pós-Venda.
  const nfe = useNfeCompra(atendimento.id, open, tipoVenda, 'atendimento', () => {
    if (ehNfe) setTimeout(() => onOpenChange(false), 1200);
  });
  const nfeJaEmitida = nfe.emitida;
  const nfeEmProducaoBruta = nfeJaEmitida && nfe.nfe?.ambiente === 'producao';
  // NF de venda devolvida (pós-24h): o negócio foi desfeito, libera uma nova
  // proposta/emissão como se não houvesse NF-e vinculada.
  const nfeDevolvida = useNfeDevolvida(tipoVenda, atendimento.id, nfe.nfe?.created_at, open && nfeEmProducaoBruta);
  // Contrato só trava depois de NF-e emitida em PRODUÇÃO — homologação é teste,
  // não deve bloquear edição/geração do contrato. O ambiente é fixo no servidor
  // (env var), então o da última emissão já indica o de qualquer emissão nova.
  const nfeEmProducao = nfeEmProducaoBruta && !nfeDevolvida;
  const soLeitura = ehNfe || nfeEmProducao;

  // Pedido do usuário, 2026-09-29: cancelar/devolver a venda de uma moto
  // SEMINOVA só é permitido com NF-e de entrada (compra) vinculada no
  // sistema — sem isso o botão nem aparece (o backend também trava, ver
  // temNfCompraVinculada em emitir-nfe-compra/index.ts).
  const [temNfCompraSeminova, setTemNfCompraSeminova] = useState(true);
  useEffect(() => {
    if (!open || eh0kmVenda || !nfeEmProducaoBruta || !estItemNfe?.avaliacao_id) return;
    let cancel = false;
    supabase.from('nfe_entradas' as any)
      .select('id').eq('avaliacao_id', estItemNfe.avaliacao_id)
      .eq('operacao', 'compra').eq('status', 'processada').eq('ambiente', 'producao')
      .limit(1).maybeSingle()
      .then(({ data }: any) => { if (!cancel) setTemNfCompraSeminova(!!data); });
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, eh0kmVenda, nfeEmProducaoBruta, estItemNfe?.avaliacao_id]);
  // Moto consignada só vende como estoque próprio depois da devolução simbólica +
  // NF-e de compra (mesma checagem de viaVendaPosConsignacao em emitir-nfe-compra) —
  // vira pendência na tela de emissão em vez de só estourar no servidor.
  const consignadaVenda = ehNfe && !eh0kmVenda && estItemNfe?.tipo_aquisicao === 'consignada';
  const [consignadaComCompra, setConsignadaComCompra] = useState(true);
  useEffect(() => {
    if (!open || !consignadaVenda || !estItemNfe?.avaliacao_id) { setConsignadaComCompra(true); return; }
    let cancel = false;
    supabase.from('nfe_entradas' as never)
      .select('id').eq('avaliacao_id' as never, estItemNfe.avaliacao_id as never)
      .eq('operacao' as never, 'compra' as never).eq('status' as never, 'processada' as never)
      .limit(1).maybeSingle()
      .then(({ data }) => { if (!cancel) setConsignadaComCompra(!!data); });
    return () => { cancel = true; };
  }, [open, consignadaVenda, estItemNfe?.avaliacao_id]);
  // Homologação permite reemitir mesmo com uma NF-e já autorizada (sempre com os
  // dados atuais do sistema) — em produção uma NF-e autorizada é definitiva, não reemite.
  const podeReemitirHomolog = nfeJaEmitida && nfe.nfe?.ambiente === 'homologacao';
  // Devolvida: trata como se não houvesse NF-e emitida pra fins de uma NOVA
  // emissão — o CancelarNfeDialog continua mostrando o histórico da original.
  const podeEmitirNova = !nfeJaEmitida || nfeDevolvida;
  const [nfeValor, setNfeValor] = useState('');
  const [nfeObs, setNfeObs] = useState('');
  // Retirada presencial (cliente leva a moto na loja): operação interna na NF-e — CFOP 5xxx,
  // sem DIFAL, grupo <entrega> com o endereço da loja. Padrão: sim. Atendimento presencial é
  // sempre retirada presencial (trava), assim como cliente do DF; online de fora do DF pode
  // desmarcar. Grava na hora em atendimentos_motos.retirada_presencial (a emissão também força
  // presencial/DF -> true).
  const [retiradaPresencialBruta, setRetiradaPresencial] = useState(true);
  const [tipoAtendimento, setTipoAtendimento] = useState<string | null>(null);
  const atendimentoPresencial = String(tipoAtendimento ?? '').trim().toLowerCase() === 'presencial';
  // ICMS-ST retido anteriormente (grupo <ICMS60> da NF de venda 0km) — transcrito
  // da NF de entrada da moto. Editável aqui e salvo em estoque_motos_novas.
  const [stBcRetido, setStBcRetido] = useState('');
  const [stValorSubstituto, setStValorSubstituto] = useState('');
  const [stValorRetido, setStValorRetido] = useState('');

  // Empresa emitente / vendedora (restrita à empresa vinculada à loja do atendimento).
  const [empresasLoja, setEmpresasLoja] = useState<any[]>([]);
  const [empresaId, setEmpresaId] = useState<string>('');

  // Client data
  const [cpfCnpj, setCpfCnpj] = useState('');
  // CPF/CNPJ do cliente já cadastrado é imutável; só permite preencher se estiver vazio.
  const [clienteCpfOriginal, setClienteCpfOriginal] = useState('');
  const cpfBloqueado = !!clienteCpfOriginal;
  // Cadastro completo do cliente (para embutir o ClienteForm, igual ao contrato de compra).
  const clienteId = atendimento.cliente_id || null;
  const [clienteRecord, setClienteRecord] = useState<any | null>(null);
  // Cliente do DF: retirada sempre presencial. UF do endereço fiscal (ou o primeiro) — mesmo
  // critério da emissão (emitir-nfe-compra).
  const enderecosCliente = (clienteRecord?.clientes_fornecedores_enderecos as any[] | undefined) ?? [];
  const ufClienteRetirada = String((enderecosCliente.find((e) => e.tipo === 'fiscal') ?? enderecosCliente[0])?.uf ?? '').trim().toUpperCase();
  const retiradaTravada = atendimentoPresencial || ufClienteRetirada === 'DF';
  const retiradaPresencial = retiradaTravada || retiradaPresencialBruta;
  const [editandoCliente, setEditandoCliente] = useState(false);
  const [clienteTocado, setClienteTocado] = useState(false);

  // IPVA
  const [ipvaTipo, setIpvaTipo] = useState<string>('');
  const [ipvaCotas, setIpvaCotas] = useState('');
  const [ipvaValor, setIpvaValor] = useState('');

  // Transferência
  const [transferenciaTipo, setTransferenciaTipo] = useState<string>('');
  const [transferenciaValor, setTransferenciaValor] = useState('');

  // Moto(s) do cliente (troca): Quitação e Fechamento POR moto (avaliação). A troca
  // pode ter várias motos como parte do pagamento; os totais abaixo são a soma.
  // instituicao: banco / consórcio da quitação (avaliacoes.quitacao_instituicao_id) —
  // obrigatório com quitação > 0; é o fornecedor do compromisso separado da quitação.
  const [trocaValores, setTrocaValores] = useState<Record<string, { quitacao: string; fechamento: string; tradeIn: string; instituicao: string }>>({});
  const setTrocaValor = (avId: string, campo: 'quitacao' | 'fechamento' | 'tradeIn' | 'instituicao') => (v: string) =>
    setTrocaValores((prev) => ({ ...prev, [avId]: { quitacao: '', fechamento: '', tradeIn: '', instituicao: '', ...prev[avId], [campo]: v } }));
  const trocaItens = motosAvaliacao.map((m) => ({
    moto: m,
    av: (avaliacoes[m.id] ?? null) as any,
    quitacao: trocaValores[m.id]?.quitacao ?? '',
    fechamento: trocaValores[m.id]?.fechamento ?? '',
    // Trade-in (avaliacoes.trade_in): bônus da montadora na troca por 0km — abate o líquido da moto.
    tradeIn: trocaValores[m.id]?.tradeIn ?? '',
    instituicao: trocaValores[m.id]?.instituicao ?? '',
  }));
  const quitacaoTrocaNum = (t: { quitacao: string }) => (t.quitacao.trim() ? parseCurrencyInput(t.quitacao) || 0 : 0);
  const faltaBancoTroca = trocaItens.some((t) => quitacaoTrocaNum(t) > 0 && !t.instituicao);
  // Campo Trade-in: troca por moto 0km (mesma regra da avaliação) ou já preenchido.
  const podeTradeIn = (t: (typeof trocaItens)[number]) => eh0kmVenda || t.av?.trade_in != null || !!t.tradeIn.trim();
  const faltaFechamentoTroca = trocaItens.some((t) => !t.fechamento.trim());
  const faltaQuitacaoTroca = trocaItens.some((t) => !t.quitacao.trim());
  const somaTroca = (campo: 'quitacao' | 'fechamento') =>
    trocaItens.reduce((s, t) => s + (t[campo].trim() ? (parseCurrencyInput(t[campo]) || 0) : 0), 0);
  const fmtMoedaInput = (v: number) => formatCurrencyInput(String(Math.round(v * 100)));
  // Totais da troca (todas as motos) — gravados no contrato e usados nas contas.
  const valorFechamento = trocaItens.some((t) => t.fechamento.trim()) ? fmtMoedaInput(somaTroca('fechamento')) : '';
  const valorQuitacao = faltaQuitacaoTroca ? '' : fmtMoedaInput(somaTroca('quitacao'));

  // Observações
  const [obsInternas, setObsInternas] = useState('');
  const [obsContrato, setObsContrato] = useState('');
  const [dataSinal, setDataSinal] = useState<Date | undefined>();
  const [dataVencimento, setDataVencimento] = useState<Date | undefined>();

  // Valor sinal / venda
  const [valorSinal, setValorSinal] = useState('');
  const [valorVenda, setValorVenda] = useState('');
  // Sellout (só 0km): incentivo da montadora. Soma só nas margens; não entra na NF nem na cobrança.
  const [sellout, setSellout] = useState('');

  // Formas de pagamento
  const [formasPagamento, setFormasPagamento] = useState<FormaPagamento[]>([]);
  const [formasPagOpcoes, setFormasPagOpcoes] = useState<{ id: string; nome: string }[]>([]);
  const [agregados, setAgregados] = useState<AgregadoLinha[]>([]);
  const [agregadoOpcoes, setAgregadoOpcoes] = useState<Agregado[]>([]);
  // Voucher Equipamentos -> CRM: lojas x vendedores (loja > vendedor). Vazio = venda sem voucher.
  const [lojasVendedoresVoucher, setLojasVendedoresVoucher] = useState<LojaVendedorVoucher[]>([]);
  // instituições (banco / administradora) vinculadas a cada forma_pagamento_id
  const [instituicoesByForma, setInstituicoesByForma] = useState<Record<string, InstituicaoOpt[]>>({});
  /** cliente_fornecedor_id da financeira -> razão social (texto informativo de alienação). */
  const [razaoFinanceira, setRazaoFinanceira] = useState<Record<string, InfoFinanceira>>({});
  // id do registro de formas_pagamento_contrato em edição (null = formulário está em modo "adicionar")
  const [editingId, setEditingId] = useState<string | null>(null);
  // id da forma_pagamento selecionada para adicionar
  const [novaPagamentoTipo, setNovaPagamentoTipo] = useState('');
  const novaFormaNome = formasPagOpcoes.find(f => f.id === novaPagamentoTipo)?.nome ?? '';
  // instituição + observação da forma sendo adicionada (Financiamento / Consórcio)
  const [novaInstituicaoId, setNovaInstituicaoId] = useState('');
  const [novaObservacoes, setNovaObservacoes] = useState('');
  // Financiamento fields
  const [finValorEntrada, setFinValorEntrada] = useState('');
  const [finParcelas, setFinParcelas] = useState('');
  const [finValorParcelas, setFinValorParcelas] = useState('');
  const [finParcelaBalao, setFinParcelaBalao] = useState('');
  const [finValorFinanciado, setFinValorFinanciado] = useState('');
  const [finTaxaRetorno, setFinTaxaRetorno] = useState('');
  // Data do pagamento (yyyy-MM-dd) — comum a qualquer forma
  const [novaDataPagamento, setNovaDataPagamento] = useState('');
  // Other payment valor
  const [outroValor, setOutroValor] = useState('');

  const [sinalCalOpen, setSinalCalOpen] = useState(false);
  const [vencCalOpen, setVencCalOpen] = useState(false);
  const [pagCalOpen, setPagCalOpen] = useState(false);

  const hasTroca = atendimento.interesse === 'trocar' && motosAvaliacao.length > 0;
  // Troca: a NF-e de venda em PRODUÇÃO só libera depois da NF-e de compra da moto
  // da troca ter sido emitida em produção.
  const [trocaCompraProdOk, setTrocaCompraProdOk] = useState(false);

  // Load existing contract data
  useEffect(() => {
    if (!open) return;
    const loadContrato = async () => {
      setLoading(true);
      setEditingId(null);
      nfe.carregar();
      const [{ data: contrato }, { data: histGerado }, { data: freshAtendimento }, { data: freshEstoque }, { data: formasOpts }, { data: instOpts }, { data: agregadosOpts }] = await Promise.all([
        // Contrato de VENDA do atendimento: ignora o contrato de COMPRA (ipva_tipo
        // 'COMPRA', ex.: moto da troca) e pega o mais recente — mesma regra das
        // edges (gerar-compromissos-proposta / emitir-nfe-compra). Antes era um
        // .maybeSingle() puro: com 2+ contratos no atendimento ele devolvia null,
        // a tela abria "sem contrato" e cada Gerar INSERIA um contrato novo
        // (achado real 2026-10-16, Marcelo Liscio Pedrotti: 3 duplicados).
        supabase
          .from('contratos')
          .select('*')
          .eq('atendimento_id', atendimento.id)
          .or('ipva_tipo.is.null,ipva_tipo.neq.COMPRA')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('status_history')
          .select('id')
          .eq('entity_type', 'showroom')
          .eq('entity_id', atendimento.id)
          .eq('status', 'contrato_de_sinal')
          .limit(1),
        supabase
          .from('atendimentos_motos')
          .select('loja_id, retirada_presencial, tipo_atendimento, cliente:clientes_fornecedores(*, clientes_fornecedores_enderecos(*))')
          .eq('id', atendimento.id)
          .maybeSingle(),
        // Lê valor_sinal/valor_venda pela MESMA chave usada no save: pelo id da moto do
        // estoque quando for de estoque (o vínculo atendimento_venda_id pode ainda não
        // existir na linha), senão pelo atendimento_venda_id.
        (motoIntNfe?.origem === 'estoque' && motoIntNfe?.estoque_moto_id
          ? supabase.from(estoqueTabela).select(eh0kmVenda ? 'valor_sinal, valor_venda, sellout' : 'valor_sinal, valor_venda').eq('id', motoIntNfe.estoque_moto_id).maybeSingle()
          : supabase.from(estoqueTabela).select(eh0kmVenda ? 'valor_sinal, valor_venda, sellout' : 'valor_sinal, valor_venda').eq('atendimento_venda_id', atendimento.id).maybeSingle()
        ),
        supabase
          .from('formas_pagamento')
          .select('id, nome')
          .eq('bpm', true)
          .eq('ativo', true)
          .order('ordem'),
        supabase
          .from('formas_pagamento_instituicoes')
          .select('id, forma_pagamento_id, cliente_fornecedor_id, instituicao:cliente_fornecedor_id(nome_razao_social, nome_fantasia, cpf_cnpj)')
          .eq('ativo', true),
        supabase
          .from('agregados_motos')
          .select('id, descricao, valor, empresa_id, ativo')
          .eq('ativo', true)
          .order('descricao'),
      ]);
      setLojasVendedoresVoucher(await listarLojasVendedoresVoucher(atendimento.id));
      setFormasPagOpcoes((formasOpts as any[]) || []);
      setAgregadoOpcoes(((agregadosOpts as any[]) || []).map((a) => ({ id: a.id, descricao: a.descricao, valor: Number(a.valor) || 0, empresa_id: a.empresa_id, ativo: a.ativo !== false })));

      // ICMS-ST retido anteriormente — só moto 0km; prefill de estoque_motos_novas.
      if (eh0kmVenda && motoIntNfe?.estoque_moto_id) {
        const { data: stRow } = await supabase
          .from('estoque_motos_novas')
          .select('icms_st_bc_retido, icms_st_valor_substituto, icms_st_valor_retido')
          .eq('id', motoIntNfe.estoque_moto_id)
          .maybeSingle();
        const fc = (v: any) => (v != null ? formatCurrencyInput(String(Math.round(Number(v) * 100))) : '');
        setStBcRetido(fc((stRow as any)?.icms_st_bc_retido));
        setStValorSubstituto(fc((stRow as any)?.icms_st_valor_substituto));
        setStValorRetido(fc((stRow as any)?.icms_st_valor_retido));
      } else {
        setStBcRetido(''); setStValorSubstituto(''); setStValorRetido('');
      }

      // Quitação/Fechamento da troca relidos do banco: o mapa `avaliacoes` vem do
      // AtendimentoDetail, carregado uma vez ao abrir o atendimento. Reabrir o
      // contrato depois de salvar mostrava o fechamento antigo (ex.: 40k em vez de
      // 41k) e o próximo save gravava esse valor velho de volta na avaliação.
      const avaliacoesFrescas: Record<string, any> = {};
      if (motosAvaliacao.length > 0) {
        const { data: avs } = await supabase
          .from('avaliacoes')
          .select('id, valor_quitacao, quitacao_instituicao_id, valor_fechamento, avaliacao_compra, trade_in')
          .in('id', motosAvaliacao.map((m) => m.id));
        for (const a of (avs as any[]) || []) avaliacoesFrescas[a.id] = a;
      }

      // Troca: a NF-e de compra da moto que entra já foi emitida em produção?
      if (hasTroca) {
        const { data: cp } = await supabase
          .from('nfe_entradas')
          .select('id')
          .in('avaliacao_id', motosAvaliacao.map((m) => m.id))
          .eq('operacao', 'compra')
          .eq('ambiente', 'producao')
          .eq('status', 'processada')
          .limit(1);
        setTrocaCompraProdOk(!!(cp && cp.length));
      } else {
        setTrocaCompraProdOk(false);
      }

      type InstRow = {
        id: string;
        forma_pagamento_id: string;
        cliente_fornecedor_id: string;
        instituicao: { nome_razao_social: string | null; nome_fantasia: string | null; cpf_cnpj: string | null } | null;
      };
      const byForma: Record<string, InstituicaoOpt[]> = {};
      const razoes: Record<string, InfoFinanceira> = {};
      for (const r of ((instOpts ?? []) as InstRow[])) {
        if (r.instituicao?.nome_razao_social) razoes[r.cliente_fornecedor_id] = { razao: r.instituicao.nome_razao_social, cnpj: r.instituicao.cpf_cnpj };
        (byForma[r.forma_pagamento_id] ??= []).push({
          id: r.id,
          cliente_fornecedor_id: r.cliente_fornecedor_id,
          nome: r.instituicao?.nome_fantasia || r.instituicao?.nome_razao_social || 'Instituição',
        });
      }
      for (const k of Object.keys(byForma)) {
        byForma[k].sort((a, b) => a.nome.localeCompare(b.nome));
      }
      setInstituicoesByForma(byForma);
      setRazaoFinanceira((prev) => ({ ...prev, ...razoes }));

      setJaGerado(!!(histGerado && histGerado.length > 0));

      // Empresa vinculada à loja do atendimento (emitente da NF-e / vendedora no contrato).
      setRetiradaPresencial((freshAtendimento as any)?.retirada_presencial !== false);
      setTipoAtendimento((freshAtendimento as any)?.tipo_atendimento ?? (atendimento as any).tipo_atendimento ?? null);
      const lojaId = (freshAtendimento as any)?.loja_id ?? (atendimento as any).loja_id;
      let empresas: any[] = [];
      if (lojaId) {
        const { data: le } = await supabase
          .from('loja_empresas')
          .select('empresa_id, empresas:empresa_id(id, nome, razao_social, cnpj, uf)')
          .eq('id', lojaId);
        const seen = new Set<string>();
        empresas = (le || [])
          .map((r: any) => r.empresas)
          .filter((e: any) => e && !seen.has(e.id) && seen.add(e.id));
      }
      setEmpresasLoja(empresas);
      setEmpresaId((contrato as any)?.empresa_id || empresas[0]?.id || '');

      // Moto de Interesse externa (sem linha no estoque): os valores ficam no contrato.
      const atSinal = freshEstoque?.valor_sinal ?? (contrato as any)?.valor_sinal ?? (atendimento as any).valor_sinal;
      const atVenda = freshEstoque?.valor_venda ?? (contrato as any)?.valor_venda ?? (atendimento as any).valor_venda;
      // Quitação e Fechamento da moto do cliente têm a avaliação como origem —
      // editados aqui no contrato (sinal ou venda), o valor sempre propaga de
      // volta pra lá (ver saveContrato). Sem Valor de Fechamento ainda
      // definido, começa com a própria Avaliação de Compra como sugestão
      // (editável — o negociado pode divergir do avaliado).
      const fmtCur = (v: number) => formatCurrencyInput(String(Math.round(v * 100)));
      // Uma entrada por moto da troca. Com uma moto só, o contrato salvo ainda serve
      // de fallback (Quitação do contrato tem prioridade; Fechamento vem da avaliação).
      const umaMotoTroca = motosAvaliacao.length === 1;
      const valoresTrocaIniciais = (c: any | null) => {
        const out: Record<string, { quitacao: string; fechamento: string; tradeIn: string; instituicao: string }> = {};
        for (const m of motosAvaliacao) {
          const av = { ...avaliacoes[m.id], ...avaliacoesFrescas[m.id] };
          const q = umaMotoTroca && c?.valor_quitacao != null ? c.valor_quitacao : av?.valor_quitacao;
          const f = av?.valor_fechamento ?? av?.avaliacao_compra ?? (umaMotoTroca ? c?.valor_fechamento : null) ?? null;
          const ti = av?.trade_in;
          out[m.id] = { quitacao: q != null ? fmtCur(q) : '', fechamento: f != null ? fmtCur(f) : '', tradeIn: ti != null ? fmtCur(ti) : '', instituicao: av?.quitacao_instituicao_id || '' };
        }
        return out;
      };
      const atCpf = (freshAtendimento as any)?.cliente?.cpf_cnpj ?? atendimento.cliente?.cpf_cnpj;
      setClienteCpfOriginal(atCpf ? String(atCpf) : '');
      if ((freshAtendimento as any)?.cliente) setClienteRecord((freshAtendimento as any).cliente);
      setEditandoCliente(false);

      if (contrato) {
        setContratoId(contrato.id);
        setCpfCnpj(contrato.cpf_cnpj || atCpf || '');
        setIpvaTipo(contrato.ipva_tipo || '');
        setIpvaCotas(contrato.ipva_cotas ? String(contrato.ipva_cotas) : '');
        setIpvaValor(contrato.ipva_valor != null ? formatCurrencyInput(String(Math.round(contrato.ipva_valor * 100))) : '');
        setTransferenciaTipo(contrato.transferencia_tipo || '');
        setTransferenciaValor(contrato.transferencia_valor != null ? formatCurrencyInput(String(Math.round(contrato.transferencia_valor * 100))) : '');
        // Fechamento tem origem na avaliação de cada moto — o valor salvo no
        // contrato só entra como fallback com uma moto (ficaria divergente se a
        // avaliação for atualizada depois de o contrato já ter sido gerado).
        setTrocaValores(valoresTrocaIniciais(contrato));
        setObsInternas(contrato.observacoes_internas || '');
        setObsContrato(contrato.observacoes_contrato || '');
        setDataSinal(contrato.data_sinal ? new Date(contrato.data_sinal + 'T12:00:00') : undefined);
        setDataVencimento(contrato.data_vencimento_sinal ? new Date(contrato.data_vencimento_sinal + 'T12:00:00') : undefined);
        setValorSinal(atSinal != null ? formatCurrencyInput(String(Math.round(atSinal * 100))) : '');
        setValorVenda(atVenda != null ? formatCurrencyInput(String(Math.round(atVenda * 100))) : '');
        setSellout((freshEstoque as any)?.sellout ? formatCurrencyInput(String(Math.round(Number((freshEstoque as any).sellout) * 100))) : '');

        // Load formas de pagamento
        const { data: formas } = await supabase
          .from('formas_pagamento_contrato')
          .select('*')
          .eq('contrato_id', contrato.id)
          .order('created_at', { ascending: true });
        if (formas) {
          setFormasPagamento(formas.map(mapFormaRow));
        }

        const { data: ags } = await supabase
          .from('contratos_agregados')
          .select('agregado_id, descricao, valor, observacoes, cortesia, troco, voucher_vendedor_id, voucher_loja_id')
          .eq('contrato_id', contrato.id)
          .order('created_at', { ascending: true });
        setAgregados(((ags as any[]) || []).map((a) => ({
          agregado_id: a.agregado_id,
          descricao: a.descricao,
          valor: Number(a.valor) || 0,
          observacoes: a.observacoes ?? null,
          cortesia: !!a.cortesia,
          troco: !!a.troco,
          voucher_vendedor_id: a.voucher_vendedor_id ?? null,
          voucher_loja_id: a.voucher_loja_id ?? null,
        })));
      } else {
        // Reset
        setContratoId(null);
        setCpfCnpj(atCpf || '');
        setIpvaTipo('');
        setIpvaCotas('');
        setIpvaValor('');
        setTransferenciaTipo('');
        setTransferenciaValor('');
        setTrocaValores(valoresTrocaIniciais(null));
        setObsInternas('');
        setObsContrato('');
        setDataSinal(undefined);
        setDataVencimento(undefined);
        setFormasPagamento([]);
        setAgregados([]);
        setValorSinal(atSinal != null ? formatCurrencyInput(String(Math.round(atSinal * 100))) : '');
        setValorVenda(atVenda != null ? formatCurrencyInput(String(Math.round(atVenda * 100))) : '');
        setSellout((freshEstoque as any)?.sellout ? formatCurrencyInput(String(Math.round(Number((freshEstoque as any).sellout) * 100))) : '');
      }
      setLoading(false);
    };
    loadContrato();
  }, [open, atendimento.id]);

  // Valor default da NF-e de venda = valor de venda da moto.
  useEffect(() => {
    if (!open) return;
    setNfeValor((prev) => prev || valorVenda);
  }, [open, valorVenda]);

  // Observações na NF-e é só estado local (nunca lido de volta do banco) —
  // achado real: sem isso, ao reabrir/recarregar a tela depois de emitir em
  // homologação, o campo voltava vazio e a emissão em PRODUÇÃO saía sem a
  // observação que já tinha sido gravada na linha de homologação.
  useEffect(() => {
    if (nfe.nfe?.observacoes && !nfeObs) setNfeObs(nfe.nfe.observacoes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nfe.nfe?.observacoes]);

  // Observação gravada antes de 05/12/2026 vem no formato antigo
  // ("ALIENAÇÃO FIDUCIÁRIA <RAZÃO SOCIAL>") e, ao ser reaproveitada, tinha prioridade sobre o
  // texto novo: troca pelo padrão "ALIENAÇÃO FIDUCIÁRIA A FAVOR DE <RAZÃO> CNPJ: <CNPJ>".
  useEffect(() => {
    if (!nfeObs) return;
    let novo = nfeObs;
    for (const info of Object.values(razaoFinanceira)) {
      const atual = textoAlienacaoFiduciaria(info.razao, info.cnpj);
      const antigo = `ALIENAÇÃO FIDUCIÁRIA ${info.razao.trim().toUpperCase()}`;
      if (atual && novo.includes(antigo)) novo = novo.split(antigo).join(atual);
    }
    if (novo !== nfeObs) setNfeObs(novo);
  }, [nfeObs, razaoFinanceira]);

  // Razão social de financeiras lançadas que não estão (mais) ativas no catálogo.
  useEffect(() => {
    const faltando = [...new Set(
      formasPagamento
        .filter(fp => ehFinInstituicao(fp.tipo) && fp.cliente_fornecedor_id && !razaoFinanceira[fp.cliente_fornecedor_id])
        .map(fp => fp.cliente_fornecedor_id as string),
    )];
    if (faltando.length === 0) return;
    let cancel = false;
    supabase.from('clientes_fornecedores').select('id, nome_razao_social, cpf_cnpj').in('id', faltando).then(({ data }) => {
      if (cancel || !data?.length) return;
      setRazaoFinanceira(prev => {
        const novo = { ...prev };
        for (const r of data as any[]) if (r.nome_razao_social) novo[r.id] = { razao: r.nome_razao_social, cnpj: r.cpf_cnpj ?? null };
        return novo;
      });
    });
    return () => { cancel = true; };
  }, [formasPagamento, razaoFinanceira]);

  // Observações da NF-e: cada forma de pagamento com instituição (Financiamento /
  // Consórcio) vira "ALIENAÇÃO FIDUCIÁRIA A FAVOR DE <RAZÃO SOCIAL> CNPJ: <CNPJ>" (desde 13/11/2026
  // — antes vinha de um texto livre do cadastro da financeira no SisFin, removido).
  // Só preenche se ainda estiver vazio E não houver NF-e já emitida (mesmo homologação)
  // pra essa entidade, senão o valor já gravado na nota (rehydratado acima) tem prioridade.
  useEffect(() => {
    if (!open || !ehNfe || nfeObs || nfe.nfe) return;
    const ids = [...new Set(
      formasPagamento
        .filter(fp => ehFinInstituicao(fp.tipo) && fp.cliente_fornecedor_id)
        .map(fp => fp.cliente_fornecedor_id as string),
    )];
    if (ids.length === 0) return;
    let cancel = false;
    supabase
      .from('clientes_fornecedores')
      .select('id, nome_razao_social, cpf_cnpj')
      .in('id', ids)
      .then(({ data }) => {
        if (cancel) return;
        const info = new Map(((data as any[]) || []).map(r => [r.id as string, textoAlienacaoFiduciaria(r.nome_razao_social, r.cpf_cnpj)]));
        const linhas = ids
          .map(id => info.get(id))
          .filter((r): r is string => !!r);
        if (linhas.length) setNfeObs(prev => prev || linhas.join(' * '));
      });
    return () => { cancel = true; };
  }, [open, ehNfe, formasPagamento, nfeObs, nfe.nfe]);

  const alterarRetiradaPresencial = async (v: boolean) => {
    setRetiradaPresencial(v);
    const { error } = await supabase.from('atendimentos_motos').update({ retirada_presencial: v } as any).eq('id', atendimento.id);
    if (error) { setRetiradaPresencial(!v); toast.error('Não foi possível salvar a retirada presencial'); }
  };

  const retiradaPresencialCampo = (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="flex items-center gap-2">
        <Checkbox
          id="retirada-presencial"
          checked={retiradaPresencial}
          disabled={retiradaTravada || nfeEmProducao}
          onCheckedChange={(v) => alterarRetiradaPresencial(v === true)}
        />
        <Label htmlFor="retirada-presencial" className="cursor-pointer">Retirada Presencial</Label>
      </div>
      {!retiradaPresencial && <span className="text-xs text-amber-700">Retirada não presencial gera DIFAL</span>}
    </div>
  );

  const handleEmitirNf = (ambiente: 'homologacao' | 'producao') =>
    nfe.emitir({
      valor: parseCurrencyInput(nfeValor),
      observacoes: nfeObs || undefined,
      empresa_id: empresaId || undefined,
      ambiente,
      retirada_presencial: retiradaPresencial,
    });

  const resetPagamentoForm = () => {
    setNovaPagamentoTipo('');
    setNovaInstituicaoId('');
    setNovaObservacoes('');
    setFinValorEntrada('');
    setFinParcelas('');
    setFinValorParcelas('');
    setFinValorFinanciado('');
    setFinTaxaRetorno('');
    setNovaDataPagamento('');
    setOutroValor('');
  };

  /** Preenche o formulário com os dados de uma forma já lançada, para edição. */
  const handleEditPagamento = (fp: FormaPagamento) => {
    setEditingId(fp.id || null);
    setNovaPagamentoTipo(fp.forma_pagamento_id || '');
    // novaInstituicaoId guarda o id da linha em formas_pagamento_instituicoes, não o cliente_fornecedor_id.
    const instMatch = fp.cliente_fornecedor_id
      ? (instituicoesByForma[fp.forma_pagamento_id || ''] || []).find(i => i.cliente_fornecedor_id === fp.cliente_fornecedor_id)
      : undefined;
    setNovaInstituicaoId(instMatch?.id || '');
    setNovaObservacoes(fp.observacoes || '');
    setFinValorEntrada(fp.valor_entrada != null ? formatCurrencyInput(String(Math.round(fp.valor_entrada * 100))) : '');
    setFinParcelas(fp.numero_parcelas != null ? String(fp.numero_parcelas) : '');
    setFinValorParcelas(fp.valor_parcelas != null ? formatCurrencyInput(String(Math.round(fp.valor_parcelas * 100))) : '');
    setFinParcelaBalao(fp.parcela_balao != null ? formatCurrencyInput(String(Math.round(fp.parcela_balao * 100))) : '');
    setFinValorFinanciado(fp.valor_financiado != null ? formatCurrencyInput(String(Math.round(fp.valor_financiado * 100))) : '');
    setFinTaxaRetorno(fp.taxa_retorno_pct != null ? String(fp.taxa_retorno_pct) : '');
    setNovaDataPagamento(fp.data_pagamento || '');
    setOutroValor(fp.valor_total != null ? formatCurrencyInput(String(Math.round(fp.valor_total * 100))) : '');
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    resetPagamentoForm();
  };

  const handleAddPagamento = async () => {
    if (!novaPagamentoTipo) {
      toast.error('Selecione uma forma de pagamento');
      return;
    }

    const ehInst = ehFinInstituicao(novaFormaNome);
    const instSel = ehInst
      ? (instituicoesByForma[novaPagamentoTipo] || []).find(i => i.id === novaInstituicaoId)
      : undefined;
    if (ehInst && !instSel) {
      toast.error('Selecione o banco / administradora');
      return;
    }
    if (!novaDataPagamento) {
      toast.error('Informe a data do pagamento');
      return;
    }

    // Campos zerados por padrão para não deixar resíduo de outra forma ao editar (ex.: trocar Financiamento -> Pix).
    const formaData: any = {
      forma_pagamento_id: novaPagamentoTipo,
      tipo: novaFormaNome,
      valor_total: null,
      valor_entrada: null,
      numero_parcelas: null,
      valor_parcelas: null,
      parcela_balao: null,
      valor_financiado: null,
      taxa_retorno_pct: null,
      data_pagamento: null,
      cliente_fornecedor_id: null,
      financeira: null,
      observacoes: null,
    };

    if (ehFinanciamento(novaFormaNome)) {
      formaData.valor_entrada = parseCurrencyInput(finValorEntrada) || null;
      formaData.numero_parcelas = finParcelas ? parseInt(finParcelas) : null;
      formaData.valor_parcelas = parseCurrencyInput(finValorParcelas) || null;
      formaData.parcela_balao = parseCurrencyInput(finParcelaBalao) || null;
      formaData.valor_financiado = parseCurrencyInput(finValorFinanciado) || null;
      formaData.taxa_retorno_pct = parsePct(finTaxaRetorno);
    } else {
      formaData.valor_total = parseCurrencyInput(outroValor) || null;
      if (ehCredito(novaFormaNome)) {
        const n = Math.min(MAX_PARCELAS_CREDITO, Math.max(1, parseInt(finParcelas) || 1));
        formaData.numero_parcelas = n;
        formaData.valor_parcelas = formaData.valor_total != null ? Math.round((formaData.valor_total / n) * 100) / 100 : null;
      }
    }

    if (ehInst && instSel) {
      formaData.cliente_fornecedor_id = instSel.cliente_fornecedor_id;
      formaData.financeira = instSel.nome; // denormalizado p/ PDF e lista
    }
    // Observação é livre pra qualquer forma de pagamento, não só as vinculadas a instituição.
    formaData.observacoes = novaObservacoes.trim() || null;
    // Data do pagamento (obrigatória) — vira data_vencimento da parcela do compromisso a receber.
    formaData.data_pagamento = novaDataPagamento;

    // A soma das formas de pagamento pode passar do Valor Total: a sobra é troco ao cliente
    // (aviso abaixo das formas + compromisso a pagar TRC-D). Financiamento conta só o valor
    // financiado; na troca o valor de fechamento da moto já entra em `somaPagamentos`.
    if (valorTotalContrato > 0.005) {
      const contribNova = ehFinanciamento(novaFormaNome)
        ? Number(formaData.valor_financiado) || 0
        : Number(formaData.valor_total) || 0;
      const fpAntiga = editingId ? formasPagamento.find((f) => f.id === editingId) : undefined;
      const contribAntiga = fpAntiga
        ? (ehFinanciamento(fpAntiga.tipo) ? (Number(fpAntiga.valor_financiado) || 0) : (Number(fpAntiga.valor_total) || 0))
        : 0;
      const jaPago = somaPagamentos - contribAntiga;
      const sobra = jaPago + contribNova - valorTotalContrato;
      if (sobra > 0.005) {
        toast.warning(`As formas de pagamento passam do Valor Total em ${formatCurrency(sobra)}: a diferença será troco ao cliente.`);
      }
    }

    if (editingId) {
      const { data, error } = await supabase.from('formas_pagamento_contrato').update(formaData).eq('id', editingId).select().single();
      if (error) {
        toast.error('Erro ao salvar forma de pagamento');
        return;
      }
      setFormasPagamento(prev => prev.map(f => f.id === editingId ? mapFormaRow(data) : f));
      setEditingId(null);
      resetPagamentoForm();
      toast.success('Forma de pagamento atualizada');
      return;
    }

    // Ensure contrato exists first
    let cId = contratoId;
    if (!cId) {
      cId = await saveContrato();
      if (!cId) return;
    }

    const { data, error } = await supabase.from('formas_pagamento_contrato').insert({ ...formaData, contrato_id: cId }).select().single();
    if (error) {
      toast.error('Erro ao adicionar forma de pagamento');
      return;
    }
    setFormasPagamento(prev => [...prev, mapFormaRow(data)]);
    resetPagamentoForm();
    toast.success('Forma de pagamento adicionada');
  };

  const handleRemovePagamento = async (id: string) => {
    await supabase.from('formas_pagamento_contrato').delete().eq('id', id);
    setFormasPagamento(prev => prev.filter(f => f.id !== id));
    if (editingId === id) handleCancelEdit();
    toast.success('Forma de pagamento removida');
  };

  const saveContrato = async (): Promise<string | null> => {
    if (soLeitura) {
      if (nfeEmProducao) toast.error('Contrato bloqueado: NF-e de venda já emitida em produção.');
      return contratoId;
    }
    setSaving(true);
    const payload: any = {
      atendimento_id: atendimento.id,
      cpf_cnpj: cpfCnpj || null,
      empresa_id: empresaId || null,
      ipva_tipo: ipvaTipo || null,
      ipva_cotas: ipvaTipo === 'ambos' && ipvaCotas ? ipvaCotas : null,
      // Valor pago pela loja: vale para "Loja" (paga tudo) e "Ambos" (paga a parte dela).
      ipva_valor: (ipvaTipo === 'loja' || ipvaTipo === 'ambos') && ipvaValor?.trim() ? parseCurrencyInput(ipvaValor) : null,
      transferencia_tipo: transferenciaTipo || null,
      // R$ 0,00 é valor válido (ex.: repasse) — antes o `|| null` gravava vazio e o
      // campo obrigatório voltava em branco a cada abertura (2026-11-30).
      transferencia_valor: transferenciaTipo === 'cliente' && transferenciaValor.trim() ? parseCurrencyInput(transferenciaValor) : null,
      valor_quitacao: valorQuitacao?.trim() ? parseCurrencyInput(valorQuitacao) : null,
      valor_fechamento: parseCurrencyInput(valorFechamento) || null,
      observacoes_internas: obsInternas || null,
      observacoes_contrato: obsContrato || null,
      data_sinal: dataSinal ? format(dataSinal, 'yyyy-MM-dd') : null,
      data_vencimento_sinal: dataVencimento ? format(dataVencimento, 'yyyy-MM-dd') : null,
      // Sobra das formas de pagamento sobre o Valor Total: troco ao cliente. A edge
      // gerar-compromissos-proposta soma com os agregados de troco no compromisso TRC-D.
      troco_formas_pagamento: trocoFormasPagamento,
    };

    // Save valor_sinal/valor_venda to estoque, cpf_cnpj to cliente
    const estoqueUpdate: any = {};
    const parsedSinal = parseCurrencyInput(valorSinal);
    const parsedVenda = parseCurrencyInput(valorVenda);
    // Também no contrato: com a Moto de Interesse externa (fora do estoque) não há linha
    // de estoque para gravar e os valores sumiam ao salvar/gerar (caso real 2026-11-05).
    payload.valor_sinal = parsedSinal;
    payload.valor_venda = parsedVenda;
    if (parsedSinal !== null) estoqueUpdate.valor_sinal = parsedSinal;
    if (parsedVenda !== null) estoqueUpdate.valor_venda = parsedVenda;
    if (eh0kmVenda) estoqueUpdate.sellout = parseCurrencyInput(sellout) || 0;
    if (Object.keys(estoqueUpdate).length > 0) {
      if (motoIntNfe?.origem === 'estoque' && motoIntNfe?.estoque_moto_id) {
        // Filtra pelo id da moto (não por atendimento_venda_id): o contrato pode ser o
        // primeiro passo a gravar um valor, antes desse vínculo existir no estoque.
        estoqueUpdate.atendimento_venda_id = atendimento.id;
        const r = await supabase.from(estoqueTabela).update(estoqueUpdate).eq('id', motoIntNfe.estoque_moto_id).select('id');
        if (r.error || (r.data?.length ?? 0) === 0) {
          console.error('[contrato] Falha ao gravar Valor do Sinal / Valor da Venda no estoque', { error: r.error, matched: r.data?.length ?? 0, estoqueTabela });
          toast.error('Não foi possível salvar o Valor do Sinal / Valor da Venda (permissão no estoque). Avise um gerente.');
        }
      } else {
        await supabase.from(estoqueTabela).update(estoqueUpdate).eq('atendimento_venda_id', atendimento.id);
      }
    }
    // CPF/CNPJ do cliente é imutável: só grava se o cliente ainda não tinha um.
    if (cpfCnpj && atendimento.cliente_id && !cpfBloqueado) {
      await supabase.from('clientes_fornecedores').update({ cpf_cnpj: cpfCnpj }).eq('id', atendimento.cliente_id);
    }

    // Troca: este é o ÚNICO contrato gerado (não existe um "contrato de compra"
    // separado pra moto que entra) — Valor de Quitação e Valor de Fechamento
    // daqui precisam propagar pra avaliacoes, que é de onde o Pós-Compra/
    // ContratoCompraDialog leem pra liberar a emissão da NF-e de compra. Sem
    // isso, ficava só na linha do contrato de venda e nunca satisfazia aquele
    // gate — achado real: moto BDC9J54, quitação 0 salva aqui mas NF-e de
    // compra continuava bloqueada. Roda em Gerar Proposta (sinal) e em Gerar
    // Venda igual — o sinal costuma ser o primeiro save da negociação, então
    // não pode esperar a venda pra propagar.
    // Cada moto da troca grava a sua Quitação e o seu Fechamento.
    if (hasTroca) {
      for (const t of trocaItens) {
        const parsedFechamento = parseCurrencyInput(t.fechamento);
        await supabase.from('avaliacoes').update({
          valor_quitacao: t.quitacao.trim() ? parseCurrencyInput(t.quitacao) : null,
          quitacao_instituicao_id: quitacaoTrocaNum(t) > 0 ? (t.instituicao || null) : null,
          ...(parsedFechamento && parsedFechamento > 0 ? { valor_fechamento: parsedFechamento } : {}),
          // Trade-in só é gravado quando o campo aparece (troca por 0km ou já preenchido na avaliação).
          ...(podeTradeIn(t) ? { trade_in: t.tradeIn.trim() ? parseCurrencyInput(t.tradeIn) : null } : {}),
        } as any).eq('id', t.moto.id);
      }
    }

    // Agregados: substitui a lista inteira do contrato (delete + insert).
    const syncAgregados = async (cId: string) => {
      await supabase.from('contratos_agregados').delete().eq('contrato_id', cId);
      if (agregados.length > 0) {
        await supabase.from('contratos_agregados').insert(
          agregados.map((a) => ({
            contrato_id: cId,
            agregado_id: a.agregado_id,
            descricao: a.descricao,
            valor: Number(a.valor) || 0,
            observacoes: (a.observacoes ?? '').trim() || null,
            cortesia: !!a.cortesia,
            troco: !!a.troco,
            voucher_vendedor_id: a.voucher_vendedor_id ?? null,
            voucher_loja_id: a.voucher_loja_id ?? null,
          })),
        );
      }
    };

    if (contratoId) {
      const { error } = await supabase.from('contratos').update(payload).eq('id', contratoId);
      if (error) {
        toast.error('Erro ao salvar contrato');
        setSaving(false);
        return null;
      }
      await syncAgregados(contratoId);
      setSaving(false);
      return contratoId;
    } else {
      const { data, error } = await supabase.from('contratos').insert(payload).select().single();
      if (error) {
        toast.error('Erro ao criar contrato');
        setSaving(false);
        return null;
      }
      setContratoId(data.id);
      await syncAgregados(data.id);
      setSaving(false);
      return data.id;
    }
  };

  // Sellout é dado só de margem (fora da NF e da cobrança): pode ser incluído/editado em qualquer
  // etapa, inclusive com a NF-e emitida e o contrato travado. Grava direto no estoque da 0km.
  const [salvandoSellout, setSalvandoSellout] = useState(false);
  const salvarSelloutIsolado = async () => {
    if (!eh0kmVenda) return;
    setSalvandoSellout(true);
    const valor = parseCurrencyInput(sellout) || 0;
    const q = supabase.from('estoque_motos_novas').update({ sellout: valor } as any);
    const r = await (motoIntNfe?.origem === 'estoque' && motoIntNfe?.estoque_moto_id
      ? q.eq('id', motoIntNfe.estoque_moto_id)
      : q.eq('atendimento_venda_id', atendimento.id)).select('id');
    setSalvandoSellout(false);
    if (r.error || (r.data?.length ?? 0) === 0) {
      console.error('[contrato] Falha ao gravar Sellout', r.error);
      toast.error('Não foi possível salvar o Sellout. Avise um gerente.');
      return;
    }
    toast.success('Sellout salvo');
    onSaved?.();
  };

  const handleSave = async () => {
    const id = await saveContrato();
    if (id) {
      toast.success('Proposta salva com sucesso!');
      onSaved?.();
      onOpenChange(false);
    }
  };

  const handleClienteSaved = async (savedId: string) => {
    setClienteTocado(true);
    const { data } = await supabase
      .from('clientes_fornecedores')
      .select('*, clientes_fornecedores_enderecos(*)')
      .eq('id', savedId)
      .maybeSingle();
    if (data) {
      setClienteRecord(data);
      if ((data as any).cpf_cnpj) {
        setCpfCnpj(formatCpfCnpj((data as any).cpf_cnpj));
        setClienteCpfOriginal(String((data as any).cpf_cnpj));
      }
    }
    setEditandoCliente(false);
  };

  // Resumo do cliente (quando o cadastro está completo) — igual ao contrato de compra.
  const cli = clienteRecord;
  const isJuridica = ((cli?.cpf_cnpj || '').replace(/\D/g, '').length > 11) || (cli as any)?.tipo_pessoa === 'juridica';
  // Dados fiscais da empresa emitente selecionada — só exibidos quando o
  // cliente é PJ (contexto B2B em que essa conferência importa mais).
  const empresaSel = empresasLoja.find((x) => x.id === empresaId) ?? null;
  // Endereço COMERCIAL (tipo='fiscal') — o cliente pode ter mais de uma linha
  // (ex.: 'residencial', PJ) em clientes_fornecedores_enderecos.
  const cliEndereco = (cli?.clientes_fornecedores_enderecos as any[] | undefined)?.find((e) => e.tipo === 'fiscal')
    ?? cli?.clientes_fornecedores_enderecos?.[0] ?? null;
  // Endereço RESIDENCIAL (ATPV) — só existe (2ª linha) pra PJ que preencheu no cadastro.
  const cliEnderecoAtpv = (cli?.clientes_fornecedores_enderecos as any[] | undefined)?.find((e) => e.tipo === 'residencial') ?? null;
  // Troca em que a loja fica devendo pro cliente (valor de fechamento da moto que
  // entra maior que o da moto vendida): mostra o card de dados bancários, só
  // informativo. Desde 2026-10-13 os dados bancários não são obrigatórios em
  // nenhum fluxo de moto que entra (compra, consignação, intermediação, troca).
  const lojaPagaCliente = hasTroca
    && parseCurrencyInput(valorFechamento) > parseCurrencyInput(valorVenda);
  const cadastroCompleto = cadastroClienteCompleto(cli, cliEndereco, { exigirBancarios: false });
  // Pendências de cadastro para emissão de NF-e, por card. Só usadas quando ehNfe.
  const pendenciasNf = pendenciasCadastroCliente(cli, cliEndereco, { exigirBancarios: false });
  const nfSemPendencias = semPendencias(pendenciasNf);
  const fmtTelefone = (v: string | null | undefined) => {
    const d = (v || '').replace(/\D/g, '');
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return v || undefined;
  };


  // Get moto de interesse data
  const motoInt = motosInteresse[0];
  const estItem = motoInt?.origem === 'estoque' && motoInt?.estoque_moto_id ? estoqueData[motoInt.estoque_moto_id] : null;


  // "Avaliador" exibido em cada card Moto do Cliente é o usuário registrado na
  // avaliação daquela moto (avaliador_id), não quem está emitindo a NF-e agora.
  const [avaliadorTrocaNomes, setAvaliadorTrocaNomes] = useState<Record<string, string>>({});
  const avaliadorIdsTroca = [...new Set(trocaItens.map((t) => t.av?.avaliador_id).filter(Boolean) as string[])].sort().join(',');
  useEffect(() => {
    if (!open || !avaliadorIdsTroca) { setAvaliadorTrocaNomes({}); return; }
    let cancel = false;
    (supabase as any)
      .from('user_roles')
      .select('user_id, nome')
      .in('user_id', avaliadorIdsTroca.split(','))
      .eq('projeto_id', BPM_PROJETO_ID)
      .then(({ data }: any) => {
        if (cancel) return;
        const nomes: Record<string, string> = {};
        for (const r of (data as any[]) || []) if (r.nome) nomes[r.user_id] = firstLastName(r.nome);
        setAvaliadorTrocaNomes(nomes);
      });
    return () => { cancel = true; };
  }, [open, avaliadorIdsTroca]);

  const buildPdfData = (): ContratoPdfData | null => {
    const produtoMarca = estItem?.marca || motoInt?.marca || '';
    const produtoModelo = estItem?.modelo || motoInt?.modelo || '';
    const produtoAnoFab = estItem?.ano_fabricacao || '';
    const produtoAnoMod = estItem?.ano_modelo || motoInt?.ano || '';
    // Moto 0km normalmente ainda não tem placa — usa o chassi do estoque (estoque_motos_novas) nesse caso.
    const produtoPlaca = (estItem?.placa || '')?.replace(/-/g, '') || estItem?.chassi || motoInt?.chassi || 'N/A';
    const produtoCor = (estItem?.cor || '').toUpperCase();

    // Cliente: prioriza o registro completo carregado (cli) — o `atendimento.cliente`
    // da prop pode vir parcial (ex.: PJ sem razão social/telefone).
    const cliPdf = cli || atendimento.cliente || {};
    const telefoneCliente = cliPdf.telefone || cliPdf.telefone_comercial || '';
    const maskCep = (v: string) => { const d = String(v || '').replace(/\D/g, '').slice(0, 8); return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d; };
    const enderecoCompleto = cliEndereco
      ? [
          [cliEndereco.logradouro, cliEndereco.numero].filter(Boolean).join(', '),
          cliEndereco.complemento,
          cliEndereco.bairro,
          [cliEndereco.cidade, cliEndereco.uf].filter(Boolean).join('/'),
          cliEndereco.cep ? `CEP ${maskCep(cliEndereco.cep)}` : null,
        ].filter(Boolean).join(' - ')
      : '';

    const pdfData: ContratoPdfData = {
      loja: atendimento.loja,
      empresaMotoInteresse: estItem?.empresa || null,
      nomeCliente: cliPdf.nome_razao_social || '',
      telefone: (telefoneCliente ? formatPhone(telefoneCliente) : telefoneCliente) || '',
      emailCliente: cliPdf.email || '',
      enderecoCompleto,
      cpfCnpj: formatCpfCnpj(cpfCnpj),
      produtoMarca: produtoMarca.toUpperCase(),
      produtoModelo: produtoModelo.toUpperCase(),
      produtoAnoFabMod: [produtoAnoFab, produtoAnoMod].filter(Boolean).join('/'),
      produtoAnoFabricacao: produtoAnoFab,
      produtoAnoModelo: produtoAnoMod,
      produtoCor,
      produtoPlacaChassi: produtoPlaca,
      vendedorNome: userName || 'Vendedor',
      valorSinal: `R$ ${valorSinal}`,
      valorVenda: `R$ ${valorVenda}`,
      valorTotal: formatCurrency(valorTotalContrato),
      transferenciaTipo: transferenciaTipo || null,
      transferenciaValor: transferenciaValor ? `R$ ${transferenciaValor}` : null,
      ipvaTipo: ipvaTipo || null,
      ipvaCotas: ipvaCotas || null,
      observacoes: obsContrato || '',
      dataSinal: dataSinal ? format(dataSinal, "dd/MM/yyyy", { locale: ptBR }) : '',
      dataVencimento: dataVencimento ? format(dataVencimento, "dd/MM/yyyy", { locale: ptBR }) : '',
      formasPagamento: formasPagamento.map(f => {
        const fmt = (v: number | null | undefined) => v ? `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : 'R$ 0,00';
        const dataPagamento = f.data_pagamento
          ? format(new Date(`${f.data_pagamento}T00:00:00`), 'dd/MM/yyyy', { locale: ptBR })
          : '';
        if (ehFinanciamento(f.tipo)) {
          return {
            tipo: 'financiamento',
            descricao: f.tipo || 'Financiamento',
            valor: fmt(f.valor_financiado),
            financeira: f.financeira || '',
            alienacao: (f.cliente_fornecedor_id && textoAlienacao(razaoFinanceira[f.cliente_fornecedor_id])) || '',
            valorEntrada: fmt(f.valor_entrada),
            numeroParcelas: f.numero_parcelas || 0,
            valorParcelas: fmt(f.valor_parcelas),
            parcelaBalao: f.parcela_balao != null ? fmt(f.parcela_balao) : '',
            valorFinanciado: fmt(f.valor_financiado),
            dataPagamento,
            observacoes: f.observacoes || '',
          };
        }
        return {
          tipo: f.tipo,
          descricao: ehCredito(f.tipo) && (f.numero_parcelas ?? 1) > 1
            ? `${tipoLabel(f.tipo)} em ${f.numero_parcelas}x de ${fmt(f.valor_parcelas)}`
            : tipoLabel(f.tipo),
          valor: fmt(f.valor_total),
          financeira: f.financeira || '',
          dataPagamento,
          observacoes: f.observacoes || '',
        };
      }),
      agregados: agregados.map((a) => ({
        descricao: a.descricao,
        valor: `R$ ${(Number(a.valor) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`,
        cortesia: !!a.cortesia,
        troco: !!a.troco,
        observacoes: a.observacoes || '',
      })),
    };

    // Troca info
    if (hasTroca) {
      pdfData.trocas = trocaItens.map((t) => ({
        marca: (t.moto.marca || '').toUpperCase(),
        modelo: (t.moto.modelo || '').toUpperCase(),
        anoFabMod: [t.moto.ano_fabricacao, t.moto.ano_modelo].filter(Boolean).join('/'),
        placaChassi: (t.moto.placa || '')?.replace(/-/g, '') || 'N/A',
        km: t.moto.km || 'N/A',
        valorQuitacao: `R$ ${t.quitacao || '0,00'}`,
        // Sem Valor de Fechamento, usa o repasse de compra ao cliente
        // (Avaliação − Custos Loja), igual ao cálculo do Valor Faltante.
        valorNegociado: parseCurrencyInput(t.fechamento) > 0
          ? `R$ ${t.fechamento}`
          : formatCurrency(repasseTroca(t.av)),
      }));
      pdfData.troca = pdfData.trocas[0];
    }

    return pdfData;
  };

  // Venda de moto de REPASSE (pedido do usuário, 2026-11-30): o contrato de venda é o
  // mesmo Contrato de Repasse da compra, com a empresa como REPASSADORA e o cliente
  // final como RECEBEDORA. O sinal continua no modelo normal.
  const vendaRepasse = estItem?.fonte === 'seminova' && estItem?.tipo_aquisicao === 'repasse';
  const gerarPdfVenda = async (pdfData: ContratoPdfData, variant: 'sinal' | 'venda') => {
    if (variant !== 'venda' || !vendaRepasse) return generateContratoPdf(pdfData, variant);
    return generateContratoCompraPdf({
      loja: atendimento.loja,
      empresa: empresaContratoVenda(pdfData.loja, pdfData.empresaMotoInteresse),
      nomeCliente: pdfData.nomeCliente,
      telefone: pdfData.telefone,
      cpfCnpj: pdfData.cpfCnpj,
      marca: pdfData.produtoMarca,
      modelo: pdfData.produtoModelo,
      anoFabMod: pdfData.produtoAnoFabMod || '-',
      placa: pdfData.produtoPlacaChassi,
      km: estItem?.km ? String(estItem.km) : '-',
      valorQuitacao: '-',
      valorFechamento: '-',
      abatimentos: '-',
      repasseCliente: pdfData.valorTotal || pdfData.valorVenda,
      observacoes: pdfData.observacoes,
      dataContrato: pdfData.dataSinal || '-',
      temAcessorios: estItem?.tem_acessorios ?? null,
      acessoriosDescricao: estItem?.acessorios_descricao ?? null,
      repasseVenda: true,
      renavam: estItem?.renavam ?? null,
      formasPagamento: formasPagamento.map((f) => ({
        tipo: tipoLabel(f.tipo),
        valor: ehFinanciamento(f.tipo) ? (f.valor_financiado ?? null) : (f.valor_total ?? null),
        numeroParcelas: f.numero_parcelas ?? null,
        valorParcelas: f.valor_parcelas ?? null,
        dataPagamento: f.data_pagamento ?? null,
      })),
    });
  };

  const validateForGeneration = (variant: 'sinal' | 'venda'): boolean => {
    const erros = variant === 'venda' ? errosGeracaoVenda : errosGeracao;
    if (erros.length > 0) {
      toast.error(`Preencha os campos obrigatórios: ${erros.join(', ')}`);
      return false;
    }
    return true;
  };

  const handleGerar = async (variant: 'sinal' | 'venda' = 'sinal') => {
    // Somente leitura (NF-e já em produção): isso é uma REIMPRESSÃO do contrato
    // já fechado, não uma proposta nova — não faz sentido barrar por "campos
    // obrigatórios" que fazem sentido pra gerar, não pra reabrir um PDF já
    // fiscalmente concluído. Achado real: contrato de 9 dias (venda 0km já
    // com NF-e em produção) travando com "Preencha os campos obrigatórios"
    // ao tentar só reimprimir.
    if (!soLeitura && !validateForGeneration(variant)) return;
    // Venda de moto nova (Ducati): exige a moto do estoque de novas selecionada.
    if (variant === 'venda' && !soLeitura && exigeMotoNovaParaVenda) {
      toast.error('Selecione a moto do estoque de novas na Moto de Interesse para gerar a venda. Sem ela, só é possível gerar o sinal.');
      return;
    }
    // Só a proposta de VENDA exige as formas de pagamento cobrindo 100% do total.
    if (variant === 'venda' && !soLeitura && valorFaltante > 0.005) {
      toast.error(`As formas de pagamento ainda não cobrem o Valor Total. Valor faltante: ${formatCurrency(valorFaltante)}.`);
      return;
    }

    setGenerating(true);
    // Somente leitura (NF-e de venda já emitida em produção): não salva nada, só
    // regera o PDF a partir do contrato já persistido — download continua liberado.
    const id = soLeitura ? contratoId : await saveContrato();
    if (!id) {
      setGenerating(false);
      return;
    }

    // Cada Voucher Equipamentos direcionado -> um atendimento no CRM (cria/atualiza);
    // os que saíram da proposta -> encerra os que estiverem em aberto. Antes do PDF:
    // se o CRM recusar (ex.: atendimento já finalizado lá), a proposta não sai.
    if (!soLeitura && lojasVendedoresVoucher.length > 0) {
      const vouchers = agregados
        .filter((a) => ehVoucherEquipamentos(a.descricao) && a.voucher_vendedor_id)
        .map((a) => ({ vendedor_id: a.voucher_vendedor_id as string, valor: Number(a.valor) || 0, loja_id: a.voucher_loja_id ?? null }));
      const { error: voucherErr } = await sincronizarVouchersEquipamentos(atendimento.id, vouchers);
      if (voucherErr) {
        toast.error(voucherErr.message || 'Erro ao enviar o voucher de equipamentos para o CRM');
        setGenerating(false);
        return;
      }
    }

    try {
      const pdfData = buildPdfData();
      if (!pdfData) throw new Error('Dados insuficientes');

      // Registra a geração ANTES do download do PDF: no celular o download pode
      // falhar e, antes, o registro (que libera a etapa seguinte e o contas a receber) não era
      // gravado (achado UJL2F09, iPhone, 2026-10-09).
      // Histórico de movimentações: toda geração registra, inclusive o re-download
      // de proposta já fechada (pedido do usuário, 2026-10-20).
      if (user) {
        await supabase.from('status_history').insert({
          entity_type: 'showroom',
          entity_id: atendimento.id,
          status: variant === 'venda' ? 'contrato_de_venda' : 'contrato_de_sinal',
          changed_by: user.id,
          changed_by_name: userName || 'Vendedor',
        });
      }
      if (!soLeitura) {
        setJaGerado(true);

        // Proposta de VENDA → gera o compromisso financeiro a receber (parcelas =
        // formas de pagamento) e, se houver troca, o a pagar da moto da troca.
        // Best-effort: não bloqueia o PDF nem a tela.
        if (variant === 'venda') {
          supabase.functions
            .invoke('gerar-compromissos-proposta', { body: { acao: 'venda', atendimento_id: atendimento.id } })
            .then(({ error }) => { if (error) console.error('gerar-compromissos-proposta (venda)', error); });
        }
      }

      try {
        await gerarPdfVenda(pdfData, variant);
      } catch (pdfErr) {
        console.error('Erro ao baixar o PDF do contrato:', pdfErr);
        toast.warning('Contrato gerado, mas não foi possível baixar o PDF neste aparelho. Use "Baixar" ou "Visualizar" para tentar de novo.');
      }
      toast.success(variant === 'venda' ? 'Proposta de venda gerada com sucesso!' : 'Proposta gerada com sucesso!');
      // Mesmo desfecho do Salvar: os dados já foram gravados (saveContrato acima),
      // a lista recarrega e a tela fecha.
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      console.error('Erro ao gerar PDF:', err);
      toast.error('Erro ao gerar o contrato PDF');
    } finally {
      setGenerating(false);
    }
  };

  

  const handleVisualizar = async () => {
    if (!validateForGeneration('sinal')) return;

    setViewing(true);
    try {
      const id = soLeitura ? contratoId : await saveContrato();
      if (!id) { setViewing(false); return; }
      const pdfData = buildPdfData();
      if (!pdfData) throw new Error('Dados insuficientes');
      await generateContratoPdf(pdfData, 'sinal');
      toast.success('Proposta visualizada');
    } catch (err) {
      console.error('Erro ao visualizar PDF:', err);
      toast.error('Erro ao visualizar o contrato PDF');
    } finally {
      setViewing(false);
    }
  };

  const lojaLower = (atendimento.loja || '').toLowerCase();
  // Atendimento Ducati = negociação de moto 0km. A VENDA (contrato de venda) exige
  // a moto do estoque de novas selecionada; sem ela, só sinal / contrato de sinal.
  const ehAtendimentoMotoNova = lojaLower.startsWith('ducati');
  const motoNovaEstoqueSelecionada = !!estItem && ((estItem as any).fonte === '0km' || (estItem as any).tipo === '0km');
  const exigeMotoNovaParaVenda = ehAtendimentoMotoNova && !motoNovaEstoqueSelecionada;
  const canGerarVenda = ['ducati bsb', 'ducati fln', 'ducati poa', '299i', '299s', '299f', '299p', 'aventura'].includes(lojaLower)
    && atendimento.situacao === 'vendido'
    && !exigeMotoNovaParaVenda;

  const tipoLabel = (tipo: string) => tipo || '—';

  // Total de taxas administrativas cobrado do CLIENTE. Hoje só a transferência tem valor
  // e só é cobrada do cliente quando o tipo é "Cliente" (IPVA: o valor informado é a parte
  // da loja; "cliente"/"ambos" não têm valor numérico da parte do cliente).
  const totalTaxasCliente = transferenciaTipo === 'cliente' ? (parseCurrencyInput(transferenciaValor) || 0) : 0;

  // Preço de referência da moto: "Preço Ação" quando existir (> 0), senão o "Preço" de tabela.
  // Usado em todos os cálculos e comparações de venda.
  const precoTabela = (Number(estItem?.preco_acao) || 0) > 0 ? Number(estItem.preco_acao) : (Number(estItem?.preco) || 0);
  const vendaNum = parseCurrencyInput(valorVenda);
  // Variação da venda vs. preço de referência: + = acréscimo (verde), − = desconto (vermelho).
  const vendaVarPct = precoTabela > 0 && vendaNum > 0 ? ((vendaNum - precoTabela) / precoTabela) * 100 : null;
  // Acréscimo/desconto exibido como percentual inteiro (arredondado).
  const vendaVarPctInt = vendaVarPct != null ? Math.round(vendaVarPct) : null;

  // --- KPIs do resumo (abaixo do card Formas de Pagamento) ---
  // Agregado marcado como cortesia ou troco não é cobrado do cliente — fora de todo cálculo.
  const totalAgregados = agregados.reduce((s, a) => s + (a.cortesia || a.troco ? 0 : Number(a.valor) || 0), 0);
  const totalTaxasEAgregados = totalAgregados + totalTaxasCliente;
  // O que o cliente deve: venda + agregados + taxas administrativas cobradas do cliente.
  const valorTotalContrato = vendaNum + totalTaxasEAgregados;
  // O que já está coberto pelas formas de pagamento (financiamento = só o valor financiado,
  // a entrada é lançada à parte; demais = valor total) + o valor de fechamento da moto do
  // cliente, quando há troca.
  const somaFormasPagamento = formasPagamento.reduce((s, fp) => (
    ehFinanciamento(fp.tipo)
      ? s + (Number(fp.valor_financiado) || 0)
      : s + (Number(fp.valor_total) || 0)
  ), 0);
  // Repasse ao cliente pela moto da troca (mesma conta do card "Moto do Cliente":
  // avaliação de compra − custos da loja).
  // Custos da loja ausentes contam como 0 — o valor de aquisição da moto do
  // cliente (Avaliação Compra) tem de entrar no abatimento mesmo sem custos.
  const repasseTroca = (av: any) => (av?.avaliacao_compra != null
    ? Math.max(Number(av.avaliacao_compra) - Number(av.previsao_custos_loja ?? 0), 0)
    : 0);
  // O quanto cada moto da troca abate do Valor Faltante — a base é:
  //  - com Valor de Fechamento preenchido: o próprio Valor de Fechamento;
  //  - sem Valor de Fechamento: o repasse de compra (Avaliação − Custos Loja).
  // O Trade-in (bônus da montadora na troca por 0km) SOMA ao valor da moto do
  // cliente (pedido do usuário, 2026-11-03) e o Valor de Quitação (financiamento/
  // dívida da moto) sai — o saldo líquido é o que de fato entra como pagamento:
  // fechamento + trade-in − quitação.
  // Várias motos na troca: soma o líquido de cada uma.
  const abatimentoMotoTroca = (t: (typeof trocaItens)[number]) => {
    const fechamentoNum = parseCurrencyInput(t.fechamento);
    const quitacaoNum = t.quitacao.trim() ? parseCurrencyInput(t.quitacao) : 0;
    const tradeInNum = t.tradeIn.trim() ? parseCurrencyInput(t.tradeIn) : 0;
    const base = fechamentoNum > 0 ? fechamentoNum : repasseTroca(t.av);
    return Math.max(base + tradeInNum - quitacaoNum, 0);
  };
  const abatimentoTroca = hasTroca
    ? trocaItens.reduce((s, t) => s + abatimentoMotoTroca(t), 0)
    : 0;
  const somaPagamentos = somaFormasPagamento + abatimentoTroca;
  const valorFaltante = valorTotalContrato - somaPagamentos;
  // Troco ao cliente: o que as formas de pagamento passam do Valor Total + agregados marcados
  // como troco. Os dois somam no mesmo compromisso a pagar (TRC-D) do Financeiro, criado só na
  // proposta de VENDA (gerar-compromissos-proposta); a de sinal aceita a sobra e não gera nada.
  const trocoFormasPagamento = valorFaltante < -0.005 ? Math.round(-valorFaltante * 100) / 100 : 0;
  const trocoAgregados = agregados.reduce((s, a) => s + (a.troco ? Number(a.valor) || 0 : 0), 0);
  const trocoTotal = trocoFormasPagamento + trocoAgregados;

  // Campos obrigatórios pendentes para gerar o contrato (sinal/venda), na mesma
  // ordem em que os cards aparecem na tela. Sem toast — usado tanto pelo aviso
  // abaixo do título quanto pela validação (com toast) em validateForGeneration.
  const isDucati = atendimento.loja?.toLowerCase().startsWith('ducati');
  const buildErrosGeracao = (variant: 'sinal' | 'venda'): string[] => {
    const errors: string[] = [];
    // Specs fiscais da 0km só valem para a NF-e: a proposta (sinal ou venda) pode ser gerada sem
    // elas; só a NF-e de venda fica bloqueada (pedido do usuário, 2026-11-23).
    if (!empresaId) errors.push('Empresa vendedora');
    if (!cpfCnpj) errors.push('CPF/CNPJ do cliente');
    // Cadastro completo do cliente (e-mails, telefone comercial, endereço, dados
    // bancários quando há troca) só é exigido pra fechar a Proposta de VENDA —
    // é o que a NF-e vai precisar depois. O sinal não exige.
    if (variant === 'venda') {
      if (pendenciasNf.cliente.includes('E-mail')) errors.push('E-mail para contato');
      if (pendenciasNf.cliente.includes('E-mail para NF')) errors.push('E-mail para NF');
      if (pendenciasNf.cliente.includes('Telefone comercial')) errors.push('Telefone comercial');
      if (pendenciasNf.endereco.length > 0) errors.push('CEP + Endereço');
    }
    if (!motoInt && !estItem) errors.push('Moto de Interesse');
    if (!valorSinal) errors.push('Valor do Sinal');
    if (!valorVenda) errors.push('Valor da Venda');
    if (!isDucati && !ipvaTipo) errors.push('IPVA');
    if (!isDucati && ipvaTipo === 'ambos' && !ipvaCotas) errors.push('Número de Cotas do IPVA');
    if (!isDucati && (ipvaTipo === 'loja' || ipvaTipo === 'ambos') && !ipvaValor) errors.push('Valor do IPVA');
    if (!transferenciaTipo) errors.push(transferenciaLabel);
    if (transferenciaTipo === 'cliente' && !transferenciaValor) errors.push(transferenciaValorLabel);
    // Fechamento e Quitação da moto do cliente já valem pro Sinal também —
    // precisam estar certos cedo porque o Pós-Compra da moto que entra pode
    // andar em paralelo, antes da Venda ser fechada. Só a cobertura das
    // formas de pagamento continua exclusiva da Proposta de VENDA (no sinal
    // ainda pode não estar tudo acertado).
    if (hasTroca && faltaFechamentoTroca) {
      errors.push(trocaItens.length > 1 ? 'Valor de Fechamento de cada moto do cliente' : 'Valor de Fechamento da moto do cliente');
    }
    if (hasTroca && faltaQuitacaoTroca) {
      errors.push(trocaItens.length > 1 ? 'Valor de Quitação de cada moto do cliente' : 'Valor de Quitação da moto do cliente');
    }
    if (hasTroca && faltaBancoTroca) errors.push('Banco / Consórcio da quitação da moto do cliente');
    if (variant === 'venda' && valorFaltante > 0.005) errors.push('Formas de Pagamento');
    if (!obsContrato || !obsContrato.trim()) errors.push('Observações do Contrato');
    if (!dataSinal) errors.push('Data do Sinal');
    if (!dataVencimento) errors.push('Data de Vencimento do Sinal');
    return errors;
  };
  const errosGeracao = buildErrosGeracao('sinal');
  const errosGeracaoVenda = buildErrosGeracao('venda');

  // Só libera gerar contrato quando não há campo obrigatório pendente E as formas
  // de pagamento cobrem 100% do Valor Total (valor faltante zerado).
  const vendaBloqueadaAprovacao = !vendaLiberada(atendimento as any);
  // Contrato de SINAL: campos obrigatórios preenchidos e Valor da Venda definido.
  // NÃO exige aprovação do master nem que as formas de pagamento cubram 100% do
  // total — o sinal é "paga o sinal agora, o resto até o vencimento".
  const podeGerarSinal = errosGeracao.length === 0 && valorTotalContrato > 0.005;
  // Contrato de VENDA (proposta finalizada): além do acima, exige a quitação
  // da troca (quando houver), formas de pagamento cobrindo 100% do Valor
  // Total e aprovação do master.
  const podeGerarContrato = errosGeracaoVenda.length === 0 && valorTotalContrato > 0.005
    && valorFaltante <= 0.005 && !vendaBloqueadaAprovacao && !exigeMotoNovaParaVenda;

  // Pendências da emissão da NF-e de venda — as mesmas travas dos botões e de
  // emitir-nfe-compra, listadas antes do clique (igual às da proposta). As de
  // produção só valem para o botão "NF-e (Produção)".
  // Moto 0km: produção exige os valores de ICMS-ST retido (da NF de entrada).
  const stRetidoOk = !eh0kmVenda || (
    parseCurrencyInput(stBcRetido) > 0 &&
    parseCurrencyInput(stValorSubstituto) > 0 &&
    parseCurrencyInput(stValorRetido) > 0
  );
  const pendenciasEmissaoNf: string[] = [];
  const pendenciasProducaoNf: string[] = [];
  if (ehNfe && !loading && (podeEmitirNova || podeReemitirHomolog)) {
    if (!empresaId) pendenciasEmissaoNf.push('Empresa vinculada à loja do atendimento');
    if (!contratoId) pendenciasEmissaoNf.push('Proposta de venda gerada');
    if (!estItemNfe) pendenciasEmissaoNf.push('Moto do estoque vinculada à Moto de Interesse');
    else if (estItemNfe.status === 'servico') pendenciasEmissaoNf.push('Moto em serviço (preparação/oficina): a NF-e sai depois da conclusão');
    else if (!['vendido', 'sinal'].includes(String(estItemNfe.status ?? ''))) pendenciasEmissaoNf.push('Moto marcada como vendida no atendimento');
    if (consignadaVenda && !consignadaComCompra) pendenciasEmissaoNf.push('Moto consignada: devolução simbólica e NF-e de compra (Pós-Compra)');
    if (veicProdBloqueado) pendenciasEmissaoNf.push(`Dados fiscais da moto 0km (${veicProdFaltando.join(', ')}) — Estoque → "Dados Fiscais (NF-e)"`);
    if (hasTroca && faltaQuitacaoTroca) pendenciasEmissaoNf.push(trocaItens.length > 1 ? 'Valor de Quitação de cada moto do cliente' : 'Valor de Quitação da moto do cliente');
    if (hasTroca && faltaBancoTroca) pendenciasEmissaoNf.push('Banco / Consórcio da quitação da moto do cliente');
    pendenciasNf.cliente.forEach((p) => pendenciasEmissaoNf.push(`Cadastro do cliente: ${p}`));
    pendenciasNf.endereco.forEach((p) => pendenciasEmissaoNf.push(`Endereço do cliente: ${p}`));
    pendenciasNf.bancario.forEach((p) => pendenciasEmissaoNf.push(`Dados bancários do cliente: ${p}`));
    if (parseCurrencyInput(nfeValor) <= 0) pendenciasEmissaoNf.push('Valor da nota');
    // Sem homologação (2026-10-20): as travas que eram "só de produção" valem pra emissão.
    if (!stRetidoOk) pendenciasEmissaoNf.push('ICMS-ST retido da NF de entrada da moto (BC, ICMS do substituto e ICMS-ST)');
    if (hasTroca && !trocaCompraProdOk) pendenciasEmissaoNf.push('NF-e de compra da moto da troca');
  }

  if (!open) return null;

  return (
    <div className="space-y-4 animate-fade-in pb-10">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => onOpenChange(false)}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <FileText className="h-5 w-5 text-primary" /> {ehNfe ? 'Emissão de NF-e de Venda' : 'Emissão de Proposta'}
        </h1>
        {ehNfe && <NfeStatusBadge nfe={nfe} />}
        <div className="ml-auto flex items-center gap-3">
          {retiradaPresencialCampo}
          {ehNfe && (
            <NfeDanfeButton nfe={nfe} placaOuChassi={estItemNfe?.placa || estItemNfe?.chassi || motoIntNfe?.chassi} />
          )}
        </div>
      </div>

      {/* Moto em demonstração (2026-12-09): a dona fatura a venda, mesmo com o atendimento nesta loja. */}
      {estItemNfe?.demonstracao_empresa && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Moto em demonstração da empresa {estItemNfe.demonstracao_empresa}: a NF-e de venda sai pelo CNPJ da {estItemNfe.demonstracao_empresa}
          {estItemNfe.demonstracao_retorno_nfe_id ? '.' : ', depois do retorno da demonstração (Estoque > Transferir).'}
        </div>
      )}

      {!ehNfe && vendaBloqueadaAprovacao && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5" /> Proposta aguardando aprovação — o contrato de sinal já pode ser gerado; a proposta de venda libera após a aprovação do seu Gestor.
        </div>
      )}

      {veicProdBloqueado && !ehNfe && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Moto sem os dados fiscais de entrada: a proposta pode ser gerada, mas a NF-e de venda só sai depois que eles forem incluídos. Fale com o responsável pelo Administrativo.
        </div>
      )}

      {!soLeitura && errosGeracaoVenda.length > 0 && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700">
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" /> Informações pendentes para geração de proposta:
          </div>
          <ul className="mt-3 list-disc pl-6 space-y-0.5">
            {errosGeracaoVenda.map((erro) => <li key={erro}>{erro}</li>)}
          </ul>
        </div>
      )}

      {(pendenciasEmissaoNf.length > 0 || pendenciasProducaoNf.length > 0) && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700">
          {pendenciasEmissaoNf.length > 0 && (
            <>
              <div className="flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" /> Informações pendentes para emissão da NF-e:
              </div>
              <ul className="mt-3 list-disc pl-6 space-y-0.5">
                {pendenciasEmissaoNf.map((p) => <li key={p}>{p}</li>)}
              </ul>
            </>
          )}
          {pendenciasProducaoNf.length > 0 && (
            <>
              <div className={cn('flex items-center gap-1.5', pendenciasEmissaoNf.length > 0 && 'mt-3')}>
                <AlertTriangle className="h-3.5 w-3.5" /> Pendentes para emitir em produção:
              </div>
              <ul className="mt-3 list-disc pl-6 space-y-0.5">
                {pendenciasProducaoNf.map((p) => <li key={p}>{p}</li>)}
              </ul>
            </>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        </div>
      ) : (
        <>
          <div className="space-y-4">
              {/* Card: Empresa */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-primary" /> Empresa
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent className="space-y-4">
                  {empresasLoja.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nenhuma empresa vinculada à loja do atendimento.</p>
                  ) : soLeitura ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <div className="sm:col-span-2">
                        <InfoDisplay
                          label="Empresa"
                          value={empresaSel ? `${empresaSel.razao_social || empresaSel.nome}${empresaSel.cnpj ? ` - ${empresaSel.cnpj}` : ''}` : undefined}
                        />
                      </div>
                      {/* Fixo, ver docs-fiscal-299 §2.5. Empresa ocupa 2 colunas (texto
                          longo) — Atendimento cai naturalmente na 3ª coluna. */}
                      {ehNfe && <InfoDisplay label="Atendimento" value="Presencial" />}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <div className="sm:col-span-2 space-y-1.5">
                        <Label>Empresa vendedora <span className="text-destructive">*</span></Label>
                        <Select value={empresaId} onValueChange={setEmpresaId}>
                          <SelectTrigger><SelectValue placeholder="Selecione a empresa" /></SelectTrigger>
                          <SelectContent>
                            {empresasLoja.map((e) => (
                              <SelectItem key={e.id} value={e.id}>
                                {(e.razao_social || e.nome)}{e.cnpj ? ` - ${e.cnpj}` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  )}

                  {/* "Nº NF"/"Data NF" só na emissão de NF-e — Data da Venda aparece
                      também na proposta (mesmo padrão de Data de Aquisição em compra/
                      consignação). Vendedor sai nesta linha, abaixo da Empresa, tanto
                      na proposta quanto na NF-e (soLeitura). */}
                  {empresaSel && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Vendedor" value={vendedorNome || undefined} valueClassName="text-primary" />
                      <InfoDisplay label="Data Venda" value={dataSinal ? format(dataSinal, 'dd/MM/yyyy', { locale: ptBR }) : undefined} valueClassName="text-primary" />
                      {ehNfe && (
                        <>
                          <InfoDisplay label="Nº NF" value={nfe.nfe?.numero ? `Nº ${nfe.nfe.numero} • Série ${nfe.nfe.serie || '-'}` : undefined} valueClassName="text-primary" />
                          <InfoDisplay label="Data NF" value={nfe.nfe?.data_emissao ? format(new Date(nfe.nfe.data_emissao), 'dd/MM/yyyy', { locale: ptBR }) : undefined} valueClassName="text-primary" />
                        </>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Card: Dados do Cliente */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
                    <User className="h-4 w-4 text-primary" /> Dados do Cliente
                    {ehNfe && <PendenciaTag itens={pendenciasNf.cliente} className="ml-auto" />}
                    {clienteId && cadastroCompleto && !editandoCliente && !soLeitura && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 ml-auto"
                        onClick={() => setEditandoCliente(true)}
                        title="Editar dados do cliente"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent>
                  {!clienteId ? (
                    <p className="text-sm text-muted-foreground">Nenhum cliente vinculado ao atendimento.</p>
                  ) : (soLeitura || (cadastroCompleto && !editandoCliente)) ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Nome" value={cli?.nome_razao_social} />
                      <InfoDisplay label={rotuloDocumento(cli)} value={cli?.cpf_cnpj ? formatCpfCnpj(cli.cpf_cnpj) : undefined} />
                      <InfoDisplay label="Sexo" value={rotuloSexo(cli?.sexo)} />
                      <InfoDisplay label="Data de Nascimento" value={fmtDataNasc(cli?.data_nascimento)} />
                      <InfoDisplay label="E-mail (NF)" value={cli?.email_nf} />
                      <InfoDisplay label="Telefone (comercial)" value={fmtTelefone(cli?.telefone_comercial)} />
                      {isJuridica && (
                        <>
                          <InfoDisplay label="Inscrição Estadual" value={cli?.isento_inscricao_estadual ? 'Isenta' : cli?.inscricao_estadual} />
                          <InfoDisplay label="Regime Tributário" value={fmtRegimeTributario(cli?.regime_tributario)} />
                        </>
                      )}
                    </div>
                  ) : (
                    <ClienteForm
                      embedded
                      id={clienteId}
                      exigirBancarios={false}
                      onSaved={handleClienteSaved}
                      onCancel={editandoCliente && cadastroCompleto ? () => setEditandoCliente(false) : undefined}
                    />
                  )}
                </CardContent>
              </Card>

              {clienteId && !editandoCliente && (cadastroCompleto || ehNfe) && (
                <>
                  {/* Card: Endereço — na emissão de NF-e fica sempre visível. PJ com os
                      dois endereços (comercial/NF + residencial/ATPV) mostra os dois,
                      cada um com seu próprio sub-título. */}
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
                        <MapPin className="h-4 w-4 text-primary" /> Endereço
                        {ehNfe && <PendenciaTag itens={pendenciasNf.endereco} className="ml-auto" />}
                      </CardTitle>
                      <Separator className="mt-2" />
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div>
                        {cliEnderecoAtpv && (
                          <p className="text-[11px] uppercase tracking-wider text-primary font-semibold mb-2">Endereço Comercial (NF)</p>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                          <InfoDisplay label="CEP" value={cliEndereco?.cep} />
                          <InfoDisplay label="Logradouro" value={cliEndereco?.logradouro} />
                          <InfoDisplay label="Número" value={cliEndereco?.numero} />
                          <InfoDisplay label="Complemento" value={cliEndereco?.complemento} />
                          <InfoDisplay label="Bairro" value={cliEndereco?.bairro} />
                          <InfoDisplay label="Cidade" value={cliEndereco?.cidade} />
                          <InfoDisplay label="UF" value={cliEndereco?.uf} />
                          <InfoDisplay label="País" value={cliEndereco?.pais} />
                        </div>
                      </div>
                      {cliEnderecoAtpv && (
                        <div className="pt-4 border-t border-border">
                          <p className="text-[11px] uppercase tracking-wider text-primary font-semibold mb-2">Endereço Residencial (ATPV)</p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                            <InfoDisplay label="CEP" value={cliEnderecoAtpv.cep} />
                            <InfoDisplay label="Logradouro" value={cliEnderecoAtpv.logradouro} />
                            <InfoDisplay label="Número" value={cliEnderecoAtpv.numero} />
                            <InfoDisplay label="Complemento" value={cliEnderecoAtpv.complemento} />
                            <InfoDisplay label="Bairro" value={cliEnderecoAtpv.bairro} />
                            <InfoDisplay label="Cidade" value={cliEnderecoAtpv.cidade} />
                            <InfoDisplay label="UF" value={cliEnderecoAtpv.uf} />
                            <InfoDisplay label="País" value={cliEnderecoAtpv.pais} />
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Card: Dados Bancários — troca em que a loja paga o cliente */}
                  {lojaPagaCliente && (
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm flex items-center gap-2 flex-wrap">
                        <Landmark className="h-4 w-4 text-primary" /> Dados Bancários
                      </CardTitle>
                      <Separator className="mt-2" />
                    </CardHeader>
                    <CardContent className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Banco" value={cli?.banco} />
                      <InfoDisplay label="Tipo de Conta" value={tipoContaLabel(cli?.tipo_conta)} />
                      <InfoDisplay label="Agência" value={cli?.agencia} />
                      <InfoDisplay label="Conta" value={cli?.conta ? `${cli.conta}${cli?.digito_conta ? `-${cli.digito_conta}` : ''}` : undefined} />
                      <InfoDisplay label="Chave PIX" value={cli?.chave_pix} />
                      <InfoDisplay label="Favorecido" value={cli?.favorecido} />
                      <InfoDisplay label={`${ehCnpj(cli?.cpf_cnpj_favorecido) ? 'CNPJ' : 'CPF'} do Favorecido`} value={cli?.cpf_cnpj_favorecido ? formatCpfCnpj(cli.cpf_cnpj_favorecido) : undefined} />
                    </CardContent>
                  </Card>
                  )}
                </>
              )}

              {/* Card: Moto de Interesse */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Bike className="h-4 w-4 text-primary" /> Moto de Interesse
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent className="space-y-4">
                {estItem ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Marca" value={estItem.marca} />
                      <InfoDisplay label="Modelo" value={estItem.modelo ? String(estItem.modelo).toUpperCase() : undefined} />
                      <InfoDisplay label="Ano" value={[estItem.ano_fabricacao, estItem.ano_modelo].filter(Boolean).join('/') || undefined} />
                      <InfoDisplay label="Cor" value={estItem.cor ? String(estItem.cor).toUpperCase() : undefined} />
                      {estItem.fonte === '0km'
                        ? <InfoDisplay label="Chassi" value={estItem.chassi || undefined} />
                        : <InfoDisplay label="Placa" value={estItem.placa ? estItem.placa.replace(/-/g, '') : undefined} />}
                      {estItem.fonte !== '0km' && !estItem.placa && estItem.chassi && <InfoDisplay label="Chassi" value={estItem.chassi} />}
                    </div>
                    <div className="pt-2 border-t border-border grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-4">
                      <InfoDisplay label="Preço" value={formatCurrency(estItem.preco)} valueClassName="text-primary" />
                      {!!estItem.preco_acao && <InfoDisplay label="Preço Ação" value={formatCurrency(estItem.preco_acao)} />}
                    </div>
                  </>
                ) : motoInt ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <InfoDisplay label="Marca" value={motoInt.marca} />
                    <InfoDisplay label="Modelo" value={motoInt.modelo ? String(motoInt.modelo).toUpperCase() : undefined} />
                    <InfoDisplay label="Ano" value={motoInt.ano} />
                    {motoInt.chassi && <InfoDisplay label="Chassi" value={motoInt.chassi} />}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Nenhuma moto de interesse</p>
                )}

                </CardContent>
              </Card>

              {/* Card: Negociação */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <DollarSign className="h-4 w-4 text-primary" /> Negociação
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent>
                  {soLeitura ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Valor do Sinal" value={valorSinal ? `R$ ${valorSinal}` : undefined} />
                      {eh0kmVenda && (
                        <div className="space-y-2">
                          <CurrencyField label="Sellout" value={sellout} onChange={setSellout} />
                          <Button size="sm" variant="outline" onClick={salvarSelloutIsolado} disabled={salvandoSellout}>
                            <Save className="h-4 w-4 mr-1" />{salvandoSellout ? 'Salvando...' : 'Salvar Sellout'}
                          </Button>
                        </div>
                      )}
                      <InfoDisplay label="Valor da Venda" value={valorVenda ? `R$ ${valorVenda}` : undefined} valueClassName="text-primary" />
                    </div>
                  ) : (
                    <div className={`grid grid-cols-1 gap-4 ${eh0kmVenda ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
                      <CurrencyField label="Valor do Sinal" value={valorSinal} onChange={setValorSinal} required />
                      {eh0kmVenda && <CurrencyField label="Sellout" value={sellout} onChange={setSellout} />}
                      <CurrencyField label="Valor da Venda" value={valorVenda} onChange={setValorVenda} required />
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Card: Taxas Administrativas — IPVA e Transferência */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Receipt className="h-4 w-4 text-primary" /> Taxas Administrativas
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent className="space-y-4">
                {soLeitura ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    {!atendimento.loja?.toLowerCase().startsWith('ducati') && (
                      <>
                        <InfoDisplay label="IPVA" value={ipvaTipo === 'ambos' ? 'Ambos' : ipvaTipo === 'cliente' ? 'Cliente' : ipvaTipo === 'loja' ? 'Loja' : undefined} />
                        {ipvaTipo === 'ambos' && <InfoDisplay label="Cotas do IPVA" value={ipvaCotas} />}
                        {(ipvaTipo === 'loja' || ipvaTipo === 'ambos') && <InfoDisplay label="Valor do IPVA" value={ipvaValor ? `R$ ${ipvaValor}` : undefined} />}
                      </>
                    )}
                    <InfoDisplay label={transferenciaLabel} value={transferenciaTipo === 'cliente' ? 'Cliente' : transferenciaTipo === 'loja' ? 'Loja' : transferenciaTipo === 'outra_uf' ? 'Externa' : undefined} />
                    {transferenciaTipo === 'cliente' && <InfoDisplay label={transferenciaValorLabel} value={transferenciaValor ? `R$ ${transferenciaValor}` : undefined} />}
                  </div>
                ) : (
                  <>
                    {/* IPVA - hidden for Ducati */}
                    {!atendimento.loja?.toLowerCase().startsWith('ducati') && (
                    <div>
                      <label className="text-sm font-medium text-foreground">IPVA<span className="text-destructive ml-0.5">*</span></label>
                      <div className="flex gap-2 mt-1 flex-wrap">
                        {['loja', 'cliente', 'ambos'].map(opt => (
                          <Button
                            key={opt}
                            size="sm"
                            variant={ipvaTipo === opt ? 'default' : 'outline'}
                            onClick={() => setIpvaTipo(opt)}
                            className="w-24"
                          >
                            {opt === 'ambos' ? 'Ambos' : opt === 'cliente' ? 'Cliente' : 'Loja'}
                          </Button>
                        ))}
                      </div>
                      {ipvaTipo === 'ambos' && (
                        <div className="mt-2">
                          <label className="text-sm text-muted-foreground">Cotas<span className="text-destructive ml-0.5">*</span></label>
                          <Input
                            className="mt-1"
                            type="text"
                            value={ipvaCotas}
                            onChange={(e) => setIpvaCotas(e.target.value)}
                            placeholder="Ex: 1 à 5"
                          />
                        </div>
                      )}
                      {(ipvaTipo === 'loja' || ipvaTipo === 'ambos') && (
                        <div className="mt-2">
                          <CurrencyField label={ipvaTipo === 'ambos' ? 'Valor do IPVA (parte da loja)' : 'Valor do IPVA'} value={ipvaValor} onChange={setIpvaValor} required />
                        </div>
                      )}
                    </div>
                    )}

                    {/* Transferência (seminova) / Emplacamento (0km) */}
                    <div>
                      <label className="text-sm font-medium text-foreground">{transferenciaLabel}<span className="text-destructive ml-0.5">*</span></label>
                      <div className="flex gap-2 mt-1 flex-wrap">
                        {['loja', 'cliente', 'outra_uf'].map(opt => (
                          <Button
                            key={opt}
                            size="sm"
                            variant={transferenciaTipo === opt ? 'default' : 'outline'}
                            onClick={() => setTransferenciaTipo(opt)}
                            className="w-24"
                          >
                            {opt === 'cliente' ? 'Cliente' : opt === 'loja' ? 'Loja' : 'Externa'}
                          </Button>
                        ))}
                      </div>
                      {transferenciaTipo === 'cliente' && (
                        <div className="mt-2">
                          <CurrencyField label={transferenciaValorLabel} value={transferenciaValor} onChange={setTransferenciaValor} required />
                        </div>
                      )}
                    </div>
                  </>
                )}
                <div className="flex items-center justify-between border-t border-border pt-2 text-sm font-semibold">
                  <span>Total de Taxas Administrativas</span>
                  <span className="text-primary">R$ {totalTaxasCliente.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                </CardContent>
              </Card>

              {/* Card: Moto do Cliente (troca), com o card do Valor de Fechamento dentro */}
              {hasTroca && trocaItens.map((t, idx) => (
                <Card key={t.moto.id}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Bike className="h-4 w-4 text-primary" /> Moto do Cliente{trocaItens.length > 1 ? ` ${idx + 1}` : ''}
                    </CardTitle>
                    <Separator className="mt-2" />
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Avaliador" value={(t.av?.avaliador_id && avaliadorTrocaNomes[t.av.avaliador_id]) || undefined} valueClassName="text-primary" />
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <InfoDisplay label="Marca" value={t.moto.marca} />
                      <InfoDisplay label="Modelo" value={t.moto.modelo ? String(t.moto.modelo).toUpperCase() : undefined} />
                      <InfoDisplay label="Ano" value={[t.moto.ano_fabricacao, t.moto.ano_modelo].filter(Boolean).join('/') || undefined} />
                      <InfoDisplay label="Cor" value={t.moto.cor ? String(t.moto.cor).toUpperCase() : undefined} />
                      {/* Placa, Avaliação Compra e Custos Loja na mesma linha. */}
                      <InfoDisplay label="Placa" value={t.moto.placa ? t.moto.placa.replace(/-/g, '') : undefined} />
                      {t.av && (
                        <>
                          <InfoDisplay label="Avaliação Compra" value={formatCurrency(t.av.avaliacao_compra)} />
                          <InfoDisplay label="Custos Loja" value={formatCurrency(t.av.previsao_custos_loja)} />
                        </>
                      )}
                    </div>

                {/* Card interno: Valor de Fechamento — Fechamento > Trade-in > Quitação > Líquido */}
                <Card className="shadow-none">
                  <CardContent className="space-y-4 pt-4">
                    {soLeitura ? (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                        <InfoDisplay label="Valor de Fechamento" descricao="Valor avaliado da moto na troca" value={t.fechamento ? `R$ ${t.fechamento}` : '—'} />
                        {podeTradeIn(t) && <InfoDisplay label="Trade-in" descricao="Bônus da Ducati na troca por 0km" value={t.tradeIn ? `R$ ${t.tradeIn}` : '—'} />}
                        <InfoDisplay label="Valor de Quitação" descricao="Saldo de financiamento: desconta da avaliação" value={t.quitacao ? `R$ ${t.quitacao}` : '—'} />
                        <InfoDisplay label="Valor Líquido" descricao="Valor final da moto: abate da venda" value={formatCurrency(abatimentoMotoTroca(t))} valueClassName="text-primary" />
                        {quitacaoTrocaNum(t) > 0 && (
                          <div className="col-span-full space-y-1">
                            <span className="text-sm font-medium text-foreground">Banco / Consórcio da Quitação</span>
                            <QuitacaoInstituicaoSelect value={t.instituicao} onChange={() => {}} disabled className="h-10" />
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className={cn('grid grid-cols-1 gap-4', podeTradeIn(t) ? 'sm:grid-cols-4' : 'sm:grid-cols-3')}>
                        <CurrencyField label="Valor de Fechamento" descricao="Valor avaliado da moto na troca" value={t.fechamento} onChange={setTrocaValor(t.moto.id, 'fechamento')} required />
                        {podeTradeIn(t) && (
                          <CurrencyField label="Trade-in" descricao="Bônus da Ducati na troca por 0km" value={t.tradeIn} onChange={setTrocaValor(t.moto.id, 'tradeIn')} />
                        )}
                        <CurrencyField label="Valor de Quitação" descricao="Saldo de financiamento: desconta da avaliação" value={t.quitacao} onChange={setTrocaValor(t.moto.id, 'quitacao')} required />
                        {/* Não editável — valor em azul no lugar do input. */}
                        <div className="text-center">
                          <span className="text-sm font-medium text-foreground">Valor Líquido</span>
                          <p className="text-[11px] leading-tight text-muted-foreground">Valor final da moto: abate da venda</p>
                          <p className="mt-1 flex h-10 items-center justify-center text-sm font-semibold text-primary">{formatCurrency(abatimentoMotoTroca(t))}</p>
                        </div>
                        {quitacaoTrocaNum(t) > 0 && (
                          <div className="col-span-full space-y-1">
                            <span className="text-sm font-medium text-foreground">Banco / Consórcio da Quitação <span className="text-destructive">*</span></span>
                            <QuitacaoInstituicaoSelect
                              value={t.instituicao}
                              onChange={setTrocaValor(t.moto.id, 'instituicao')}
                              invalido={!t.instituicao}
                              className="h-10"
                            />
                          </div>
                        )}
                      </div>
                    )}
                    {trocaItens.length > 1 && idx === trocaItens.length - 1 && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                        <InfoDisplay label="Total das Motos na Troca" value={formatCurrency(abatimentoTroca)} valueClassName="text-primary" />
                      </div>
                    )}
                  </CardContent>
                </Card>
                    <HistoricoVeiculoMoto avaliacaoId={t.moto.id} atendimentoAtualId={atendimento.id} />
                  </CardContent>
                </Card>
              ))}

              {/* Card: Agregados — serviços cobrados à parte do cliente */}
              {(!soLeitura || agregados.length > 0) && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Package className="h-4 w-4 text-primary" /> Agregados
                    </CardTitle>
                    <Separator className="mt-2" />
                  </CardHeader>
                  <CardContent>
                    <AgregadosContrato
                      value={agregados}
                      onChange={setAgregados}
                      catalogo={empresaId ? agregadoOpcoes.filter((a) => a.empresa_id === empresaId && a.ativo !== false) : []}
                      soLeitura={soLeitura}
                      lojasVendedoresVoucher={lojasVendedoresVoucher}
                    />
                  </CardContent>
                </Card>
              )}

              {/* Card: Formas de Pagamento */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Wallet className="h-4 w-4 text-primary" /> Formas de Pagamento
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent className="space-y-4">

                {/* Adicionar / editar forma — bloqueado quando o Valor Total já está coberto */}
                {!soLeitura && !editingId && valorTotalContrato > 0.005 && valorFaltante <= 0.005 && (
                  <p className="text-xs text-muted-foreground rounded-lg border border-dashed p-3">
                    Valor Total já coberto pelas formas de pagamento{hasTroca ? ' + valor de fechamento da moto' : ''}. Para ajustar, edite ou remova uma forma abaixo.
                  </p>
                )}
                {!soLeitura && (editingId || valorTotalContrato <= 0.005 || valorFaltante > 0.005) && (
                <div className={cn('rounded-lg border p-3 space-y-3', editingId && 'border-primary')}>
                  <div className="flex items-center gap-2">
                    {editingId ? <Pencil className="h-4 w-4 text-primary" /> : <Plus className="h-4 w-4 text-muted-foreground" />}
                    <span className="text-sm font-medium">{editingId ? 'Editar Forma de Pagamento' : 'Adicionar Forma de Pagamento'}</span>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    {formasPagOpcoes.length === 0 && (
                      <p className="text-xs text-muted-foreground">Nenhuma forma de pagamento habilitada para o BPM.</p>
                    )}
                    {formasPagOpcoes.map(fp => (
                      <Button
                        key={fp.id}
                        size="sm"
                        variant={novaPagamentoTipo === fp.id ? 'default' : 'outline'}
                        onClick={() => { setNovaPagamentoTipo(fp.id); setNovaInstituicaoId(''); setNovaObservacoes(''); setNovaDataPagamento(''); setOutroValor(''); setFinValorEntrada(''); setFinParcelas(''); setFinValorParcelas(''); setFinValorFinanciado(''); setFinTaxaRetorno(''); }}
                        className="text-xs"
                      >
                        {fp.nome}
                      </Button>
                    ))}
                  </div>

                  {ehFinInstituicao(novaFormaNome) && (
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium text-foreground">Banco / Administradora</label>
                      <Select
                        value={novaInstituicaoId}
                        onValueChange={(v) => {
                          setNovaInstituicaoId(v);
                        }}
                      >
                        <SelectTrigger className="mt-1"><SelectValue placeholder="Selecione" /></SelectTrigger>
                        <SelectContent>
                          {(instituicoesByForma[novaPagamentoTipo] || []).map(i => (
                            <SelectItem key={i.id} value={i.id}>{i.nome}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {(instituicoesByForma[novaPagamentoTipo] || []).length === 0 && (
                        <p className="text-xs text-muted-foreground">
                          Nenhum banco / administradora vinculado a esta forma de pagamento.
                        </p>
                      )}
                    </div>
                  )}

                  {ehFinInstituicao(novaFormaNome) && (() => {
                    // Texto informativo (não editável) — vai sozinho nas observações da NF-e.
                    const sel = (instituicoesByForma[novaPagamentoTipo] || []).find(i => i.id === novaInstituicaoId);
                    const texto = sel ? textoAlienacao(razaoFinanceira[sel.cliente_fornecedor_id]) : null;
                    return texto ? (
                      <div className="space-y-1.5">
                        <label className="text-sm font-medium text-foreground">Texto na NF-e</label>
                        <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">{texto}</p>
                      </div>
                    ) : null;
                  })()}

                  {ehFinanciamento(novaFormaNome) && (
                    <div className="space-y-3">
                      <CurrencyField label="Valor de Entrada" value={finValorEntrada} onChange={setFinValorEntrada} />
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <label className="text-sm font-medium text-foreground">Nº Parcelas</label>
                          <Input className="mt-1" type="number" value={finParcelas} onChange={e => setFinParcelas(e.target.value)} placeholder="48" />
                        </div>
                        <CurrencyField label="Valor Parcelas" value={finValorParcelas} onChange={setFinValorParcelas} />
                        <CurrencyField label="Parcela Balão" value={finParcelaBalao} onChange={setFinParcelaBalao} />
                        <CurrencyField label="Valor Financiado" value={finValorFinanciado} onChange={setFinValorFinanciado} />
                      </div>
                      <div className="max-w-[10rem]">
                        <label className="text-sm font-medium text-foreground">Taxa de Retorno (%)</label>
                        <div className="relative mt-1">
                          <Input className="pr-7" inputMode="decimal" placeholder="0" value={finTaxaRetorno} onChange={e => setFinTaxaRetorno(e.target.value)} />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
                        </div>
                      </div>
                    </div>
                  )}

                  {novaPagamentoTipo && !ehFinanciamento(novaFormaNome) && (
                    <CurrencyField label="Valor Total" value={outroValor} onChange={setOutroValor} />
                  )}

                  {novaPagamentoTipo && ehCredito(novaFormaNome) && (
                    <div className="max-w-[14rem] space-y-1.5">
                      <label className="text-sm font-medium text-foreground">Nº de Parcelas</label>
                      <Select value={finParcelas || '1'} onValueChange={setFinParcelas}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {Array.from({ length: MAX_PARCELAS_CREDITO }, (_, i) => (
                            <SelectItem key={i + 1} value={String(i + 1)}>{i + 1}x</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  {novaPagamentoTipo && (
                    <div className="max-w-[14rem] space-y-1.5">
                      <label className="text-sm font-medium text-foreground">Data do Pagamento <span className="text-destructive">*</span></label>
                      <Popover open={pagCalOpen} onOpenChange={setPagCalOpen}>
                        <PopoverTrigger asChild>
                          <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !novaDataPagamento && "text-muted-foreground")}>
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {novaDataPagamento ? format(new Date(`${novaDataPagamento}T00:00:00`), "dd/MM/yyyy", { locale: ptBR }) : "Selecionar data"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={novaDataPagamento ? new Date(`${novaDataPagamento}T00:00:00`) : undefined}
                            onSelect={(d) => { setNovaDataPagamento(d ? format(d, "yyyy-MM-dd") : ''); setPagCalOpen(false); }}
                            initialFocus
                            className="p-3 pointer-events-auto"
                          />
                          {novaDataPagamento && (
                            <div className="border-t p-2 flex justify-start">
                              <Button size="sm" variant="ghost" onClick={() => { setNovaDataPagamento(''); setPagCalOpen(false); }}>Limpar</Button>
                            </div>
                          )}
                        </PopoverContent>
                      </Popover>
                    </div>
                  )}

                  {novaPagamentoTipo && (
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium text-foreground">Observações</label>
                      <Textarea
                        rows={3}
                        value={novaObservacoes}
                        onChange={(e) => setNovaObservacoes(e.target.value)}
                        placeholder="Observações desta forma de pagamento..."
                      />
                    </div>
                  )}

                  {novaPagamentoTipo && (
                    <div className="flex justify-center gap-2 pt-1">
                      <Button size="sm" variant="outline" className="flex-1 max-w-[10.5rem]" onClick={handleCancelEdit}>
                        <X className="h-4 w-4 mr-1" /> Cancelar
                      </Button>
                      <Button size="sm" onClick={handleAddPagamento} className="flex-1 max-w-[10.5rem]">
                        <Plus className="h-4 w-4 mr-1" />
                        {editingId ? 'Salvar Alterações' : 'Registrar'}
                      </Button>
                    </div>
                  )}
                </div>
                )}

                {/* Lista de formas já adicionadas */}
                {formasPagamento.length > 0 && (
                  <div className="space-y-2">
                    {formasPagamento.map((fp) => (
                      <div key={fp.id} className={cn('flex items-center justify-between rounded-lg border bg-muted/30 px-3 py-2', editingId === fp.id && 'border-primary')}>
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold">{tipoLabel(fp.tipo)}</span>
                            {fp.financeira && <span className="text-xs text-muted-foreground">{fp.financeira}</span>}
                          </div>
                          {ehFinInstituicao(fp.tipo) && fp.cliente_fornecedor_id && textoAlienacao(razaoFinanceira[fp.cliente_fornecedor_id]) && (
                            <p className="text-xs text-muted-foreground">{textoAlienacao(razaoFinanceira[fp.cliente_fornecedor_id])}</p>
                          )}
                          {ehFinanciamento(fp.tipo) || ehConsorcio(fp.tipo) ? (
                            <div className="text-xs text-muted-foreground space-y-0.5">
                              {fp.valor_entrada != null && <div>Entrada: {formatCurrency(fp.valor_entrada)}</div>}
                              {fp.numero_parcelas != null && fp.valor_parcelas != null && (
                                <div>{fp.numero_parcelas}x de {formatCurrency(fp.valor_parcelas)}</div>
                              )}
                              {fp.parcela_balao != null && <div>Parcela Balão: {formatCurrency(fp.parcela_balao)}</div>}
                              {fp.valor_financiado != null && <div>Financiado: {formatCurrency(fp.valor_financiado)}</div>}
                              {fp.taxa_retorno_pct != null && <div>Taxa de Retorno: {fp.taxa_retorno_pct}%</div>}
                              {fp.valor_total != null && <div>Valor: {formatCurrency(fp.valor_total)}</div>}
                            </div>
                          ) : (
                            fp.valor_total != null && (
                              <p className="text-xs text-muted-foreground">
                                Valor: {formatCurrency(fp.valor_total)}
                                {ehCredito(fp.tipo) && (fp.numero_parcelas ?? 1) > 1 && fp.valor_parcelas != null && ` (${fp.numero_parcelas}x de ${formatCurrency(fp.valor_parcelas)})`}
                              </p>
                            )
                          )}
                          {fp.data_pagamento && (
                            <p className="text-xs text-muted-foreground">
                              Pagamento: {format(new Date(`${fp.data_pagamento}T00:00:00`), 'dd/MM/yyyy', { locale: ptBR })}
                            </p>
                          )}
                          {fp.observacoes && (
                            <p className="text-xs text-muted-foreground italic whitespace-pre-wrap">{fp.observacoes}</p>
                          )}
                        </div>
                        {!soLeitura && (
                          <div className="flex items-center gap-1">
                            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => handleEditPagamento(fp)}>
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => fp.id && handleRemovePagamento(fp.id)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {trocoTotal > 0.005 && (
                  <div className="flex items-start gap-2 rounded-lg border border-orange-300 bg-orange-50 p-3 text-sm text-orange-700">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <p>
                      Troco de <strong>{formatCurrency(trocoTotal)}</strong> ao cliente: gera um compromisso a pagar para o departamento financeiro na proposta de venda (o sinal não gera).
                      {trocoFormasPagamento > 0.005 && trocoAgregados > 0.005 && (
                        <span className="block text-xs text-orange-600/90 mt-0.5">
                          {formatCurrency(trocoFormasPagamento)} das formas de pagamento + {formatCurrency(trocoAgregados)} dos agregados.
                        </span>
                      )}
                    </p>
                  </div>
                )}
                </CardContent>
              </Card>

              {/* Resumo financeiro — KPIs abaixo das Formas de Pagamento (um por card) */}
              <div className={cn('grid grid-cols-2 md:grid-cols-3 gap-3', nfeEmProducao ? 'lg:grid-cols-4' : 'lg:grid-cols-5')}>
                <Card>
                  <CardContent className="pt-4">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Preço de Tabela</span>
                    <p className="text-base font-bold">{precoTabela > 0 ? formatCurrency(precoTabela) : '—'}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Valor da Venda</span>
                    <p className="text-base font-bold">
                      {vendaNum > 0 ? formatCurrency(vendaNum) : '—'}
                      {vendaVarPctInt != null && vendaVarPctInt !== 0 && (
                        <span className={cn('ml-1', vendaVarPctInt > 0 ? 'text-emerald-600' : 'text-red-600')}>
                          ({vendaVarPctInt > 0 ? '+' : ''}{vendaVarPctInt}%)
                        </span>
                      )}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Taxas e Agregados</span>
                    <p className="text-base font-bold">{formatCurrency(totalTaxasEAgregados)}</p>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-4">
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Valor Total</span>
                    <p className="text-base font-bold text-primary">{formatCurrency(valorTotalContrato)}</p>
                  </CardContent>
                </Card>
                {!nfeEmProducao && (
                  <Card>
                    <CardContent className="pt-4">
                      <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                        {valorFaltante < -0.005 ? 'Valor Sobrando' : 'Valor Faltante'}
                      </span>
                      <p className={cn('text-base font-bold', valorFaltante > 0.005 ? 'text-orange-600' : 'text-emerald-600')}>
                        {formatCurrency(valorFaltante < 0 ? Math.abs(valorFaltante) : valorFaltante)}
                      </p>
                    </CardContent>
                  </Card>
                )}
              </div>

              {/* Card: Observações */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-primary" /> Observações
                  </CardTitle>
                  <Separator className="mt-2" />
                </CardHeader>
                <CardContent className="space-y-4">
                  {soLeitura ? (
                    <div className="space-y-4">
                      <ObservacoesEditaveis tabela="contratos" contratoId={contratoId} obsInternas={obsInternas} obsContrato={obsContrato} setObsInternas={setObsInternas} setObsContrato={setObsContrato} />
                      <div className="grid grid-cols-3 gap-4">
                        <InfoDisplay label="Data do Sinal" value={dataSinal ? format(dataSinal, "dd/MM/yyyy", { locale: ptBR }) : undefined} />
                        <InfoDisplay label="Data Vencimento do Sinal" value={dataVencimento ? format(dataVencimento, "dd/MM/yyyy", { locale: ptBR }) : undefined} />
                      </div>
                    </div>
                  ) : (
                    <>
                  <div className="space-y-1.5">
                    <Label>Observações Internas</Label>
                    <AutoTextarea value={obsInternas} onChange={setObsInternas} placeholder="Observações internas..." />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Observações do Contrato <span className="text-destructive">*</span></Label>
                    <AutoTextarea value={obsContrato} onChange={setObsContrato} placeholder="Observações do contrato..." />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <Label>Data do Sinal <span className="text-destructive">*</span></Label>
                      <Popover open={sinalCalOpen} onOpenChange={setSinalCalOpen}>
                        <PopoverTrigger asChild>
                          <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !dataSinal && "text-muted-foreground")}>
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {dataSinal ? format(dataSinal, "dd/MM/yyyy", { locale: ptBR }) : "Selecionar data"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar mode="single" selected={dataSinal} onSelect={setDataSinal} initialFocus className="p-3 pointer-events-auto" />
                        </PopoverContent>
                      </Popover>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Data Vencimento do Sinal <span className="text-destructive">*</span></Label>
                      <Popover open={vencCalOpen} onOpenChange={setVencCalOpen}>
                        <PopoverTrigger asChild>
                          <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !dataVencimento && "text-muted-foreground")}>
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {dataVencimento ? format(dataVencimento, "dd/MM/yyyy", { locale: ptBR }) : "Selecionar data"}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="start">
                          <Calendar mode="single" selected={dataVencimento} onSelect={setDataVencimento} initialFocus className="p-3 pointer-events-auto" />
                        </PopoverContent>
                      </Popover>
                    </div>
                  </div>
                    </>
                  )}
                </CardContent>
              </Card>

              {/* Card: NF-e de Venda — só na tela de emissão de NF-e, e só antes de emitida
                  (uma vez autorizada, os dados já ficam na linha do título + barra de ações). */}
              {ehNfe && (podeEmitirNova || podeReemitirHomolog) && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <FileText className="h-4 w-4 text-primary" /> NF-e de Venda
                    </CardTitle>
                    <Separator className="mt-2" />
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <InfoDisplay label="Valor da Nota" value={nfeValor ? `R$ ${nfeValor}` : undefined} valueClassName="text-primary" />
                    <div className="space-y-1.5">
                      <Label>Observações na NF-e</Label>
                      <Textarea
                        className="uppercase"
                        rows={3}
                        value={nfeObs}
                        onChange={(e) => setNfeObs(e.target.value.toUpperCase())}
                        placeholder="INFORMAÇÕES COMPLEMENTARES..."
                      />
                    </div>
                    {eh0kmVenda && (
                      <div className="space-y-2 rounded-md border border-dashed p-3">
                        <p className="text-xs font-medium text-muted-foreground">
                          De acordo com NF de Entrada da Moto.
                        </p>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                          <InfoDisplay label="BC ST retida" value={stBcRetido ? `R$ ${stBcRetido}` : '—'} />
                          <InfoDisplay label="ICMS do substituto" value={stValorSubstituto ? `R$ ${stValorSubstituto}` : '—'} />
                          <InfoDisplay label="ICMS-ST retido" value={stValorRetido ? `R$ ${stValorRetido}` : '—'} />
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}
          </div>

          {/* Ações */}
          {ehNfe ? (
            <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
              {nfe.pendente && (
                <div className="flex items-center gap-3 mr-auto">
                  <Badge variant="outline" className="gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Emitindo NF-e…</Badge>
                  <Button variant="ghost" onClick={nfe.consultar} disabled={nfe.loading} className="gap-1.5">
                    <RefreshCw className={`h-4 w-4 ${nfe.loading ? 'animate-spin' : ''}`} /> Atualizar
                  </Button>
                </div>
              )}
              {nfe.erro && !nfe.pendente && (
                <p className="mr-auto text-sm text-destructive flex items-start gap-1 max-w-md">
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                  {nfe.nfe?.erro_mensagem || 'Falha na emissão da NF-e'}
                </p>
              )}

              {(nfe.emitida || nfe.cancelada) && nfe.nfe?.ambiente === 'producao' && (eh0kmVenda || temNfCompraSeminova) && <CancelarNfeDialog nfe={nfe} />}

              <Button variant="outline" onClick={() => onOpenChange(false)}>
                <ArrowLeft className="h-4 w-4 mr-1" /> Voltar
              </Button>
              {(() => {
                const disabled = nfe.loading || !empresaId || parseCurrencyInput(nfeValor) <= 0 || (hasTroca && faltaQuitacaoTroca) || !nfSemPendencias || veicProdBloqueado;
                const title = !empresaId
                  ? 'Nenhuma empresa vinculada à loja do atendimento'
                  : veicProdBloqueado
                      ? `Faltam dados fiscais do veículo (${veicProdFaltando.join(', ')}) — preencha em Estoque → "Dados Fiscais (NF-e)"`
                      : hasTroca && faltaQuitacaoTroca
                        ? 'Valor de Quitação da moto do cliente é obrigatório'
                        : !nfSemPendencias
                          ? 'Cadastro do cliente incompleto — resolva as pendências marcadas nos cards acima'
                          : undefined;
                return (
                  <>
                    {/* Sem homologação: emite direto em produção (pedido do usuário, 2026-10-20). */}
                    {(podeEmitirNova || podeReemitirHomolog) && !nfe.pendente && (
                      <Button
                        className="gap-1.5"
                        disabled={disabled || (hasTroca && !trocaCompraProdOk) || !stRetidoOk}
                        title={!stRetidoOk
                          ? 'Preencha os valores de ICMS-ST retido (da NF de entrada da moto) antes de emitir'
                          : hasTroca && !trocaCompraProdOk
                            ? 'Emita a NF-e de compra da moto da troca antes'
                            : title}
                        onClick={() => handleEmitirNf('producao')}
                      >
                        {nfe.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : nfe.erro ? <RefreshCw className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                        {nfe.erro ? 'Tentar novamente' : 'Emitir NF-e'}
                      </Button>
                    )}
                  </>
                );
              })()}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 justify-end pt-2">
              {exigeMotoNovaParaVenda && !soLeitura && (
                <p className="w-full text-right text-xs text-amber-600">
                  Selecione a moto do estoque de novas na Moto de Interesse para liberar a <strong>Proposta Venda</strong> — sem ela, só a Proposta Sinal.
                </p>
              )}
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                <ArrowLeft className="h-4 w-4 mr-1" /> Voltar
              </Button>
              {(soLeitura || podeGerarSinal) && (
                <>
                  {jaGerado && contratoId && (
                    <Button variant="outline" onClick={handleVisualizar} disabled={viewing}>
                      <Eye className="h-4 w-4 mr-1" />{viewing ? 'Abrindo...' : 'Visualizar'}
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => handleGerar('sinal')} disabled={generating}>
                    <Download className="h-4 w-4 mr-1" />{generating ? 'Gerando...' : 'Proposta Sinal'}
                  </Button>
                  {canGerarVenda && (soLeitura || podeGerarContrato) && (
                    <Button variant="outline" onClick={() => handleGerar('venda')} disabled={generating}>
                      <Download className="h-4 w-4 mr-1" />{generating ? 'Gerando...' : 'Proposta Venda'}
                    </Button>
                  )}
                </>
              )}
              <Button onClick={handleSave} disabled={saving || nfeEmProducao} className="bg-primary hover:bg-primary/90 text-primary-foreground shadow-md px-6">
                <Save className="h-4 w-4 mr-1" />
                {saving ? 'Salvando...' : 'Salvar'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default ContratoDialog;
