// SVG do gráfico → PNG (resvg em WebAssembly), com as fontes dos sistemas (Inter e Nunito).
import { initWasm, Resvg } from 'npm:@resvg/resvg-wasm@2.6.2';
import { FONTES } from './grafico_fontes.ts';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@resvg/resvg-wasm@2.6.2/index_bg.wasm';
let pronto: Promise<void> | null = null;

const decodificar = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export async function svgParaPng(svg: string): Promise<Uint8Array> {
  pronto ??= initWasm(fetch(WASM_URL)).catch((e) => {
    pronto = null; // tenta de novo na próxima
    // Já inicializado por outra chamada: segue.
    if (!String(e?.message ?? e).includes('Already initialized')) throw e;
  });
  await pronto;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontBuffers: Object.values(FONTES).map(decodificar),
      defaultFontFamily: 'Inter',
      loadSystemFonts: false,
    },
  });
  return resvg.render().asPng();
}
