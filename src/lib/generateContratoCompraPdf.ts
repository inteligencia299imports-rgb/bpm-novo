import jsPDF from 'jspdf';
import { formatCpfCnpjPdf, formatKmPdf } from './contratoPdfUtils';

interface ContratoCompraPdfData {
  loja?: string | null;
  /** Empresa compradora selecionada na tela do contrato/NF-e. */
  empresa?: {
    razaoSocial?: string | null;
    nome?: string | null;
    cnpj?: string | null;
    endereco?: string | null;
    uf?: string | null;
  } | null;
  nomeCliente: string;
  telefone: string;
  cpfCnpj: string;
  /** Dados bancários do cliente (vendedor) — saem na Cláusula Segunda. */
  bancoCliente?: {
    banco?: string | null;
    tipoConta?: string | null;
    agencia?: string | null;
    conta?: string | null;
    chavePix?: string | null;
    favorecido?: string | null;
    cpfCnpjFavorecido?: string | null;
  } | null;
  marca: string;
  modelo: string;
  anoFabMod: string;
  placa: string;
  km: string;
  valorQuitacao: string;
  valorFechamento: string;
  abatimentos: string;
  repasseCliente: string;
  observacoes: string;
  dataContrato: string;
  /** Acessórios informados no card "Dados da Moto" (avaliacoes.tem_acessorios/acessorios_descricao). */
  temAcessorios?: boolean | null;
  acessoriosDescricao?: string | null;
  /** Moto de repasse (tipo_aquisicao = 'repasse'): Contrato de Repasse com Obrigação de
   *  Pagamento no lugar do contrato de compra — mesmos dados e assinaturas, outras cláusulas
   *  (pedido do usuário, 2026-11-24). */
  repasse?: boolean;
  /** Venda de moto de repasse (pedido do usuário, 2026-11-30): o mesmo Contrato de Repasse,
   *  com as partes invertidas — a empresa é a REPASSADORA e o cliente final a RECEBEDORA.
   *  `repasseCliente` é o valor do repasse (total da venda) e `formasPagamento` as da venda. */
  repasseVenda?: boolean;
  renavam?: string | null;
  /** Formas de pagamento do repasse ao cliente (formas_pagamento_contrato) — Cláusula 3.2 do repasse. */
  formasPagamento?: FormaPagamentoContrato[];
}

export interface FormaPagamentoContrato {
  tipo: string;
  valor: number | null;
  numeroParcelas?: number | null;
  valorParcelas?: number | null;
  /** yyyy-MM-dd */
  dataPagamento?: string | null;
}

const brlPdf = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBr = (iso?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
};
/** "PIX: R$ 10.000,00 em 2 parcelas de R$ 5.000,00, vencimento em 01/12/2026" */
const descreverForma = (f: FormaPagamentoContrato): string => {
  const partes = [`${f.tipo || 'Pagamento'}: ${brlPdf(Number(f.valor || 0))}`];
  if ((f.numeroParcelas || 0) > 1) {
    partes[0] += ` em ${f.numeroParcelas} parcelas${f.valorParcelas ? ` de ${brlPdf(Number(f.valorParcelas))}` : ''}`;
  }
  const venc = dataBr(f.dataPagamento);
  if (venc) partes.push(`${(f.numeroParcelas || 0) > 1 ? 'primeira parcela em' : 'vencimento em'} ${venc}`);
  return partes.join(', ');
};

async function loadImage(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      // Logo reduzido (máx. 600 px) e em JPEG com fundo branco — o PNG da Ducati (1920x1920)
      // entrava bruto no PDF (~14 MB) e o gov.br recusava o arquivo para assinatura (2026-11-24).
      const escala = Math.min(1, 600 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * escala));
      canvas.height = Math.max(1, Math.round(img.height * escala));
      const ctx = canvas.getContext('2d');
      if (ctx) { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = path;
  });
}

function drawJustifiedText(
  doc: jsPDF,
  text: string,
  x: number,
  maxWidth: number,
  startY: number,
  lineHeight: number,
  pageBreakCheck?: (currentY: number, needed: number) => number,
): number {
  doc.setFont('helvetica', 'normal');
  const lines = doc.splitTextToSize(text, maxWidth);
  let y = startY;

  for (let i = 0; i < lines.length; i++) {
    if (pageBreakCheck) {
      y = pageBreakCheck(y, lineHeight);
    }
    const line: string = lines[i];
    const isLastLine = i === lines.length - 1;

    if (isLastLine || !line.trim()) {
      doc.text(line, x, y);
    } else {
      const words = line.split(/\s+/);
      if (words.length <= 1) {
        doc.text(line, x, y);
      } else {
        const wordsWidth = words.reduce((sum: number, w: string) => sum + doc.getTextWidth(w), 0);
        const totalSpaceWidth = maxWidth - wordsWidth;
        const spaceWidth = totalSpaceWidth / (words.length - 1);
        let currentX = x;
        for (let j = 0; j < words.length; j++) {
          doc.text(words[j], currentX, y);
          currentX += doc.getTextWidth(words[j]) + spaceWidth;
        }
      }
    }
    y += lineHeight;
  }
  return y;
}

interface CidadeOverride {
  empresaNome: string;
  cnpj: string;
  enderecoSede: string;
  cidadeAssinatura: string;
}

// Dados cadastrais (razão social / sede / cidade) que não vivem na tabela `empresas`.
// Casados pelo CNPJ da empresa selecionada; `matchLoja` fica como fallback legado.
const CIDADE_OVERRIDES: { cnpj?: string; matchLoja?: (l: string) => boolean; data: CidadeOverride }[] = [
  {
    cnpj: '05.564.902/0002-55',
    matchLoja: (l) => l.includes('POA') || l.includes('299P'),
    data: {
      empresaNome: 'INTERCONTINENTAL MOTORSPORT LTDA',
      cnpj: '05.564.902/0002-55',
      enderecoSede: 'Rua Pereira Franco, 283 A, bairro São João, CEP: 90240-520, Porto Alegre–RS',
      cidadeAssinatura: 'Porto Alegre',
    },
  },
  {
    cnpj: '05.564.902/0001-74',
    matchLoja: (l) => l.includes('FLN') || l.includes('299F'),
    data: {
      empresaNome: 'INTERCONTINENTAL MOTORSPORT LTDA',
      cnpj: '05.564.902/0001-74',
      enderecoSede: 'R. São Bento, 125 A, bairro Jardim Capoeiras, CEP: 88090-725, Florianópolis–SC',
      cidadeAssinatura: 'Florianópolis',
    },
  },
  {
    cnpj: '21.194.795/0001-96',
    data: {
      empresaNome: 'MMATOS COMERCIO DE VEÍCULOS E PECAS LTDA',
      cnpj: '21.194.795/0001-96',
      enderecoSede: 'Setor SCIA Quadra 15 Conjunto 3 loja, n.º 06 bairro Zona Industrial(Guará), Brasília–DF',
      cidadeAssinatura: 'Brasília',
    },
  },
];

const digitsOnly = (v?: string | null) => (v || '').replace(/\D/g, '');

const getCidadeOverride = (cnpj?: string | null, loja?: string | null): CidadeOverride | null => {
  const cd = digitsOnly(cnpj);
  if (cd) {
    const byCnpj = CIDADE_OVERRIDES.find(o => digitsOnly(o.cnpj) === cd);
    if (byCnpj) return byCnpj.data;
  }
  const l = (loja || '').toUpperCase();
  return CIDADE_OVERRIDES.find(o => o.matchLoja?.(l))?.data || null;
};

export async function generateContratoCompraPdf(data: ContratoCompraPdfData, modo: 'download' | 'view' = 'download'): Promise<void> {
  const venda = !!data.repasseVenda;
  const repasse = !!data.repasse || venda;
  // Papel do cliente / da empresa no contrato de repasse (invertidos na venda).
  const papelCliente = venda ? 'RECEBEDORA' : 'REPASSADORA';
  const papelEmpresa = venda ? 'REPASSADORA' : 'RECEBEDORA';
  const override = getCidadeOverride(data.empresa?.cnpj, data.loja);
  // Pessoa jurídica sempre em maiúsculas (pedido do usuário, 2026-11-30).
  const empresaNome = (data.empresa?.razaoSocial || override?.empresaNome || data.empresa?.nome || 'MMATOS COMERCIO DE VEÍCULOS E PECAS LTDA').toUpperCase();
  const cnpj = data.empresa?.cnpj || override?.cnpj || '21.194.795/0001-96';
  const enderecoSede = data.empresa?.endereco || override?.enderecoSede || 'Setor SCIA Quadra 15 Conjunto 3 loja, n.º 06 bairro Zona Industrial(Guará), Brasília–DF';
  const cidadeAssinatura = override?.cidadeAssinatura || data.empresa?.uf || 'Brasília';
  const logoPath = override && (data.loja || '').toUpperCase().includes('DUCATI')
    ? '/logos/ducati-logo.png'
    : '/logos/299-logo.jpg';

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  const pageWidth = 210;
  const pageHeight = 297;
  const marginTop = 10;
  const marginBottom = 10;
  const marginLeft = 10;
  const marginRight = 10;
  const contentWidth = pageWidth - marginLeft - marginRight;
  const fontSize = 9;
  const lineHeight = 4;
  const sectionGap = lineHeight;
  let y = marginTop;


  const setNormal = () => { doc.setFont('helvetica', 'normal'); doc.setFontSize(fontSize); };
  const setBold = () => { doc.setFont('helvetica', 'bold'); doc.setFontSize(fontSize); };

  const checkPageBreak = (neededSpace: number) => {
    if (y + neededSpace > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const lineCheckPageBreak = (currentY: number, needed: number): number => {
    if (currentY + needed > pageHeight - marginBottom) {
      doc.addPage();
      return marginTop;
    }
    return currentY;
  };

  const sectionHeader = (title: string) => {
    checkPageBreak(10);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(fontSize);
    doc.text(title, marginLeft, y);
    y += lineHeight;
  };

  // Logo
  try {
    const logoData = await loadImage(logoPath);
    const img = new Image();
    img.src = logoPath;
    const naturalW = img.naturalWidth || 1;
    const naturalH = img.naturalHeight || 1;
    const aspect = naturalW / naturalH;
    const logoWidth = 30;
    const logoHeight = logoWidth / aspect;
    doc.addImage(logoData, 'JPEG', (pageWidth - logoWidth) / 2, y, logoWidth, logoHeight);
    y += logoHeight + 10;
  } catch {
    y += 10;
  }

  // Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(repasse ? 'CONTRATO DE REPASSE COM OBRIGAÇÃO DE PAGAMENTO' : 'CONTRATO DE COMPRA', pageWidth / 2, y, { align: 'center' });
  y += 8;

  // Cliente — VENDEDOR (compra), REPASSADORA (compra de repasse) ou RECEBEDORA (venda de repasse)
  sectionHeader(repasse ? papelCliente : 'VENDEDOR');
  setNormal();
  doc.text(`Nome: ${data.nomeCliente}`, marginLeft, y); y += lineHeight;
  doc.text(`Telefone: ${data.telefone}`, marginLeft, y); y += lineHeight;
  doc.text(`CPF/CNPJ: ${formatCpfCnpjPdf(data.cpfCnpj)}`, marginLeft, y); y += lineHeight + sectionGap;

  // OBJETO
  sectionHeader('OBJETO');
  setNormal();
  doc.text(`Marca: ${data.marca}`, marginLeft, y); y += lineHeight;
  doc.text(`Modelo: ${data.modelo}`, marginLeft, y); y += lineHeight;
  doc.text(`Fab/Mod: ${data.anoFabMod}`, marginLeft, y); y += lineHeight;
  doc.text(`Placa: ${data.placa}`, marginLeft, y); y += lineHeight;
  doc.text(`Km: ${formatKmPdf(data.km)}`, marginLeft, y); y += lineHeight;
  if (data.temAcessorios && data.acessoriosDescricao) {
    const acessLines = doc.splitTextToSize(`Acessórios: ${data.acessoriosDescricao}`, contentWidth);
    for (const ln of acessLines) {
      y = lineCheckPageBreak(y, lineHeight);
      doc.text(ln, marginLeft, y);
      y += lineHeight;
    }
  }
  if (venda) {
    doc.text(`Valor do Repasse: ${data.repasseCliente}`, marginLeft, y); y += lineHeight + sectionGap;
  } else {
    doc.text(`Valor de Quitação: ${data.valorQuitacao}`, marginLeft, y); y += lineHeight;
    doc.text(`Abatimentos (Custos+Despesas): ${data.abatimentos}`, marginLeft, y); y += lineHeight;
    doc.text(`Valor de Fechamento: ${data.valorFechamento}`, marginLeft, y); y += lineHeight;
    doc.text(`Repasse ao Cliente: ${data.repasseCliente}`, marginLeft, y); y += lineHeight + sectionGap;
  }

  // OBSERVAÇÕES
  if (data.observacoes) {
    sectionHeader('OBSERVAÇÕES');
    setNormal();
    const obsLines = doc.splitTextToSize(data.observacoes, contentWidth);
    for (const ln of obsLines) {
      y = lineCheckPageBreak(y, lineHeight);
      doc.text(ln, marginLeft, y);
      y += lineHeight;
    }
    y += sectionGap;
  }

  // Dados bancários do vendedor/repassadora (cliente) para o repasse.
  const blocoDadosBancarios = (titulo: string) => {
    const bc = data.bancoCliente;
    const bancoLinhas: string[] = [];
    if (bc) {
      if (bc.banco) bancoLinhas.push(`Banco: ${bc.banco}`);
      const contaParts: string[] = [];
      if (bc.tipoConta) contaParts.push(`Tipo: ${bc.tipoConta}`);
      if (bc.agencia) contaParts.push(`Agência: ${bc.agencia}`);
      if (bc.conta) contaParts.push(`Conta: ${bc.conta}`);
      if (contaParts.length) bancoLinhas.push(contaParts.join('   '));
      if (bc.chavePix) bancoLinhas.push(`Chave PIX: ${bc.chavePix}`);
      if (bc.favorecido) bancoLinhas.push(`Favorecido: ${bc.favorecido}`);
      if (bc.cpfCnpjFavorecido) bancoLinhas.push(`CPF/CNPJ do favorecido: ${bc.cpfCnpjFavorecido}`);
    }
    checkPageBreak(lineHeight * (bancoLinhas.length + 2));
    setBold();
    doc.text(titulo, marginLeft, y);
    y += lineHeight;
    setNormal();
    if (bancoLinhas.length === 0) {
      doc.text('Não informados.', marginLeft, y);
      y += lineHeight;
    } else {
      for (const ln of bancoLinhas) {
        y = lineCheckPageBreak(y, lineHeight);
        doc.text(ln, marginLeft, y);
        y += lineHeight;
      }
    }
    y += sectionGap;
  };

  const paragrafo = (texto: string) => {
    setNormal();
    checkPageBreak(lineHeight);
    y = drawJustifiedText(doc, texto, marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
    y += sectionGap;
  };

  if (repasse) {
    // ===== Contrato de Repasse com Obrigação de Pagamento (moto de repasse) =====
    const rotuloCliente = venda ? 'Recebedora' : 'Repassadora';
    sectionHeader(papelEmpresa);
    paragrafo(`${empresaNome}, pessoa jurídica de direito privado, inscrita no CNPJ: ${cnpj}, com sede em ${enderecoSede}, neste ato representada na forma de seus atos constitutivos.`);

    setNormal();
    doc.text(`${rotuloCliente}:`, marginLeft, y); y += lineHeight;
    paragrafo(`Citada neste documento no campo "${rotuloCliente}", e assina o campo "Assinatura do cliente" ao final deste documento.`);

    paragrafo('Ambas conjuntamente referidas como "Partes", têm justo e contratado o presente Contrato de Repasse com Obrigação de Pagamento, que será regido pelas seguintes cláusulas e condições:');

    const motoDesc = [data.marca, data.modelo].filter(Boolean).join(' ') || '-';
    sectionHeader('CLÁUSULA 1 - OBJETO');
    paragrafo(`1.1. A REPASSADORA se compromete a repassar à RECEBEDORA a motocicleta ${motoDesc}, RENAVAM ${data.renavam || '-'}, PLACA ${data.placa || '-'}, MODELO/ANO ${data.anoFabMod || '-'}.`);

    sectionHeader('CLÁUSULA 2 - OBRIGAÇÃO DE PAGAMENTO');
    paragrafo(`2.1. Como contrapartida ao repasse mencionado na Cláusula 1, a RECEBEDORA se compromete a efetuar o pagamento acordado à REPASSADORA, no valor de ${data.repasseCliente}, nas condições estipuladas na Cláusula 3.`);

    sectionHeader('CLÁUSULA 3 - PRAZOS');
    paragrafo('O valor total do repasse acordado será pago pela RECEBEDORA à REPASSADORA de acordo com a seguinte forma de pagamento e prazo:');
    paragrafo(`3.1. A entrega do bem, repasse, aconteceu em ${data.dataContrato || '-'}.`);
    const formas = (data.formasPagamento || []).filter((f) => Number(f.valor || 0) > 0);
    if (formas.length) {
      paragrafo('3.2. A RECEBEDORA se compromete a efetuar o pagamento do valor total do repasse da seguinte forma:');
      y -= sectionGap;
      for (const f of formas) {
        const linhas = doc.splitTextToSize(`• ${descreverForma(f)}`, contentWidth - 4);
        for (const ln of linhas) {
          y = lineCheckPageBreak(y, lineHeight);
          doc.text(ln, marginLeft + 4, y);
          y += lineHeight;
        }
      }
      y += sectionGap;
    } else {
      paragrafo('3.2. A RECEBEDORA se compromete a efetuar o pagamento do valor total do repasse nas condições comerciais descritas no campo observações deste documento.');
    }
    if (venda) {
      // Venda: a REPASSADORA é a empresa — os dados de pagamento vêm nas formas acima.
      paragrafo('3.3. Os pagamentos serão realizados conforme as formas de pagamento acima, nas contas indicadas pela REPASSADORA. A RECEBEDORA concorda em incluir o número de referência fornecido pela REPASSADORA em cada pagamento para facilitar a identificação.');
    } else {
      paragrafo('3.3. Os pagamentos serão realizados para a conta bancária indicada pela REPASSADORA, abaixo. A RECEBEDORA concorda em incluir o número de referência fornecido pela REPASSADORA em cada pagamento para facilitar a identificação.');
      blocoDadosBancarios('Dados bancários da REPASSADORA:');
    }
    paragrafo('3.4. A REPASSADORA se reserva o direito de suspender temporariamente ou rescindir o repasse em caso de atrasos reiterados nos pagamentos, mediante notificação prévia por escrito à RECEBEDORA.');
    paragrafo('3.5. A RECEBEDORA reconhece que a obrigação de pagamento conforme os termos deste contrato é irrevogável e independente de qualquer eventual contestação ou reclamação que possa surgir em relação ao objeto do repasse.');

    sectionHeader('CLÁUSULA 4 - CONFIDENCIALIDADE');
    paragrafo('4.1. As Partes se comprometem a manter confidenciais todas as informações relacionadas a este contrato, bem como a não divulgar a terceiros quaisquer termos, preços, condições comerciais ou outros detalhes acordados.');

    sectionHeader('CLÁUSULA 5 - VIGÊNCIA E RESCISÃO');
    paragrafo('5.1. Este contrato terá vigência a partir da data de assinatura e permanecerá em vigor até o cumprimento de todas as obrigações estipuladas na Cláusula 3, a menos que seja rescindido por acordo mútuo por escrito.');

    sectionHeader('CLÁUSULA 6 - DISPOSIÇÕES GERAIS');
    paragrafo('6.1. Este contrato substitui todos os entendimentos anteriores entre as Partes e não poderá ser modificado ou alterado, exceto por escrito e assinado por representantes autorizados de ambas as Partes.');
    paragrafo(`6.2. Qualquer disputa decorrente deste contrato será submetida à jurisdição exclusiva dos tribunais competentes de ${cidadeAssinatura}.`);
    setNormal();
    checkPageBreak(lineHeight);
    y = drawJustifiedText(doc, 'E, por estarem assim justas e contratadas, as Partes assinam o presente contrato em igual teor e forma.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  } else {
  // COMPRADOR
  sectionHeader('COMPRADOR');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, `${empresaNome}, pessoa jurídica de direito privado, inscrita no CNPJ: ${cnpj}, com sede em ${enderecoSede}.`, marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  setNormal();
  doc.text('Vendedor:', marginLeft, y); y += lineHeight;
  y = drawJustifiedText(doc, 'Citado neste documento no campo "Vendedor", e assina o campo "Assinatura do cliente" ao final deste documento.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA PRIMEIRA
  sectionHeader('CLÁUSULA PRIMEIRA – DO OBJETO');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Descrito no campo item da proposta comercial o objeto deste contrato.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA SEGUNDA
  sectionHeader('CLÁUSULA SEGUNDA - DO PREÇO E FORMA DE PAGAMENTO');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Descrito no campo condições comerciais, assim como qualquer detalhe complementado no campo observação citada.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  blocoDadosBancarios('Dados bancários do VENDEDOR para repasse:');

  // CLÁUSULA TERCEIRA
  sectionHeader('CLÁUSULA TERCEIRA - DA VISTORIA E AVALIAÇÃO DO VEÍCULO');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'O COMPRADOR declara ter vistoriado e avaliado o estado em que se encontra o veículo ora negociado, estando o mesmo em perfeitas condições de funcionamento e estado de conservação.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA QUARTA
  sectionHeader('CLÁUSULA QUARTA - DA RESPONSABILIDADE CIVIL E CRIMINAL');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'A partir desta data, o COMPRADOR se responsabiliza por quaisquer danos, seja no âmbito civil ou penal, decorrente da utilização do veículo ora adquirido, inclusive multas e pontuações na CNH decorrentes de tais infrações, sejam elas de âmbito Municipal, Estadual e/ou Federal, independente se a notificação chegar após a venda da referida até 01 um ano, bem como fica responsável também, nos mesmos termos acima, até a presente data e hora, por eventual veículo dado na compra do objeto do presente, respondendo ainda o comprador, pela evicção e eventuais vícios redibitórios do mesmo. O VENDEDOR, acaso tenha recebido algum veículo do COMPRADOR, como forma de pagamento do bem objeto do presente, fica responsável, por quaisquer danos, seja no âmbito civil ou penal, decorrente da utilização do veículo ora recebido, inclusive multas e pontuações na CNH decorrentes de tais infrações, sejam elas de âmbito Municipal, estadual e/ou Federal; Deste modo, o presente instrumento é firmado nos termos do artigo 585, II do CPC, razão pela qual é um título executivo extrajudicial, mesmo porque, o "quantum debeatur" depende de simples cálculo aritmético, a partir de dados consignados em documentos comprobatórios do débito (multas de trânsito, IPVA, licenciamento e outros). Parágrafo único - É de responsabilidade do COMPRADOR o pagamento integral dos Impostos sobre a Propriedade de Veículos Automotores (IPVA) do bem referido na cláusula primeira, vincendos.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA QUINTA
  sectionHeader('CLÁUSULA QUINTA – DA GARANTIA');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Para os veículos usados a VENDEDORA fornece a garantia pelo tempo exigido por lei, e somente para os componentes motor e caixa de câmbio, contudo, a mesma estará automaticamente cancelada, no caso de mau uso do veículo em questão, em caso deste último ter suas características originais (as quais são especificadas pelo fabricante do manual do veículo), alteradas, bem como, quando o mesmo for utilizado fora dos padrões e/ou limites de carga e/ou de rotação especificados pelos fabricantes ou ainda, se for utilizado em competições de qualquer espécie ou natureza, além do que, se tiver sua manutenção negligenciada. Todo e qualquer serviço e/ou conserto coberto por esta garantia deverá ser executado por assistência técnica, ou oficina mecânica indicada por esta VENDEDORA e somente após orçamento aprovado pela VENDEDORA; para os veículos novos, isto é, 0KM, a garantia é a de fábrica; ficam de fora da presente garantia, os componentes eletro-eletrônicos e do sistema de arrefecimento do veículo, como, por exemplo:', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Sensores, módulos em geral, centrais, mangueiras, bomba d\'água, fiações, etc. Do mesmo modo, também não são cobertos eventuais vazamentos de óleo advindos de falhas ou danos em juntas, vedações ou retentores, bem como quebras de correntes por falta de lubrificantes ou por uso indevido do veículo, bem como eventuais danos gerados pelo superaquecimento do motor, seja por falha da bomba d\'água, falta de refrigeração ou ainda em decorrência da alteração do tipo de combustível utilizado pelo veículo, além do que, utilização de combustível adulterado. Estão fora da presente garantia, itens de desgaste natural e vida útil pré-determinados, tais como: discos e platô de embreagem, discos, tambores, pastilhas e lonas de freio, cabos de vela, correias em geral, bateria, amortecedores e molas, entre outros, incluindo-se ainda os itens considerados de manutenção normal, como limpeza de bicos injetores, fluídos e óleos em geral. A garantia das peças eventualmente substituídas na vigência deste, finda-se com o término do mesmo. Todo e qualquer custo não relacionado diretamente com a garantia do veículo, tais como despesas com táxi, guincho, alimentação, hospedagem, etc., não é de responsabilidade da VENDEDORA;', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA SEXTA
  sectionHeader('CLÁUSULA SEXTA - DA TRANSFERÊNCIA DO BEM');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'A transferência do bem objeto do presente instrumento para o nome do comprador ou de alguém por ele determinado, só se dará após a total quitação do bem descrito na cláusula primeira deste, sendo que na hipótese de pagamento em cheque(s) ou qualquer outro título de crédito, após a compensação ou quitação do(s) mesmo(s);', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA SÉTIMA
  sectionHeader('CLÁUSULA SÉTIMA DA CLÁUSULA RESOLUTIVA');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'As partes VENDEDOR(A) e COMPRADOR(A), estabelecem desde já, que no caso de não cumprimento do presente, quanto aos pagamentos devidos pelo COMPRADOR ao VENDEDOR, na forma e prazos estabelecidos no bojo deste instrumento particular de contrato, os quais foram avençados de comum acordo entre partes, permitirá ao VENDEDOR, como melhor lhe aprouver, pedir a resolução do contrato ou, se preferir, exigir o cumprimento do mesmo, independentemente de notificação ou interpelação, nos termos do que reza o artigo 475 do Código Civil. Fica desde já avençado entre estas partes, que na hipótese de resolução do contrato, em se tratando de veículo usado, o COMPRADOR deverá pagar ao VENDEDOR, até a devolução do bem objeto deste instrumento, o valor diário pelo uso do veículo, na base de 0,5% (meio por cento) sobre o valor do mesmo, em se tratando de veículo novo (0 km), o COMPRADOR deverá pagar ao VENDEDOR, até a devolução do bem objeto deste instrumento, o valor diário pelo uso do veículo, na base de 0,5% (meio por cento) sobre o valor do bem, mais o valor decorrente da depreciação sofrida pelo veículo em razão de não ser mais o mesmo um bem 0Km, servindo-se para tal verificação (depreciação), a tabela FIPE atualizada;', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA OITAVA
  sectionHeader('CLÁUSULA OITAVA');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Nos termos do que estabelece o artigo 629 do Código Civil, o COMPRADOR assume, de forma gratuita, a condição de depositário do bem objeto do presente, obrigando-se pela guarda e conservação do mesmo, até o integral pagamento do preço.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA NONA
  sectionHeader('CLÁUSULA NONA - DO DIREITO DE IMAGEM');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'O VENDEDOR autoriza o COMPRADOR a utilizar sua imagem para fins publicitários nos canais de divulgação próprio e outros que achar pertinente. Esta autorização se dará por prazo INDETERMINADO.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA DÉCIMA
  sectionHeader('CLÁUSULA DÉCIMA');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'O comprador está totalmente ciente que está adquirindo uma motocicleta semi nova e está de acordo em adquirir a motocicleta com quaisquer detalhes, arranhados e demais avarias estéticas que a moto tenha, mediante avaliação prévia antes da negociação e assinatura deste.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += sectionGap;

  // CLÁUSULA DÉCIMA PRIMEIRA
  sectionHeader('CLÁUSULA DÉCIMA PRIMEIRA - FORO DE ELEIÇÃO');
  setNormal();
  checkPageBreak(lineHeight);
  y = drawJustifiedText(doc, 'Para dirimir quaisquer dúvidas decorrentes do presente, as partes estabelecem desde já, com exclusividade, o foro da Comarca do COMPRADOR, por mais privilegiado que outro possa ser. O VENDEDOR, de livre e espontânea vontade, RENUNCIA ao foro previsto no artigo 101, I do Código de Defesa do Consumidor; E, para produzir seus legais efeitos, firmo o presente termo, na presença de 2 (duas) testemunhas.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  }
  // Signatures - keep entire block together on same page
  const sigBlockHeight = lineHeight * 8;
  checkPageBreak(lineHeight * 4 + sigBlockHeight);
  y += lineHeight * 4;

  const colWidth = contentWidth / 2 - 5;
  const lineLen = 70;

  doc.setLineWidth(0.3);

  // Client (left) and Company (right) side by side
  const sigY = y;
  doc.line(marginLeft, sigY, marginLeft + lineLen, sigY);
  const rightX = marginLeft + colWidth + 10;
  doc.line(rightX, sigY, rightX + lineLen, sigY);

  setNormal();
  doc.text(data.nomeCliente, marginLeft, sigY + lineHeight);
  doc.text(formatCpfCnpjPdf(data.cpfCnpj), marginLeft, sigY + lineHeight * 2);

  doc.text(empresaNome, rightX, sigY + lineHeight);
  doc.text(`CNPJ: ${cnpj}`, rightX, sigY + lineHeight * 2);

  y = sigY + lineHeight * 4;

  // Digital agreement + date
  setNormal();
  y = drawJustifiedText(doc, 'Ao confirmar e assinar este documento por via eletrônica, estamos em acordo de que este será apresentado somente neste formato digital, e que os registros serão mantidos originalmente protegidos e inalteráveis em https://acrobat.adobe.com/link/documents/agreements, após coletadas todas as evidências de assinaturas de todos os envolvidos, o documento poderá ser baixado em formato PDF juntamente com o comprovante de assinatura eletrônica e todas as validações, histórico de assinaturas e o respectivo ID da transação, e uma cópia será mantida inalterada nos respectivos e-mails envolvidos, conforme determina a MP 2.200/01, art. 10º, §2º.', marginLeft, contentWidth, y, lineHeight, lineCheckPageBreak);
  y += lineHeight * 3;

  setBold();
  doc.text(`${cidadeAssinatura}, ${data.dataContrato}`, pageWidth / 2, y, { align: 'center' });
  setNormal();

  const fileName = `${venda ? 'REPASSE_VENDA' : repasse ? 'REPASSE' : 'COMPRA'}_${data.nomeCliente.replace(/\s+/g, '_').toUpperCase()}.pdf`;
  if (modo === 'view') {
    window.open(URL.createObjectURL(doc.output('blob')), '_blank');
  } else {
    doc.save(fileName);
  }
}
