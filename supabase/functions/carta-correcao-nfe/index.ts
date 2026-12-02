// deno-lint-ignore-file no-explicit-any
// Carta de Correção Eletrônica (CC-e) de uma NF-e já autorizada, via Focus NFe.
// POST { nfe_id, correcao } — correcao: 15 a 1000 caracteres (regra da SEFAZ).
// Focus: POST /v2/nfe/{ref}/carta_correcao  { "correcao": "..." }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const BPM_PROJETO_ID = 'd007a2c2-7576-4a60-ba1b-c506a9c4fcac';
const MAX_CARTAS_POR_NFE = 20; // limite da SEFAZ (nSeqEvento 1..20)

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const baseUrl = (amb: string) => (amb === 'producao' ? 'https://api.focusnfe.com.br' : 'https://homologacao.focusnfe.com.br');

function msgErro(b: Record<string, unknown>): string {
  const sefaz = b.mensagem_sefaz;
  if (typeof sefaz === 'string' && sefaz) return (b.status_sefaz ? `[${b.status_sefaz}] ` : '') + sefaz;
  const erros = b.erros;
  const det = Array.isArray(erros)
    ? erros.map((e: any) => (typeof e === 'string' ? e : [e?.campo, e?.mensagem].filter(Boolean).join(': '))).filter(Boolean).join(' | ')
    : '';
  const m = typeof b.mensagem === 'string' ? b.mensagem : '';
  if (m && det) return `${m}: ${det}`;
  return m || det || (typeof b.raw === 'string' ? b.raw.slice(0, 500) : '') || 'Falha desconhecida ao enviar a carta de correção.';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Missing authorization header' }, 401);

  const admin: any = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user: caller }, error: authError } = await asUser.auth.getUser();
  if (authError || !caller) return json({ error: 'Unauthorized' }, 401);

  const { data: roleData } = await admin.from('user_roles').select('nome')
    .eq('user_id', caller.id).eq('projeto_id', BPM_PROJETO_ID).eq('ativo', true).maybeSingle();
  if (!roleData) return json({ error: 'Forbidden: usuário sem acesso a este sistema' }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Corpo da requisição inválido (JSON esperado)' }, 400); }

  const nfeId = typeof body.nfe_id === 'string' ? body.nfe_id : '';
  const correcao = String(body.correcao ?? '').trim();
  if (!nfeId) return json({ error: 'nfe_id é obrigatório' }, 400);
  if (correcao.length < 15 || correcao.length > 1000) {
    return json({ error: 'O texto da correção deve ter de 15 a 1000 caracteres.' }, 400);
  }

  const { data: nfe } = await admin.from('nfe_entradas')
    .select('id, status, ambiente, empresa_id, ref_externa, numero').eq('id', nfeId).maybeSingle();
  if (!nfe) return json({ error: 'NF-e não encontrada.' }, 404);
  if (nfe.status !== 'processada') return json({ error: 'Só é possível corrigir uma NF-e autorizada.' }, 409);
  if (!nfe.ref_externa) return json({ error: 'NF-e sem referência na Focus (emitida fora do sistema).' }, 409);

  const ambiente = nfe.ambiente === 'producao' ? 'producao' : 'homologacao';
  const { data: cfg } = await admin.from('empresas_focus_config')
    .select('token_homologacao, token_producao').eq('empresa_id', nfe.empresa_id).maybeSingle();
  const token = ambiente === 'producao' ? cfg?.token_producao : cfg?.token_homologacao;
  if (!token) return json({ error: 'Empresa sem token da Focus para este ambiente.' }, 409);

  const { count } = await admin.from('nfe_cartas_correcao').select('id', { count: 'exact', head: true })
    .eq('nfe_entrada_id', nfeId).eq('status', 'autorizado');
  if ((count ?? 0) >= MAX_CARTAS_POR_NFE) {
    return json({ error: `Limite de ${MAX_CARTAS_POR_NFE} cartas de correção por NF-e atingido.` }, 409);
  }

  const base = baseUrl(ambiente);
  const res = await fetch(`${base}/v2/nfe/${encodeURIComponent(nfe.ref_externa)}/carta_correcao`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${token}:`), 'Content-Type': 'application/json' },
    body: JSON.stringify({ correcao }),
  });
  const text = await res.text();
  let b: Record<string, unknown> = {};
  try { b = text ? JSON.parse(text) : {}; } catch { b = { raw: text }; }
  console.log('carta_correcao', ambiente, nfe.ref_externa, '->', res.status, JSON.stringify(b).slice(0, 600));

  const autorizada = res.status >= 200 && res.status < 300 && (b.status === 'autorizado' || b.numero_carta_correcao != null);
  if (!autorizada) return json({ error: msgErro(b), status: res.status }, 422);

  const abs = (p: unknown) => (typeof p === 'string' && p ? (p.startsWith('http') ? p : `${base}${p}`) : null);
  const { data: carta, error: insErr } = await admin.from('nfe_cartas_correcao').insert({
    nfe_entrada_id: nfeId,
    numero: b.numero_carta_correcao != null ? Number(b.numero_carta_correcao) : null,
    texto: correcao,
    status: 'autorizado',
    mensagem_sefaz: typeof b.mensagem_sefaz === 'string' ? b.mensagem_sefaz : null,
    caminho_pdf: abs(b.caminho_pdf_carta_correcao),
    caminho_xml: abs(b.caminho_xml_carta_correcao),
    created_by: caller.id,
    created_by_name: roleData.nome ?? null,
  }).select('*').single();
  if (insErr) {
    return json({ error: `Carta autorizada na SEFAZ, mas falhou ao gravar no sistema: ${insErr.message}`, carta_autorizada: b }, 500);
  }
  return json({ ok: true, carta }, 200);
});
