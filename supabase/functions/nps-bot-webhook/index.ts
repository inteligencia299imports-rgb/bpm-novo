// deno-lint-ignore-file no-explicit-any
// Robô de NPS — webhook da uazapi (evento "messages").
// URL: <SUPABASE_URL>/functions/v1/nps-bot-webhook?key=<NPS_BOT_SECRET>&inst=<id do número>
// (um webhook por número; sem `inst`, é o número 'comunicacao').
// Só trata mensagens de clientes com pesquisa aberta ou encerrada há menos de JANELA_COMPLEMENTO_H horas
// (complemento); o resto é ignorado
// (o WhatsApp segue funcionando normalmente para o atendimento humano).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { type Entrada, JANELA_COMPLEMENTO_H, processarComplemento, processarMensagem } from '../_shared/nps-bot/conversa.ts';
import { pausarPorQueda } from '../_shared/nps-bot/pausa.ts';
import { cliente, INSTANCIA_PADRAO } from '../_shared/nps-bot/uazapi.ts';

const ok = () => new Response('ok', { status: 200 });

/** DDD + 8 últimos dígitos — casa o JID com ou sem o 9. */
function chaveDoJid(jid: string | null | undefined): string | null {
  const d = String(jid ?? '').split('@')[0].replace(/\D/g, '');
  if (!d.startsWith('55') || d.length < 12) return null;
  return d.slice(2, 4) + d.slice(-8);
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('NPS_BOT_SECRET');
  const url = new URL(req.url);
  if (!secret || url.searchParams.get('key') !== secret) return new Response('não autorizado', { status: 401 });

  const inst = url.searchParams.get('inst') || INSTANCIA_PADRAO;
  const body = await req.json().catch(() => null);
  if (body?.EventType === 'connection') {
    // Mudou a conexão do WhatsApp: se caiu/foi bloqueado, pausa os envios e avisa na hora.
    const st = await cliente(inst).whatsappConectado();
    if (!st.conectado && !st.incerto) {
      const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
      await pausarPorQueda(db, inst, st.detalhe);
    }
    return ok();
  }
  if (!body || body.EventType !== 'messages') return ok();
  const m = body.message ?? body.data?.message ?? null;
  if (!m || m.wasSentByApi || m.isGroup) return ok();
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const desde = new Date(Date.now() - JANELA_COMPLEMENTO_H * 3600_000).toISOString();

  // Mensagem do próprio número que não saiu pela API = um atendente escrevendo pelo WhatsApp:
  // a partir daí o robô não responde mais complementos dessa conversa.
  if (m.fromMe) {
    const alvo = chaveDoJid(m.chatid);
    if (alvo) {
      await db.from('nps_bot_conversas').update({ humano_at: new Date().toISOString() })
        .eq('chave_telefone', alvo).eq('instancia', inst).is('humano_at', null).gte('ultima_interacao_at', desde);
    }
    return ok();
  }

  const chave = chaveDoJid(m.sender_pn) ?? chaveDoJid(m.chatid) ?? chaveDoJid(m.sender);
  if (!chave) return ok();

  let complemento = false;
  let { data: conversa } = await db.from('nps_bot_conversas').select('*')
    .eq('chave_telefone', chave).eq('instancia', inst).in('status', ['enviada', 'em_andamento'])
    .order('enviada_at', { ascending: false }).limit(1).maybeSingle();
  if (!conversa) {
    // Pesquisa já encerrada há pouco: o que o cliente mandar depois é complemento.
    ({ data: conversa } = await db.from('nps_bot_conversas').select('*')
      .eq('chave_telefone', chave).eq('instancia', inst).eq('status', 'concluida')
      .is('humano_at', null).gte('concluida_at', desde)
      .order('concluida_at', { ascending: false }).limit(1).maybeSingle());
    if (!conversa) return ok();
    complemento = true;
  }

  const tipo = String(m.messageType ?? '');
  const entrada: Entrada = {
    messageId: m.messageid ?? m.id ?? null,
    botaoId: m.buttonOrListid || null,
    texto: typeof m.text === 'string' && m.text.trim() ? m.text : null,
    audio: /audio|ptt/i.test(tipo),
    tipo,
  };
  // Figurinha, reação, imagem sem legenda etc.: ignora (não responde nem conta como resposta).
  if (/sticker|reaction/i.test(tipo) || (!entrada.botaoId && !entrada.texto && !entrada.audio)) return ok();
  // Depois do fechamento, toque em botão antigo não é complemento.
  if (complemento && entrada.botaoId) return ok();

  // Registra a mensagem; se já foi processada (reenvio do webhook), para aqui.
  const { error: dup } = await db.from('nps_bot_mensagens').insert({
    conversa_id: conversa.id, direcao: 'recebida', message_id: entrada.messageId, tipo,
    conteudo: entrada.botaoId ? `[${entrada.botaoId}] ${entrada.texto ?? ''}` : (entrada.texto ?? (entrada.audio ? '[áudio]' : `[${tipo}]`)),
  });
  if (dup) return ok();

  // Processa em segundo plano: no texto livre (motivo/comentário) o robô espera o cliente
  // terminar de mandar as mensagens antes de seguir, e a uazapi não pode ficar esperando.
  const trabalho = (async () => {
    try {
      if (complemento) await processarComplemento(db, conversa, entrada);
      else await processarMensagem(db, conversa, entrada);
    } catch (e) {
      console.error('nps-bot-webhook', e);
      await db.from('nps_bot_conversas').update({ erro: String(e).slice(0, 500) }).eq('id', conversa.id);
    }
  })();
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(trabalho);
  else await trabalho;
  return ok();
});

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
