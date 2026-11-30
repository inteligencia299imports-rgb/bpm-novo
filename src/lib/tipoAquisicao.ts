/**
 * Helpers for tipo_aquisicao classification.
 * repasse behaves like própria for all workflow purposes.
 * 'convertida' = moto que entrou como consignação e passou a ser estoque
 * próprio por compra direta — pela conversão manual da avaliação ("converter
 * para própria") ou pela compra da transferência de moto consignada.
 * Pedido do usuário, 2026-10-08: tem o MESMO comportamento de 'propria' em
 * tudo (fluxo de compra, pós-compra, estoque, taxa fixa, relatórios). A
 * conversão pela Intermediação (devolução simbólica + compra de mercadoria
 * recebida em consignação) continua 'consignada' (venda com CFOP 5115).
 */

/** Returns true if the tipo behaves like 'própria' (própria, repasse, convertida) */
export const isTipoPropria = (tipo: string | null | undefined): boolean =>
  !!tipo && ['propria', 'repasse', 'convertida'].includes(tipo);

/** Returns true if the tipo is 'consignada' */
export const isTipoConsignada = (tipo: string | null | undefined): boolean =>
  tipo === 'consignada';

/** All tipo_aquisicao values that behave like própria (for DB queries) */
export const TIPOS_PROPRIA = ['propria', 'repasse', 'convertida'];

/** All tipo_aquisicao values for NPS/listing queries */
export const TODOS_TIPOS_AQUISICAO = ['propria', 'consignada', 'repasse', 'convertida'];

/**
 * Empresas que só operam venda de moto nova (ex.: Ducati/FAG): não fazem compra
 * direta nem consignação de moto seminova.
 */
export const EMPRESAS_SO_MOTO_NOVA = new Set<string>([
  '30496c3b-721f-4795-98fd-2785d3821f3b', // FAG
]);

/** Empresa pode comprar moto seminova diretamente (interesse 'vender'). */
export const empresaCompraDireta = (empresaId?: string | null): boolean =>
  !empresaId || !EMPRESAS_SO_MOTO_NOVA.has(empresaId);

/** Empresa pode receber moto em consignação. */
export const empresaConsignaMoto = (empresaId?: string | null): boolean =>
  !empresaId || !EMPRESAS_SO_MOTO_NOVA.has(empresaId);

/**
 * Tipo exibido para uma moto do estoque (seminova ou 0km já mapeada por
 * mapEstoqueMoto/mapEstoqueMotoNova). Test-Ride aparece como tal nos dois casos:
 * 0km com estoque_motos_novas.tipo = 'test_ride' e seminova com
 * avaliacoes.tipo_aquisicao = 'test-ride'.
 */
export const tipoExibicaoEstoque = (m: { tipo?: string | null; tipo_unidade?: string | null; tipo_aquisicao?: string | null }): string | null => {
  if (m.tipo === '0km') return m.tipo_unidade === 'test_ride' ? 'test_ride' : '0km';
  if (m.tipo_aquisicao === 'test-ride' || m.tipo_aquisicao === 'test_ride') return 'test_ride';
  return m.tipo_aquisicao || m.tipo || null;
};

/** Label for display */
export const getTipoAquisicaoLabel = (tipo: string | null | undefined): string | null => {
  if (!tipo) return null;
  switch (tipo) {
    case 'propria': return 'Própria';
    case 'consignada': return 'Consignada';
    case 'convertida': return 'Convertida';
    case 'repasse': return 'Repasse';
    case '0km': return '0KM';
    case 'test_ride': return 'Test-Ride';
    default: return tipo;
  }
};

/** Badge color class for tipo_aquisicao. A tag nunca quebra linha ("Test-Ride"
 * quebrava no hífen em colunas estreitas — pedido do usuário, 2026-11-30). */
export const getTipoAquisicaoBadgeClass = (tipo: string | null | undefined): string => {
  if (!tipo) return 'whitespace-nowrap';
  return `${corTipoAquisicao(tipo)} whitespace-nowrap`;
};

const corTipoAquisicao = (tipo: string): string => {
  switch (tipo) {
    case 'consignada': return 'border-purple-500 text-purple-600';
    case 'convertida': return 'border-blue-800 text-blue-800';
    case 'repasse': return 'border-gray-500 text-gray-600';
    case 'ducati': return 'border-red-500 text-red-600';
    case '0km': return 'border-primary text-primary';
    case 'test_ride':
    case 'test-ride': return 'border-orange-500 text-orange-600';
    default: return 'border-green-500 text-green-600'; // propria
  }
};
