// Montagem do JSON da NF-e de entrada (compra de moto seminova) para a API Focus-NFe.
// Todos os codigos/regras fiscais vem de naturezas_operacao + naturezas_operacao_regras;
// aqui nao ha default de CFOP/CST/aliquota.

import { montarCenario, difalNoItem } from '../_shared/regras-fiscais.ts';

export interface DadosEmpresa {
  cnpj: string;
  regime_tributario: string | null;
  uf: string | null;
  // Endereço — só usado no grupo <entrega> da retirada presencial.
  logradouro?: string | null;
  numero?: string | null;
  complemento?: string | null;
  bairro?: string | null;
  cidade?: string | null;
  cep?: string | null;
  codigo_municipio_ibge?: string | null;
}

export interface DadosFornecedor {
  nome: string;
  cpf_cnpj: string;
  tipo_pessoa: string | null;
  /** Indicador de IE do destinatário (NF-e): contribuinte + IE → 1; senão 9 — ver indicadorIeDestinatario(). */
  contribuinte_icms?: boolean | null;
  inscricao_estadual?: string | null;
  isento_inscricao_estadual?: boolean | null;
  telefone: string | null;
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  cidade: string | null;
  /** Código IBGE do município (clientes_fornecedores_enderecos.codigo_municipio_ibge). */
  codigo_municipio_ibge?: string | null;
  uf: string | null;
  /** RG (pessoa física), texto livre — só entra nas informações complementares em venda. */
  rg?: string | null;
}

export interface DadosMoto {
  marca: string | null;
  modelo: string | null;
  ano_fabricacao: number | null;
  ano_modelo: number | null;
  cilindrada: string | number | null;
  cor: string | null;
  placa: string | null;
  chassi: string | null;
  renavam: string | null;
  /** Hodômetro (moto usada) — entra no infAdProd. */
  km?: string | number | null;
  /** Valor de aquisição da moto (entrada em estoque). Só usado na venda de
   * seminovo: base de PIS/COFINS é a margem (venda − aquisição), Lei 9.716/98. */
  custo_aquisicao?: number | null;
  /** NCM explicito (moto 0km cadastrada). Sem isto, deriva pela cilindrada. */
  ncm?: string | null;
  /** Nº da NF de entrada (fornecedor/fábrica) — só moto 0km, cadastrado no estoque. */
  numero_nf_entrada?: string | null;
  /** É moto 0km (veículo novo)? Só nesse caso vai o grupo estruturado veicProd. */
  zero_km?: boolean;
  // --- Specs do grupo veicProd (veículo novo) — obrigatórias pelo XSD da SEFAZ
  // quando o grupo é enviado. Hoje não há onde cadastrar potência/peso/nº do
  // motor/códigos DENATRAN (ver docs-fiscal-299/pendencias.md §2.8); enquanto
  // faltarem, veiculoProdMoto() devolve null e a NF sai sem o grupo. ---
  potencia_motor?: string | number | null;
  peso_liquido?: string | number | null;
  peso_bruto?: string | number | null;
  numero_motor?: string | null;
  /** cCor — código de cor do fabricante (texto livre). */
  codigo_cor_fabricante?: string | null;
  /** cCorDENATRAN — código de cor da tabela DENATRAN. */
  codigo_cor_denatran?: string | null;
  /** cMod — código Marca/Modelo da tabela DENATRAN. */
  codigo_marca_modelo_denatran?: string | null;
  // --- Demais códigos do grupo veicProd — antes fixos no código (mesmo valor
  // pra toda moto 0km); passaram a ser cadastráveis por unidade porque o
  // DETRAN estava rejeitando transferência em alguns casos. Sem valor
  // cadastrado, veiculoProdMoto() usa o mesmo default de sempre. ---
  /** tpOp — tipo de operação. */
  tipo_operacao?: string | null;
  /** condVeic — condição do veículo. */
  condicao_veiculo?: string | null;
  /** tpComb — tipo de combustível. */
  tipo_combustivel?: string | null;
  /** espVeic — espécie do veículo. */
  especie_veiculo?: string | null;
  /** tpVeic — tipo do veículo (tabela RENAVAM). */
  tipo_veiculo?: string | null;
  /** VIN — indicador de chassi remarcado (N/R). */
  codigo_vin?: string | null;
  /** tpRest — restrição do veículo. */
  restricao_veiculo?: string | null;
  /** tpPint — tipo de pintura. */
  tipo_pintura?: string | null;
  // --- ICMS-ST retido anteriormente (grupo <ICMS60> da NF de venda 0km) ---
  // Transcritos da NF-e de ENTRADA da moto; sem eles o payload calcula um valor
  // aproximado sobre o preço de venda. ---
  /** vBCSTRet — base da ST retida anteriormente. */
  icms_st_bc_retido?: string | number | null;
  /** vICMSSubstituto — ICMS próprio do substituto na operação anterior. */
  icms_st_valor_substituto?: string | number | null;
  /** vICMSSTRet — valor do ICMS-ST retido anteriormente. */
  icms_st_valor_retido?: string | number | null;
}

/** Espelha naturezas_operacao. */
export interface DadosNatureza {
  descricao: string;
  tipo: string; // 'entrada' | 'saida'
  indicador_presenca: number | null;
  consumidor_final: boolean;
  operacao_devolucao: boolean;
  informacoes_complementares: string | null;
  informacoes_adicionais_fisco: string | null;
}

/** Espelha naturezas_operacao_regras (campos usados na montagem). */
export interface RegraFiscal {
  imposto: string;
  cfop: string | null;
  situacao_tributaria: string | null;
  aliquota: number | null;
  reducao_base_calculo: number | null;
  aliquota_fcp: number | null;
  tipo_tributacao: string | null;
  informacoes_complementares: string | null;
  informacoes_adicionais_fisco: string | null;
  /** Texto de ide/natOp específico deste CFOP (regra de ICMS). Vazio -> cai no
   * texto fixo da natureza (natureza.descricao) — ver montarPayloadNfeCompra. */
  natureza_operacao_descricao?: string | null;
  /** ide/indPres desta regra (ICMS ou IPI). Vazio -> cai na regra seguinte na
   * cadeia de fallback, e por fim em natureza.indicador_presenca. */
  indicador_presenca?: number | null;
  // Grupo "ICMS Efetivo" (pICMSEfet/vBCEfet/pRedBCEfet/vICMSEfet) — obrigatório pela
  // SEFAZ (rejeição 906) quando CST 60 ou CSOSN 500 + consumidor final. Preenchidos
  // só na regra de ICMS quando aplicável.
  aliquota_icms_efetiva?: number | null;
  reducao_base_calculo_efetiva?: number | null;
  /** pST — alíquota do ICMS-ST suportada pelo consumidor final (grupo "ICMS-ST
   * retido anteriormente", CST 60). Só na regra de ICMS. Ex.: 12 (SC). */
  aliquota_suportada_consumidor_final?: number | null;
  /** MVA (Margem de Valor Agregado) da UF do emitente pro NCM, quando não há
   * dados reais transcritos da NF de entrada da moto (fallback aproximado do
   * grupo "ICMS-ST retido anteriormente"). null = sem exceção MVA cadastrada
   * pro NCM/UF — cai no valor de venda puro (comportamento anterior). */
  mva_suportada_consumidor_final?: number | null;
  /** cBenef — código de benefício fiscal da UF (regra de ICMS). Obrigatório
   * quando o CST tem redução/benefício que a SEFAZ exige identificar.
   * Ex.: "DF816006" (venda de veículo usado no DF, CST 20). */
  codigo_beneficio_fiscal?: string | null;
  /** pICMSUFDest — alíquota interna do ICMS na UF de destino. Alimenta o
   * grupo ICMSUFDest (DIFAL, EC 87/2015) quando a venda é interestadual a
   * consumidor final não contribuinte — ver difalAplicavel() e
   * docs-fiscal-299/difal-ec87.md. Vazio na regra que casou com a UF de
   * destino → index.ts bloqueia a emissão antes de montar o payload. */
  aliquota_interna_destino?: number | null;
  // Reforma Tributária — preenchidos apenas na linha imposto === 'ibscbs'.
  classificacao_tributaria?: string | null; // cClassTrib
  cbs_aliquota?: number | null;
  ibs_uf_aliquota?: number | null;
  ibs_mun_aliquota?: number | null;
  percentual_reducao?: number | null;
}

export interface MontarPayloadArgs {
  natureza: DadosNatureza;
  empresa: DadosEmpresa;
  fornecedor: DadosFornecedor;
  moto: DadosMoto;
  valor: number;
  regraIcms: RegraFiscal;
  regraPis: RegraFiscal;
  regraCofins: RegraFiscal;
  regraIpi: RegraFiscal | null;
  /** Grupo IBS/CBS (Reforma Tributária). Obrigatório p/ emitente CRT 3 em homologação. */
  regraIbsCbs: RegraFiscal | null;
  observacoes?: string | null;
  /** Nome do vendedor do atendimento (venda) — entra nas informações complementares. */
  vendedorNome?: string | null;
  /** Bloco(s) da moto que entra como troca no infCpl — "PLACA X - NF DE ENTRADA N". Só venda. */
  trocaInfoCpl?: string | null;
  /** Formas de pagamento do contrato, já formatadas ("PIX R$ 100,00 * CONSÓRCIO R$ 200,00"). */
  formasPagamentoTexto?: string | null;
  /**
   * Formas de pagamento estruturadas (grupo pag/detPag + cobr/fat/dup da NF-e).
   * `codigo` = tPag da SEFAZ; `descricao` só quando codigo === '99'. Só venda.
   * `vencimento` (YYYY-MM-DD) = data de pagamento da forma no contrato — vira o
   * dVenc da duplicata do boleto.
   */
  formasPagamento?: { codigo: string; descricao?: string; valor: number; vencimento?: string }[];
  /**
   * Operação de bem móvel usado (venda de moto seminova). Liga:
   * - `prod/indBemMovelUsado = 1`;
   * - base de PIS/COFINS pela margem (venda − `moto.custo_aquisicao`), Lei 9.716/98.
   */
  bemMovelUsado?: boolean;
  /**
   * Chave de acesso (44 dígitos) da NF-e referenciada — grupo `NFref/refNFe` do
   * XML. Obrigatório em nota de devolução (SEFAZ rejeição 321 "NF-e de
   * devolução não possui documento fiscal referenciado"); aqui usado na
   * devolução simbólica de consignação, referenciando a NF-e de entrada.
   * Campo Focus: `notas_referenciadas: [{ chave_nfe }]` (campos.focusnfe.com.br/nfe).
   */
  notaReferenciada?: string | null;
  /** Origem do ICMS (0–8) da moto — 0km repete a da NF de entrada; seminova 0. Default 0. */
  icmsOrigem?: number;
  /** Venda com retirada presencial: operação interna (UF fiscal = da empresa, idDest=1, sem DIFAL). */
  retiradaPresencial?: boolean;
  /** Retirada presencial de cliente de outra UF: monta o grupo <entrega> com o endereço da loja. */
  entregaNaLoja?: boolean;
  /**
   * `true` para operações sem movimentação financeira real (ex.: devolução
   * simbólica) — não manda o grupo pag/cobr/dup calculado por formas de
   * pagamento, mesmo sendo uma nota de saída; comporta-se como as entradas
   * (deixa o default da Focus). Sem isto, toda saída cai no "99 - DIVERSOS"
   * pelo valor total (ver `pagCobr` abaixo).
   */
  semPagamentoReal?: boolean;
}

const onlyDigits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/**
 * Campo de texto do XML da NF-e no tamanho máximo do schema (nome, logradouro, número,
 * complemento, bairro, município: 60). Acima disso a Focus recusa a nota inteira com
 * "Erro na validação do Schema XML" (achado 2026-11-17: complemento do endereço com 69
 * caracteres na venda de seminova de Renato Sarnaglia Proenca). Vazio -> undefined.
 */
const campoNfe = (v: string | null | undefined, max = 60): string | undefined => {
  const s = (v ?? '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max).trim() : undefined;
};

/**
 * "R$ 1.234,56" — formato pt-BR determinístico para o texto do infCpl.
 * Não usa `toLocaleString` (o ICU do runtime Deno às vezes cai em `.` decimal,
 * gerando "R$ 92.99" num campo e "R$ 836,91" noutro na mesma nota).
 */
export const brl = (n: number | null | undefined): string => {
  const cents = Math.round(Math.abs(Number(n) || 0) * 100).toString().padStart(3, '0');
  const dec = cents.slice(-2);
  const int = cents.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${(Number(n) || 0) < 0 ? '-' : ''}R$ ${int},${dec}`;
};
const juntarInfos = (...partes: Array<string | null | undefined>) =>
  partes.map((p) => (p ?? '').trim()).filter(Boolean).join(' | ') || undefined;
/**
 * Junta blocos das Informações Complementares (infCpl) com " * " — o separador
 * que os fiscos/DANFE esperam ver entre cada informação distinta (mesmo padrão
 * das NF-e de referência da Ducati). Cada bloco também é limpo de " * " sobrando
 * nas pontas pra não duplicar o separador.
 */
const juntarInfoCpl = (...partes: Array<string | null | undefined>) =>
  partes
    .map((p) => (p ?? '').trim().replace(/^\*+\s*|\s*\*+$/g, '').trim())
    .filter(Boolean)
    .join(' * ') || undefined;

/**
 * Data/hora atual no fuso de Brasília (UTC-3, sem horário de verão desde 2019),
 * no formato ISO com offset explícito: 2026-08-31T23:43:50-03:00.
 *
 * IMPORTANTE: não usar `new Date().toISOString()` (UTC) para a data de emissão —
 * perto da meia-noite (BRT) o UTC já virou o dia/mês, e o AAMM da chave de acesso
 * fica divergente do mês da dhEmi, causando rejeição SEFAZ cStat 253
 * ("Dígito Verificador da chave de acesso composta inválida").
 */
export function nowBrasiliaIso(d: Date = new Date()): string {
  const brt = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  return brt.toISOString().replace(/\.\d{3}Z$/, '').replace(/Z$/, '') + '-03:00';
}

/**
 * NCM da motocicleta pela cilindrada (posição 8711). "87112000" não existe na tabela oficial —
 * a subposição 8711.20 (>50cc a 250cc) só tem os itens 10/20/90, nunca um genérico ".00" (achado
 * real: rejeição SEFAZ [778] "Informado NCM inexistente" numa Yamaha XMAX 250, consignação).
 * Fonte: tabela NCM vigente (Receita Federal), capítulo 87.11.
 */
export function ncmPorCilindrada(cc: string | number | null | undefined): string {
  const n = typeof cc === 'number' ? cc : parseInt(String(cc ?? '').replace(/\D/g, ''), 10);
  if (!n || Number.isNaN(n)) return '87119000';
  if (n <= 50) return '87111000';
  if (n <= 125) return '87112010';
  if (n <= 250) return '87112020';
  if (n <= 500) return '87113000';
  if (n <= 800) return '87114000';
  return '87115000';
}

// xProd da NF-e tem limite de 120 caracteres. Curta de propósito (só marca/
// modelo) — os detalhes do veículo vão em informacoesAdicionaisItemMoto()
// (infAdProd), que a DANFE já imprime logo abaixo da descrição do produto.
const XPROD_MAX = 120;
export function descricaoItemMoto(m: DadosMoto): string {
  const base = ['MOTOCICLETA', m.marca?.toUpperCase(), m.modelo?.toUpperCase()]
    .filter(Boolean).join(' ');
  return base.slice(0, XPROD_MAX) || 'MOTOCICLETA';
}

/** infAdProd — informações adicionais do item. O campo não suporta quebra de
 * linha (nem \n nem "|" viram quebra visual na DANFE gerada pela Focus — ficam
 * como texto literal) — os dados saem em uma linha só, separados por espaço.
 * Combustível é sempre GASOLINA (não há moto elétrica no catálogo hoje). */
export function informacoesAdicionaisItemMoto(m: DadosMoto): string {
  const linhas: Array<string | null> = [
    // Marcador de veículo novo — mesmo padrão usado nas NF-e de 0km emitidas
    // no sistema antigo (FAG), pra manter a mesma leitura visual na DANFE.
    m.zero_km ? 'VEÍCULO NOVO' : null,
    ['MARCA', m.marca?.toUpperCase(), 'MODELO', m.modelo?.toUpperCase()].filter(Boolean).join(' '),
    m.cilindrada ? `CILINDRADA: ${m.cilindrada} CC` : null,
    // Só 0km tem esses dois campos preenchidos (vêm do veicProd da NF-e de
    // entrada da fábrica) — em seminova ficam null e somem da linha.
    m.potencia_motor != null && String(m.potencia_motor).trim() !== '' ? `POTÊNCIA: ${m.potencia_motor} CV` : null,
    m.numero_motor ? `Nº MOTOR: ${String(m.numero_motor).toUpperCase()}` : null,
    // Lotação (nº de passageiros): fixo em 2 (condutor + garupa) pra toda
    // motocicleta — mesmo valor constante já usado no grupo veicProd
    // (veiculo_lotacao). Só 0km, mesmo critério dos dois campos acima.
    m.zero_km ? 'LOTAÇÃO: 2' : null,
    (m.ano_fabricacao || m.ano_modelo) ? `FAB./MOD.: ${m.ano_fabricacao ?? m.ano_modelo} / ${m.ano_modelo ?? m.ano_fabricacao}` : null,
    m.chassi ? `CHASSI: ${m.chassi.toUpperCase()}` : null,
    m.placa ? `PLACA: ${m.placa.toUpperCase()}` : null,
    m.renavam ? `RENAVAM: ${onlyDigits(m.renavam)}` : null,
    m.cor ? `COR: ${m.cor.toUpperCase()}` : null,
    // Códigos do grupo veicProd (só 0km, mesmo critério de potência/nº motor
    // acima) — a DANFE já traz o texto descritivo (cor, marca/modelo), mas os
    // códigos DENATRAN também vão na descrição pra conferência visual (ex.:
    // DETRAN cruzando a nota impressa) além do grupo estruturado da NF-e.
    m.codigo_cor_fabricante ? `CÓD. COR: ${m.codigo_cor_fabricante}` : null,
    m.codigo_cor_denatran ? `CÓD. COR DENATRAN: ${m.codigo_cor_denatran}` : null,
    m.codigo_marca_modelo_denatran ? `CÓD. MARCA/MODELO: ${m.codigo_marca_modelo_denatran}` : null,
    'COMB.: GASOLINA',
    (m.km != null && String(m.km).trim() !== '') ? `KM: ${onlyDigits(String(m.km)) || m.km}` : null,
    m.numero_nf_entrada ? `NF ENTRADA: ${Number(m.numero_nf_entrada) || m.numero_nf_entrada}` : null,
  ];
  return linhas.filter(Boolean).join(' ');
}

/**
 * Grupo estruturado `veicProd` (veículo novo) do item — só para moto 0km.
 *
 * Preenche tudo que dá pra derivar do estoque/avaliação (chassi, cor, cilindrada,
 * ano fab./mod.) + os valores que são fixos/óbvios para motocicleta, espelhados de
 * uma NF-e de venda de 0km AUTORIZADA em produção (Ducati SC, NCM 8711, tpOp=1):
 * combustível gasolina, condição "acabado", espécie/tipo/lotação de moto, chassi
 * não remarcado, sem restrição.
 *
 * O XSD da SEFAZ (TVeicProd) exige TAMBÉM potência, peso líquido/bruto, nº do
 * motor, código de cor do fabricante, código de cor DENATRAN e código Marca/
 * Modelo DENATRAN quando o grupo é enviado — capturados por unidade no
 * `estoque_motos_novas` (dialog "Dados fiscais (NF-e)" do estoque 0km — ver
 * docs-fiscal-299/pendencias.md §2.8). Enquanto qualquer um faltar, esta função
 * devolve `null` e a NF sai sem `veicProd` (comportamento atual), pra não mandar
 * grupo incompleto e ser rejeitada. Preenchido tudo → o grupo passa a ir.
 */
export function veiculoProdMoto(m: DadosMoto): Record<string, unknown> | null {
  if (!m.zero_km) return null;

  const potencia = onlyDigits(String(m.potencia_motor ?? ""));
  const pesoL = String(m.peso_liquido ?? '').trim();
  const pesoB = String(m.peso_bruto ?? '').trim();
  const nMotor = String(m.numero_motor ?? '').trim();
  const cCor = String(m.codigo_cor_fabricante ?? '').trim();
  const cCorDenatran = String(m.codigo_cor_denatran ?? '').trim();
  const cMod = String(m.codigo_marca_modelo_denatran ?? '').trim();
  const cc = onlyDigits(String(m.cilindrada ?? ""));
  const anoFab = m.ano_fabricacao ?? m.ano_modelo ?? null;
  const anoMod = m.ano_modelo ?? m.ano_fabricacao ?? null;
  // Todos obrigatórios pelo XSD quando o grupo é enviado (é uma <sequence>
  // posicional — faltar um no meio desloca todo o resto e a SEFAZ rejeita com
  // "Element 'X' not expected"). Sem qualquer um, não manda o grupo (mantém o
  // texto livre atual e evita rejeição por incompleto/deslocado). Achado real:
  // cilindrada nula numa moto 0km fez faltar <cilin>, deslocando <pesoL> pra
  // posição dele e caindo exatamente nesse erro.
  if (!potencia || !pesoL || !pesoB || !nMotor || !cCor || !cCorDenatran || !cMod || !cc || !anoFab || !anoMod) return null;

  // ATENÇÃO: o XSD da SEFAZ (TVeicProd) é uma <sequence> posicional — os campos
  // têm que sair NESTA ordem exata (a mesma do grupo <veicProd> na NF-e real),
  // senão a SEFAZ rejeita com "Element 'X' not expected. Expected 'Y'." Os
  // campos condicionais (chassi/cor/cilindrada/ano) entram via spread NA
  // POSIÇÃO CERTA — nunca acrescentados depois do objeto pronto.
  const v: Record<string, unknown> = {
    veiculo_tipo_operacao: m.tipo_operacao ? Number(m.tipo_operacao) : 1,        // tpOp — venda de 0km por concessionária
    ...(m.chassi ? { veiculo_chassi: m.chassi.toUpperCase() } : {}),             // chassi
    veiculo_codigo_cor: cCor,                                                    // cCor
    ...(m.cor ? { veiculo_descricao_cor: m.cor.toUpperCase() } : {}),            // xCor
    veiculo_potencia_motor: potencia,                                            // pot
    ...(cc ? { veiculo_cm3: cc } : {}),                                          // cilin
    veiculo_peso_liquido: pesoL,                                                 // pesoL
    veiculo_peso_bruto: pesoB,                                                   // pesoB
    veiculo_serie: '1',                     // nSerie — não controlado; issuers usam "1"
    veiculo_tipo_combustivel: m.tipo_combustivel || '02',                       // tpComb — gasolina (catálogo só tem moto a combustão)
    veiculo_numero_motor: nMotor,                                                // nMotor
    veiculo_cmt: '0',                       // CMT — não se aplica a moto
    veiculo_distancia_eixos: '0',           // dist — moto (eixo único)
    ...(anoMod ? { veiculo_ano_modelo: Number(anoMod) || anoMod } : {}),         // anoMod
    ...(anoFab ? { veiculo_ano_fabricacao: Number(anoFab) || anoFab } : {}),     // anoFab
    veiculo_tipo_pintura: m.tipo_pintura || 'A',                                 // tpPint
    veiculo_tipo: m.tipo_veiculo || '04',                                       // tpVeic — motocicleta (tabela RENAVAM)
    veiculo_especie: m.especie_veiculo ? Number(m.especie_veiculo) : 1,          // espVeic — passageiro
    veiculo_codigo_vin: m.codigo_vin || 'N',                                     // VIN — chassi não remarcado
    veiculo_condicao: m.condicao_veiculo ? Number(m.condicao_veiculo) : 1,       // condVeic — acabado
    veiculo_codigo_marca_modelo: cMod,                                           // cMod
    veiculo_codigo_cor_denatran: cCorDenatran,                                   // cCorDENATRAN
    veiculo_lotacao: 2,                     // lota — condutor + 1
    veiculo_restricao: m.restricao_veiculo ? Number(m.restricao_veiculo) : 0,    // tpRest — sem restrição
  };
  return v;
}

/**
 * Indicador de IE do destinatário (indIEDest): 1 = contribuinte com IE
 * preenchida; 9 = não contribuinte (PF, ou PJ sem IE/sem contribuinte_icms).
 * Nunca 2 ("Contribuinte isento de IE") — a maioria dos estados (incl. GO)
 * rejeita esse indicador em operação interestadual — Rejeição [805] "A SEFAZ
 * do destinatario nao permite Contribuinte Isento de Inscricao Estadual"
 * (ver docs-fiscal-299 §2.16).
 */
export function indicadorIeDestinatario(
  pf: boolean,
  contribuinteIcms: boolean | null | undefined,
  inscricaoEstadual: string | null | undefined,
): number {
  // Regra única no motor fiscal (_shared/regras-fiscais.ts): 1 só com IE real; isento/sem IE = 9.
  return montarCenario({
    regimeEmitente: null, ufEmitente: null, ufDestinatario: null,
    destinatario: { contribuinteIcms: !pf && contribuinteIcms === true, inscricaoEstadual },
  }).indIEDest;
}

/**
 * DIFAL (EC 87/2015): venda interestadual a consumidor final NÃO contribuinte
 * leva o grupo ICMSUFDest no item, além do ICMS próprio. Só se aplica ao
 * emitente do Regime Normal — o Simples Nacional não recolhe/destaca DIFAL
 * (STF ADI 5464, cautelar sobre a cláusula 9ª do Convênio ICMS 93/2015; a
 * LC 190/2022 não alcança o Simples). Ver docs-fiscal-299/difal-ec87.md.
 *
 * Também não se aplica quando o CST do item é 40/41/50 (isenta/não
 * tributada/suspensão — sem ICMS destacado) — DIFAL é uma partilha do
 * ICMS realmente devido entre origem e destino; sem incidência na
 * operação em si, não há o que partilhar. Achado numa devolução simbólica
 * de consignação interestadual (CST 41) — 2026-09-12.
 */
export function difalAplicavel(p: {
  regimeTributarioEmitente: string | null | undefined;
  ufEmitente: string | null | undefined;
  ufDestino: string | null | undefined;
  indIeDest: number;
  consumidorFinal: boolean;
  cstIcms?: string | null;
}): boolean {
  // Regra única no motor fiscal (_shared/regras-fiscais.ts). A venda de moto não tem retirada
  // presencial no bpm: vale a UF real do cliente. consumidorFinal vem da natureza.
  const cenario = montarCenario({
    regimeEmitente: p.regimeTributarioEmitente,
    ufEmitente: p.ufEmitente,
    ufDestinatario: p.ufDestino,
    destinatario: { contribuinteIcms: p.indIeDest === 1, inscricaoEstadual: p.indIeDest === 1 ? '1' : null },
  });
  return p.consumidorFinal && difalNoItem(cenario, p.cstIcms);
}

export function montarPayloadNfeCompra(args: MontarPayloadArgs): Record<string, unknown> {
  const { natureza, empresa, fornecedor, moto, valor, regraIcms, regraPis, regraCofins, regraIpi, regraIbsCbs, observacoes, vendedorNome, formasPagamentoTexto, trocaInfoCpl, formasPagamento, bemMovelUsado, notaReferenciada, semPagamentoReal, icmsOrigem, retiradaPresencial, entregaNaLoja } = args;

  const pf = (fornecedor.tipo_pessoa ?? 'fisica') === 'fisica';
  const docForn = onlyDigits(fornecedor.cpf_cnpj);

  // Indicador de IE do destinatário — ver indicadorIeDestinatario() acima.
  const ieForn = onlyDigits(fornecedor.inscricao_estadual);
  const indIeDest = indicadorIeDestinatario(pf, fornecedor.contribuinte_icms, fornecedor.inscricao_estadual);
  const valorFmt = Number(valor.toFixed(2));
  const r2 = (n: number) => Number(n.toFixed(2));

  const cstIcms = String(regraIcms.situacao_tributaria);
  // Spec SEFAZ: CSOSN (Simples) tem 3 digitos; CST (regime normal) tem 2.
  const isCsosn = cstIcms.length === 3;
  const modalidadeBc = /^[0-3]$/.test(String(regraIcms.tipo_tributacao ?? '')) ? Number(regraIcms.tipo_tributacao) : 3;

  const item: Record<string, unknown> = {
    numero_item: 1,
    // cProd = sempre o CHASSI da moto (as duas NF-e de referência autorizadas
    // usam o chassi). Placa só como último recurso se não houver chassi.
    codigo_produto: (moto.chassi || moto.placa || 'MOTO').toUpperCase().replace(/\s/g, ''),
    descricao: descricaoItemMoto(moto),
    informacoes_adicionais_item: informacoesAdicionaisItemMoto(moto),
    cfop: regraIcms.cfop,
    codigo_ncm: (moto.ncm && onlyDigits(moto.ncm).length === 8 ? onlyDigits(moto.ncm) : ncmPorCilindrada(moto.cilindrada)),
    unidade_comercial: 'UN',
    quantidade_comercial: 1,
    valor_unitario_comercial: valorFmt,
    unidade_tributavel: 'UN',
    quantidade_tributavel: 1,
    valor_unitario_tributavel: valorFmt,
    valor_bruto: valorFmt,
    icms_origem: icmsOrigem ?? 0,
    inclui_no_total: 1,
    pis_situacao_tributaria: regraPis.situacao_tributaria,
    cofins_situacao_tributaria: regraCofins.situacao_tributaria,
  };
  // Grupo estruturado do veículo novo (só 0km, e só quando temos todas as specs
  // que o XSD exige — ver veiculoProdMoto). Fica junto do item.
  const veic = veiculoProdMoto(moto);
  if (veic) Object.assign(item, veic);

  // prod/indBemMovelUsado — bem móvel usado (venda de moto seminova). A NF-e de
  // referência autorizada traz <indBemMovelUsado>1</indBemMovelUsado>.
  // Campo Focus: bem_movel_usado (campos.focusnfe.com.br/nfe).
  if (bemMovelUsado) item.bem_movel_usado = 1;

  // Revenda de veículo usado (Lei 9.716/98 art. 5º — equiparada a consignação):
  // a base de PIS/COFINS é a MARGEM (valor de venda − valor de aquisição), não o
  // valor total da operação — fiel à NF-e de referência (vBC << vProd). Fora
  // desse caso mantém base 0 (Focus recalcula pelo regime da empresa).
  const baseMargemPisCofins = bemMovelUsado && natureza.tipo === 'saida' && moto.custo_aquisicao != null
    ? Math.max(r2(valorFmt - Number(moto.custo_aquisicao)), 0)
    : null;
  if (regraPis.aliquota != null) {
    const p = Number(regraPis.aliquota);
    item.pis_aliquota_porcentual = p;
    item.pis_base_calculo = baseMargemPisCofins ?? 0;
    item.pis_valor = baseMargemPisCofins != null ? r2(baseMargemPisCofins * (p / 100)) : 0;
  }
  if (regraCofins.aliquota != null) {
    const c = Number(regraCofins.aliquota);
    item.cofins_aliquota_porcentual = c;
    item.cofins_base_calculo = baseMargemPisCofins ?? 0;
    item.cofins_valor = baseMargemPisCofins != null ? r2(baseMargemPisCofins * (c / 100)) : 0;
  }
  if (regraIpi) {
    item.ipi_situacao_tributaria = regraIpi.situacao_tributaria;
    if (regraIpi.aliquota != null) { item.ipi_aliquota_porcentual = Number(regraIpi.aliquota); item.ipi_valor = 0; }
  }

  item.icms_situacao_tributaria = cstIcms;
  // CST 60 (ICMS ja retido antes por substituicao tributaria) NAO tem grupo de
  // calculo normal no XSD da NF-e (o tipo TICMS60 nao declara modBC/pICMS/vBC/
  // vICMS — só orig/CST + o grupo ICMS-ST-retido opcional + o grupo "ICMS
  // Efetivo" abaixo). Mandar esses campos aqui insere elementos que o XSD nao
  // espera dentro de <ICMS60>, o que quebra a validacao da sequencia mais
  // adiante — foi a causa real do erro "vBCEfet not expected, expected
  // vBCSTRet/vBCFCPSTRet/pRedBCEfet" (nao era o pRedBCEfet em si).
  // CSTs sem grupo de cálculo de ICMS próprio no XSD:
  //  60 (TICMS60), e 40/41/50 (TICMS40 — só orig + CST, opcional vICMSDeson).
  //  Ex.: compra de veículo usado no DF é isenta (CST 40). Mandar modBC/pICMS/
  //  vBC/vICMS aqui insere elementos que o <ICMS40> não aceita → rejeição SEFAZ.
  const semCalculoIcmsNormal = ['40', '41', '50', '60'].includes(cstIcms);
  if (!isCsosn && !semCalculoIcmsNormal) {
    item.icms_modalidade_base_calculo = modalidadeBc;
    item.icms_aliquota = Number(regraIcms.aliquota ?? 0);
    if (regraIcms.reducao_base_calculo != null) item.icms_reducao_base_calculo = Number(regraIcms.reducao_base_calculo);
    // FCP da operação própria só em operação interna. Em interestadual o
    // aliquota_fcp da regra é o FCP da UF de DESTINO (vem da tabela icms_uf
    // desde as regras fiscais unificadas do sisfin) e vai no grupo do DIFAL
    // (pFCPUFDest, abaixo) — nunca no grupo do ICMS próprio.
    // Retirada presencial também é operação interna (UF fiscal = da empresa).
    const operacaoInterna = !!retiradaPresencial || (empresa.uf || '').trim().toUpperCase() === (fornecedor.uf || '').trim().toUpperCase();
    if (regraIcms.aliquota_fcp != null && operacaoInterna) item.fcp_aliquota = Number(regraIcms.aliquota_fcp);
    // vBC/vICMS reais do ICMS próprio (base já reduzida, se houver redução).
    //
    // BUG (achado 2026-09-14, comparando com XML real autorizado nº7221 —
    // venda comum da MMATOS já em produção; achado de novo, de forma
    // independente, numa venda interestadual CST00 — natureza "Venda de moto
    // 0km", Bahia): esses campos ficavam hardcoded em 0 aqui, mesmo com
    // icms_aliquota/icms_reducao_base_calculo preenchidos. A Focus NÃO
    // recalcula vBC/vICMS a partir desses campos — manda os 0 explícitos
    // direto pro XML. Resultado: a NF-e saía com o ICMS próprio zerado
    // (vBC=0/vICMS=0) mesmo numa operação tributada normalmente. No caso da
    // venda interestadual isso quebrava o DIFAL: a SEFAZ calcula
    // vICMSUFDest usando o vICMS próprio REAL do item (não o que a gente
    // mandava, 0) — rejeição real [815] "Valor Calculado" batia exatamente
    // com `base × alíquota interna`, ou seja, a SEFAZ estava tratando o
    // ICMS interestadual "pago" como zero. Afeta qualquer CST deste bloco
    // (00/10/20/30/70/90), não só o CST20 onde foi corrigido antes — ver
    // docs-fiscal-299 §2.31 (CST20/MMATOS) e §2.37 (CST00/DIFAL, achado aqui).
    const pRedIcms = Number(regraIcms.reducao_base_calculo ?? 0);
    const pIcmsProprio = Number(regraIcms.aliquota ?? 0);
    const vBcIcms = r2(valorFmt * (1 - pRedIcms / 100));
    const vIcmsProprio = r2(vBcIcms * (pIcmsProprio / 100));
    item.icms_base_calculo = vBcIcms;
    item.icms_valor = vIcmsProprio;
    // CST 90 (TICMS90) tem também o subgrupo de ST na sequência do XSD — a NF-e
    // de referência (compra de usado, Ducati SC) traz modBCST/vBCST/pICMSST/
    // vICMSST zerados. Sem eles a SEFAZ pode rejeitar o grupo.
    if (cstIcms === '90') {
      item.icms_modalidade_base_calculo_st = 0;
      item.icms_base_calculo_st = 0;
      item.icms_aliquota_st = 0;
      item.icms_valor_st = 0;
    }
    // CST 20 (redução de base) com benefício de UF — ex.: venda de veículo usado
    // no DF (pRedBC 95, cBenef DF816006). O ICMS "dispensado" pela redução é
    // destacado como DESONERADO (motDesICMS = 9, "Outros"), fiel à NF-e de
    // referência autorizada. vICMSDeson = vProd·pICMS − vICMS(base já reduzida)
    // — reaproveita vBcIcms/vIcmsProprio já calculados acima.
    if (cstIcms === '20' && regraIcms.reducao_base_calculo != null) {
      item.icms_valor_desonerado = r2(valorFmt * (pIcmsProprio / 100) - vIcmsProprio);
      item.icms_motivo_desoneracao = 9;
    }
  }

  // CST 41 (não tributada) — devolução simbólica de consignação: desoneração
  // nocional pela alíquota interna "cheia" da UF (não há redução de base
  // aqui, é não incidência total), fiel à NF-e de referência autorizada da
  // própria MMATOS (DF: vICMSDeson = vProd × 20%). CST 41 entra no
  // `semCalculoIcmsNormal` acima (sem modBC/vBC/pICMS/vICMS), mas ainda pode
  // levar o grupo opcional de desoneração — só quando a regra cadastra uma
  // alíquota de referência; sem ela, não manda o grupo.
  // CST 40 (isenta) segue o mesmo critério: transferência 0km da FAG (6912,
  // remessa p/ demonstração) — NF-e de referência autorizada nº 3947 do NBS:
  // CST 40 + cBenef DF814022 + vICMSDeson = vProd × 12% (interestadual), motDesICMS 9.
  if ((cstIcms === '40' || cstIcms === '41') && regraIcms.aliquota != null && Number(regraIcms.aliquota) > 0) {
    const pIcmsRef = Number(regraIcms.aliquota);
    item.icms_valor_desonerado = r2(valorFmt * (pIcmsRef / 100));
    item.icms_motivo_desoneracao = 9;
  }

  // prod/cBenef — código de benefício fiscal da UF (regra de ICMS). Exigido pela
  // SEFAZ (rejeição 930) quando o CST identifica redução/benefício (ex.: CST 20
  // no DF). Campo Focus: codigo_beneficio_fiscal.
  if (regraIcms.codigo_beneficio_fiscal?.trim()) {
    item.codigo_beneficio_fiscal = regraIcms.codigo_beneficio_fiscal.trim();
  }

  // --- Grupo "ICMS-ST retido anteriormente" (CST 60) ---------------------
  // No XSD (TICMS60) vem ANTES do grupo "ICMS Efetivo". Os valores reais
  // (vBCSTRet/vICMSSubstituto/vICMSSTRet) são TRANSCRITOS da NOTA DE ENTRADA da
  // moto (nota da fábrica/importador que reteve a ST) — não se calculam a partir
  // do preço de venda. Quando o estoque 0km traz esses valores (moto.icms_st_*),
  // enviamos fiel à NF de entrada; senão, cai no aproximado: BC = valor da
  // venda × (1 + MVA/100) — MVA da UF do emitente pro NCM (icms_uf_ncm.mva; sem
  // exceção cadastrada, MVA = 0 e BC fica só o valor da venda, como antes),
  // vICMSSubstituto = 0, vICMSSTRet = BC × pST. pST (alíquota suportada
  // pelo consumidor final) sempre vem da regra de ICMS. Sem pST cadastrado, não
  // envia o grupo. Ver docs-fiscal-299/pendencias.md.
  //
  // Nomes de campo da Focus NFe (docs campos.focusnfe.com.br/nfe): pST =
  // `icms_aliquota_final`, vBCSTRet = `icms_base_calculo_retido_st`,
  // vICMSSTRet = `icms_valor_retido_st`, vICMSSubstituto = `icms_valor_substituto`.
  // Nomes errados fazem a Focus omitir vBCSTRet/pST e a SEFAZ rejeitar com
  // "vICMSSubstituto não esperado, esperado vBCSTRet/vBCFCPSTRet/pRedBCEfet".
  if (cstIcms === '60' && regraIcms.aliquota_suportada_consumidor_final != null) {
    const pST = Number(regraIcms.aliquota_suportada_consumidor_final);
    const mva = Number(regraIcms.mva_suportada_consumidor_final ?? 0);
    const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
    const bcRet = num(moto.icms_st_bc_retido);
    const vSubst = num(moto.icms_st_valor_substituto);
    const vRet = num(moto.icms_st_valor_retido);
    const fiel = bcRet != null && vSubst != null && vRet != null;
    const bcAproximada = r2(valorFmt * (1 + mva / 100));
    item.icms_base_calculo_retido_st = fiel ? r2(bcRet!) : bcAproximada;
    item.icms_aliquota_final = pST;
    item.icms_valor_substituto = fiel ? r2(vSubst!) : 0;
    item.icms_valor_retido_st = fiel ? r2(vRet!) : r2(bcAproximada * (pST / 100));
  }

  // --- Grupo "ICMS Efetivo" (CST 60 / CSOSN 500) --------------------------
  // Obrigatório pela SEFAZ (rejeição 906) quando a operação é para consumidor
  // final (natureza.consumidor_final) e o ICMS já foi retido antes por
  // substituição tributária — é a alíquota interna "cheia" do produto/UF,
  // nocional, caso não houvesse ST (não é o `icms_aliquota` do bloco de cima,
  // que sequer é enviado nesse CST). Vem da regra de ICMS
  // (aliquota_icms_efetiva) — sem valor cadastrado, não envia o grupo (evita
  // mandar zero por engano). `icms_reducao_base_calculo_efetiva` vai sempre
  // (0 quando não há redução) — é opcional pra SEFAZ mas mantém a mesma forma
  // do XML de referência que autorizou de verdade em produção.
  if ((cstIcms === '60' || cstIcms === '500') && natureza.consumidor_final && regraIcms.aliquota_icms_efetiva != null) {
    const redEfet = Number(regraIcms.reducao_base_calculo_efetiva ?? 0);
    const baseEfet = redEfet > 0 ? r2(valorFmt * (1 - redEfet / 100)) : valorFmt;
    const aliqEfet = Number(regraIcms.aliquota_icms_efetiva);
    item.icms_reducao_base_calculo_efetiva = redEfet;
    item.icms_base_calculo_efetiva = baseEfet;
    item.icms_aliquota_efetiva = aliqEfet;
    item.icms_valor_efetivo = r2(baseEfet * (aliqEfet / 100));
  }

  // --- Grupo ICMSUFDest (DIFAL — EC 87/2015) ------------------------------
  // Venda interestadual a consumidor final NÃO contribuinte: além do ICMS
  // próprio (grupo(s) acima), a NF-e leva a partilha do ICMS pra UF de
  // destino. Ver difalAplicavel() acima e docs-fiscal-299/difal-ec87.md.
  // `regraIcms.aliquota_interna_destino` vazio == UF de destino sem alíquota
  // interna cadastrada na regra — index.ts bloqueia a emissão antes de chegar
  // aqui (nunca monta o grupo pela metade); esta função só confere de novo
  // por segurança (chamador que não bloquear cai simplesmente sem o grupo).
  if (
    natureza.tipo === 'saida' &&
    regraIcms.aliquota_interna_destino != null &&
    difalAplicavel({
      regimeTributarioEmitente: empresa.regime_tributario,
      ufEmitente: empresa.uf,
      // Retirada presencial: operação interna — nunca DIFAL.
      ufDestino: retiradaPresencial ? empresa.uf : fornecedor.uf,
      indIeDest,
      consumidorFinal: !!natureza.consumidor_final,
      cstIcms,
    })
  ) {
    const pIcmsInter = Number(regraIcms.aliquota ?? 0);
    const pIcmsUfDest = Number(regraIcms.aliquota_interna_destino);
    const pFcpUfDest = Number(regraIcms.aliquota_fcp ?? 0);
    const redDifal = Number(regraIcms.reducao_base_calculo ?? 0);
    const vBcUfDest = r2(valorFmt * (1 - redDifal / 100));
    // Partilha 100% destino (regra desde 2019): vICMSUFDest = vBCUFDest × (pICMSUFDest − pICMSInter).
    item.icms_base_calculo_uf_destino = vBcUfDest;
    item.icms_aliquota_interna_uf_destino = pIcmsUfDest;
    item.icms_aliquota_interestadual = pIcmsInter;
    item.icms_percentual_partilha = 100;
    item.icms_valor_uf_destino = r2(vBcUfDest * (pIcmsUfDest - pIcmsInter) / 100);
    item.icms_valor_uf_remetente = 0;
    if (pFcpUfDest > 0) {
      item.fcp_base_calculo_uf_destino = vBcUfDest;
      item.fcp_percentual_uf_destino = pFcpUfDest;
      item.fcp_valor_uf_destino = r2(vBcUfDest * pFcpUfDest / 100);
    }
  }

  // --- Grupo IBS/CBS (Reforma Tributária) ---------------------------------
  // Obrigatório para emitente CRT 3 em homologação desde 01/07/2026 (cStat 1115).
  // CST/cClassTrib e alíquotas vêm da regra 'ibscbs' da natureza (a validar com a contabilidade).
  if (regraIbsCbs?.situacao_tributaria) {
    const cstRtc = String(regraIbsCbs.situacao_tributaria);
    item.ibs_cbs_situacao_tributaria = cstRtc;
    if (regraIbsCbs.classificacao_tributaria) {
      item.ibs_cbs_classificacao_tributaria = regraIbsCbs.classificacao_tributaria;
    }

    // CST 4xx (imunidade / isenção / não incidência) e 830 (regime específico —
    // imune): só CST + cClassTrib, sem base/alíquota/valor. É o caso da compra
    // de moto usada de PF (CST 410 na NF-e de referência).
    const semCalculoRtc = /^4/.test(cstRtc) || cstRtc === '830';
    if (!semCalculoRtc) {
      const baseRtc = valorFmt;
      const red = Number(regraIbsCbs.percentual_reducao ?? 0);
      const fatorRed = red > 0 ? 1 - red / 100 : 1;
      const cbsAliq = Number(regraIbsCbs.cbs_aliquota ?? 0);
      const ibsUfAliq = Number(regraIbsCbs.ibs_uf_aliquota ?? 0);
      const ibsMunAliq = Number(regraIbsCbs.ibs_mun_aliquota ?? 0);

      item.ibs_cbs_base_calculo = baseRtc;
      if (red > 0) {
        item.cbs_percentual_reducao_aliquota = red;
        item.ibs_uf_percentual_reducao_aliquota = red;
        item.ibs_mun_percentual_reducao_aliquota = red;
      }
      item.cbs_aliquota = cbsAliq;
      item.cbs_valor = r2(baseRtc * (cbsAliq / 100) * fatorRed);
      item.ibs_uf_aliquota = ibsUfAliq;
      item.ibs_uf_valor = r2(baseRtc * (ibsUfAliq / 100) * fatorRed);
      item.ibs_mun_aliquota = ibsMunAliq;
      item.ibs_mun_valor = r2(baseRtc * (ibsMunAliq / 100) * fatorRed);
    }
  }

  const entrada = natureza.tipo === 'entrada';

  const agora = nowBrasiliaIso();

  // Venda: valor do IBS/CBS, vendedor, RG e formas de pagamento também entram nas
  // informações complementares — não são default de código, são dados da própria
  // venda (calculados acima ou vindos do atendimento/contrato).
  const totalIbs = Number(item.ibs_uf_valor ?? 0) + Number(item.ibs_mun_valor ?? 0);
  const totalCbs = Number(item.cbs_valor ?? 0);
  const valorIbsCbs = (regraIbsCbs?.situacao_tributaria && (totalIbs > 0 || totalCbs > 0))
    ? `VALOR DO IBS ${brl(totalIbs)} * VALOR DA CBS ${brl(totalCbs)}`
    : null;

  // --- Grupos pag/detPag (obrigatório) e cobr/fat/dup (faturas) -----------
  // Nomes de campo da Focus (campos.focusnfe.com.br/nfe): formas_pagamento[] com
  // forma_pagamento (tPag) / valor_pagamento (vPag) / descricao_pagamento (xPag,
  // só p/ tPag 99); numero_fatura (nFat) / valor_*_fatura (vOrig/vDesc/vLiq);
  // duplicatas[] com numero (nDup) / valor (vDup) / data_vencimento (dVenc).
  // A soma das formas TEM que bater com o valor da NF (Rejeição 851/763). Se não
  // bater (dado incompleto), cai numa única forma "99 - DIVERSOS" pelo total e
  // não manda o grupo de faturas.
  // dVenc é OBRIGATÓRIO e não pode ser < data de emissão (Rejeição 900) — usa a
  // própria data de emissão.
  //
  // <cobr> só entra quando existe forma BOLETO (tPag 15) — é o único meio de
  // pagamento que representa de fato um instrumento de cobrança/duplicata.
  // Pix/dinheiro/cartão/TED são liquidados na hora; mandar <cobr> nesses casos
  // é rejeitado pela SEFAZ — [853] "Dados de cobranca nao devem ser informados
  // para pagamento a vista" (bpm-novo, achado numa venda só-Pix em 2026-09-11).
  // Quando há boleto + outra(s) forma(s), a fatura/duplicata cobre só a
  // parcela do boleto, não o valor total da NF.
  //
  // Duplicata só para boleto A VENCER: vencimento (data de pagamento do contrato)
  // depois da data de emissão, e esse é o dVenc. Boleto sem data ou já vencido/
  // pago é liquidado — vai só no <pag>, sem <cobr>. A NT 2025.001 rejeita [853]
  // uma única duplicata com dVenc = data de emissão (era o que saía: dVenc = hoje;
  // venda RER3A16, Pix + Boleto pago em 24/10, emissão 28/10/2026) e dVenc
  // anterior à emissão também é rejeitado.
  const dataEmissao = agora.slice(0, 10);
  // Sem movimentação financeira real (entrada, ou devolução simbólica de saída):
  // não manda formas de pagamento calculadas — ver `semPagamentoReal` acima.
  const semPagto = semPagamentoReal ?? entrada;
  const formasIn = semPagto ? [] : (formasPagamento || []).filter((f) => Number(f.valor) > 0);
  const somaFormas = r2(formasIn.reduce((s, f) => s + Number(f.valor), 0));
  const formasBatem = formasIn.length > 0 && Math.abs(somaFormas - valorFmt) <= 0.02;
  const formasBoleto = formasBatem ? formasIn.filter((f) => f.codigo === '15' && !!f.vencimento && f.vencimento > dataEmissao) : [];
  const ehDuplicata = (f: { codigo: string; vencimento?: string }) => formasBoleto.includes(f as any);
  const somaBoleto = r2(formasBoleto.reduce((s, f) => s + Number(f.valor), 0));

  // Entrada (compra/consignação) e devolução simbólica: não mexe no pagamento —
  // deixa o default da Focus. Venda: manda formas_pagamento sempre; cobr/fat/dup
  // só quando as formas batem E há ao menos uma forma boleto.
  const pagCobr: Record<string, unknown> = semPagto
    ? {}
    : {
        formas_pagamento: formasBatem
          ? formasIn.map((f) => ({
              // indPag explícito: boleto a vencer (o que gera <dup>) é a prazo (1), o resto à vista (0).
              indicador_pagamento: ehDuplicata(f) ? 1 : 0,
              forma_pagamento: f.codigo,
              valor_pagamento: r2(Number(f.valor)),
              ...(f.codigo === '99' ? { descricao_pagamento: (f.descricao || 'OUTROS').slice(0, 60) } : {}),
            }))
          : [{ forma_pagamento: '99', valor_pagamento: valorFmt, descricao_pagamento: 'DIVERSOS' }],
        ...(formasBoleto.length > 0
          ? {
              valor_original_fatura: somaBoleto,
              valor_desconto_fatura: 0,
              valor_liquido_fatura: somaBoleto,
              duplicatas: formasBoleto.map((f, i) => ({
                numero: String(i + 1).padStart(3, '0'),
                data_vencimento: f.vencimento,
                valor: r2(Number(f.valor)),
              })),
            }
          : {}),
      };

  return {
    // ide/natOp: prioriza o texto específico do CFOP escolhido (regra de ICMS) —
    // uma mesma natureza pode ter CFOPs com semântica fiscal diferente (ex.: venda
    // comum x sujeita a ST). Cai no texto fixo da natureza se a regra não tiver.
    natureza_operacao: regraIcms.natureza_operacao_descricao?.trim() || natureza.descricao,
    data_emissao: agora,
    // Sem data/hora de saída (dhSaiEnt): nenhuma NF dos nossos sistemas deve sair com esse campo.
    tipo_documento: entrada ? 0 : 1,
    finalidade_emissao: natureza.operacao_devolucao ? 4 : 1,
    consumidor_final: natureza.consumidor_final ? 1 : 0,
    // ide/indPres: mesma cadeia de fallback do CST/natOp — regra de ICMS escolhida,
    // senão a de IPI escolhida, senão o cabeçalho da natureza (ver ORIENTACAO_CONFIG_NATUREZAS.md
    // do SisFin §4.2). O CFOP/regra em si já é filtrado por tipo de atendimento
    // (presencial/online/ambos) antes de chegar aqui — ver index.ts regraDe().
    presenca_comprador: regraIcms.indicador_presenca ?? regraIpi?.indicador_presenca ?? natureza.indicador_presenca ?? undefined,
    // Retirada presencial: idDest=1 explícito (a Focus deduziria 2 pela UF do destinatário).
    ...(retiradaPresencial ? { local_destino: 1 } : {}),
    modalidade_frete: 9,
    // Ordem fixa do infCpl (padrão das NF-e de venda FAG/FLN):
    //  1. VALOR DO IBS / VALOR DA CBS
    //  2. FORMA DE PAGAMENTO (formas + "VEICULO NA TROCA R$ X")
    //  3. bloco da moto da troca — "NF DE ENTRADA <nº> - PLACA <placa>"
    //  4. observações da NF
    //  5. complemento da natureza (ex.: "TPC-Tributado de Pis/Cofins...")
    //  6. RG do vendedor da moto (troca)
    //  7. VENDEDOR
    //  8. complemento da regra de ICMS (ex.: "Imposto retido por ST - RICMS-SC-Anexo 3")
    informacoes_adicionais_contribuinte: juntarInfoCpl(
      valorIbsCbs,
      formasPagamentoTexto ? `FORMA DE PAGAMENTO: ${formasPagamentoTexto.toUpperCase()}` : null,
      trocaInfoCpl ? trocaInfoCpl.toUpperCase() : null,
      observacoes ? observacoes.toUpperCase() : null,
      natureza.informacoes_complementares,
      fornecedor.rg ? `RG.: ${fornecedor.rg.toUpperCase()}` : null,
      vendedorNome ? `VENDEDOR: ${vendedorNome.toUpperCase()}` : null,
      regraIcms.informacoes_complementares,
    ),
    informacoes_adicionais_fisco: juntarInfos(
      natureza.informacoes_adicionais_fisco,
      regraIcms.informacoes_adicionais_fisco,
    ),

    cnpj_emitente: onlyDigits(empresa.cnpj),

    nome_destinatario: campoNfe(fornecedor.nome),
    [pf ? 'cpf_destinatario' : 'cnpj_destinatario']: docForn,
    indicador_inscricao_estadual_destinatario: indIeDest,
    ...(indIeDest === 1 ? { inscricao_estadual_destinatario: ieForn } : {}),
    telefone_destinatario: onlyDigits(fornecedor.telefone) || undefined,
    logradouro_destinatario: campoNfe(fornecedor.logradouro),
    numero_destinatario: campoNfe(fornecedor.numero) || 'S/N',
    complemento_destinatario: campoNfe(fornecedor.complemento),
    bairro_destinatario: campoNfe(fornecedor.bairro),
    municipio_destinatario: campoNfe(fornecedor.cidade),
    // Código IBGE junto do nome: sem ele a Focus resolve só pelo nome e recusa
    // grafia diferente da oficial (achado 2026-11-11: "SANTA ISABEL DO PARA" x
    // IBGE "Santa Izabel do Pará", 1506500).
    codigo_municipio_destinatario: onlyDigits(fornecedor.codigo_municipio_ibge) || undefined,
    uf_destinatario: (fornecedor.uf || '').toUpperCase() || undefined,
    cep_destinatario: onlyDigits(fornecedor.cep) || undefined,
    pais_destinatario: 'Brasil',
    // Retirada presencial de cliente de outra UF: grupo <entrega> = o próprio destinatário
    // retirando no endereço da loja (mesmo formato do crm-novo/ofc).
    // Só na NF de SAÍDA. Na de ENTRADA (devolução da venda, tpNF=0) a exceção da rejeição 773
    // é outra (MOC, regra E12-60): operação interna com destinatário de outra UF só passa com o
    // grupo <retirada> na UF do EMITENTE e SEM <entrega> — o cliente devolveu a moto na loja.
    // Caso real 2026-12-04: devolução da NF 793 (FAG, cliente do PA) recusada com 773 porque ia
    // com <entrega> DF.
    ...(entregaNaLoja && entrada
      ? {
        nome_retirada: campoNfe(fornecedor.nome),
        [pf ? 'cpf_retirada' : 'cnpj_retirada']: docForn,
        logradouro_retirada: campoNfe(empresa.logradouro),
        numero_retirada: campoNfe(empresa.numero),
        complemento_retirada: campoNfe(empresa.complemento),
        bairro_retirada: campoNfe(empresa.bairro),
        codigo_municipio_retirada: empresa.codigo_municipio_ibge || undefined,
        municipio_retirada: empresa.cidade,
        uf_retirada: empresa.uf,
        cep_retirada: onlyDigits(empresa.cep),
      }
      : {}),
    ...(entregaNaLoja && !entrada
      ? {
        nome_entrega: campoNfe(fornecedor.nome),
        [pf ? 'cpf_entrega' : 'cnpj_entrega']: docForn,
        logradouro_entrega: campoNfe(empresa.logradouro),
        numero_entrega: campoNfe(empresa.numero),
        complemento_entrega: campoNfe(empresa.complemento),
        bairro_entrega: campoNfe(empresa.bairro),
        codigo_municipio_entrega: empresa.codigo_municipio_ibge || undefined,
        municipio_entrega: empresa.cidade,
        uf_entrega: empresa.uf,
        cep_entrega: onlyDigits(empresa.cep),
      }
      : {}),

    valor_frete: 0,
    valor_seguro: 0,
    valor_desconto: 0,
    valor_outras_despesas: 0,
    valor_produtos: valorFmt,
    valor_total: valorFmt,

    ...pagCobr,
    ...(notaReferenciada ? { notas_referenciadas: [{ chave_nfe: onlyDigits(notaReferenciada) }] } : {}),

    items: [item],
  };
}
