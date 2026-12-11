// deno-lint-ignore-file no-explicit-any
// Webhook do agente de dados (WhatsApp do número do Cérebro, via uazapi).
// Só responde aos números autorizados (agente_dados_usuarios). Só consulta: ver agente.ts e a
// migration 20261124170000_agente_dados.sql (papel somente leitura no banco). Única gravação: extrato OFX
// enviado pelo usuário, importado na Conciliação do SISFIN com a permissão dele (ver ofx.ts).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type Anthropic from 'npm:@anthropic-ai/sdk@^0.121.0';
import { conversaCom, baixarMidia, transcrever, base64 } from './whatsapp.ts';
import { rodarAgente, PRECO_AUDIO_SEG } from './agente.ts';
import { verificarAlertas } from './alertas.ts';
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';
import { ehOfx, parseOfx, resumoOfx, textoOfx } from './ofx.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const ok = () => new Response('ok');
const MAX_AUDIO_SEG = 120;
const MAX_TEXTO_ENTRADA = 4000;
const MAX_ARQUIVO_BYTES = 10 * 1024 * 1024;
const HISTORICO_MSGS = 12;
const HISTORICO_HORAS = 6;
// Mensagens seguidas são respondidas de uma vez (pedido do usuário, 2026-11-30): cada mensagem
// espera esta janela; se outra chegar nesse meio-tempo, a mais recente responde por todas.
const JANELA_AGRUPAR_MS = 10_000;

/** DDD + 8 últimos dígitos (mesma chave do robô de NPS: com ou sem o 9). */
function chaveDoJid(jid: unknown): string | null {
  const d = String(jid ?? '').split('@')[0].replace(/\D/g, '');
  if (d.length < 10) return null;
  const sem55 = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d;
  return sem55.slice(0, 2) + sem55.slice(-8);
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('AGENTE_WEBHOOK_SECRET');
  const url = new URL(req.url);
  const chaveRecebida = url.searchParams.get('key') ?? req.headers.get('x-agente-secret');
  if (!secret || chaveRecebida !== secret) return new Response('não autorizado', { status: 401 });

  // Verificação diária (cron): custo do mês e tamanho do banco.
  if (url.searchParams.get('acao') === 'alertas') {
    const dbAlertas = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    try {
      await verificarAlertas(dbAlertas, { banco: true });
      return new Response('ok');
    } catch (e) {
      console.error('alertas', e);
      return new Response(String(e), { status: 500 });
    }
  }

  const body = await req.json().catch(() => null);
  if (!body || body.EventType !== 'messages') return ok();
  const m = body.message ?? body.data?.message ?? null;
  if (!m || m.fromMe || m.wasSentByApi || m.isGroup || String(m.chatid ?? '').includes('@g.us')) return ok();

  const chave = chaveDoJid(m.sender_pn) ?? chaveDoJid(m.chatid) ?? chaveDoJid(m.sender);
  if (!chave) return ok();

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: usuario } = await db.from('agente_dados_usuarios').select('*').eq('chave_telefone', chave).eq('ativo', true).maybeSingle();
  // Número não autorizado: silêncio total (nem confirma que o agente existe).
  if (!usuario) return ok();

  const msgId: string | null = m.messageid ?? m.id ?? null;
  const tipo = String(m.messageType ?? '');
  if (/sticker|reaction|poll|location|contact/i.test(tipo)) return ok();

  // Registro já na chegada; mensagem repetida (reenvio do webhook) para aqui.
  const { data: log, error: dup } = await db.from('agente_dados_log')
    .insert({ msg_id: msgId, chave_telefone: chave, nome: usuario.nome, tipo_entrada: tipo || 'texto', estado: 'pendente' })
    .select('id').single();
  if (dup || !log) return ok();

  const trabalho = (async () => {
    const conversa = conversaCom(usuario.telefone);
    const inicio = Date.now();
    let pergunta = '';
    let audioSeg = 0;
    let loteIds: number[] = [log.id];
    // Mensagem que não vira pergunta (áudio longo, formato não suportado...): sai da fila.
    const descartar = async () => {
      await db.from('agente_dados_log').update({ estado: 'descartada' }).eq('id', log.id);
    };
    try {
      // ---------- entrada: texto, botão, áudio, imagem, documento
      const entrada: Anthropic.ContentBlockParam[] = [];
      let textoMsg = typeof m.text === 'string' ? m.text.trim() : '';
      const conteudo = typeof m.content === 'object' && m.content ? m.content : {};
      // Toque num botão (ButtonsResponseMessage / TemplateButtonReplyMessage): o texto nem sempre vem
      // em m.text — pega o rótulo exibido ou o id do botão ("op1".."op3", ver whatsapp.ts) e traduz o
      // id para a opção da última mensagem com botões que o agente enviou.
      if (!textoMsg) {
        const escolhido = String(
          conteudo.selectedDisplayText ?? conteudo.SelectedDisplayText ?? conteudo.selectedButtonId ?? conteudo.selectedID
            ?? conteudo.selectedId ?? m.buttonOrListid ?? '',
        ).trim();
        const op = /^op(\d)$/i.exec(escolhido);
        if (op) {
          const { data: ult } = await db.from('agente_dados_mensagens').select('conteudo')
            .eq('chave_telefone', chave).eq('papel', 'assistant').order('id', { ascending: false }).limit(1).maybeSingle();
          const botoes = /\[botões: ([^\]]+)\]/.exec(String((ult?.conteudo as any)?.texto ?? ''));
          textoMsg = botoes?.[1].split(' | ')[Number(op[1]) - 1]?.trim() ?? '';
        } else {
          textoMsg = escolhido;
        }
      }
      if (/audio|ptt/i.test(tipo)) {
        const seg = Number(conteudo.seconds ?? conteudo.duration ?? 0);
        if (seg > MAX_AUDIO_SEG) {
          await conversa.texto('Para áudios, o limite é de 2 minutos. Poderia enviar um áudio mais curto ou escrever a pergunta?');
          await db.from('agente_dados_log').update({ pergunta: `[áudio de ${seg}s]`, erro: 'áudio acima de 2 min' }).eq('id', log.id);
          await descartar(); return;
        }
        audioSeg = seg;
        const t = msgId ? await transcrever(msgId) : null;
        if (!t) { await conversa.texto('Não consegui entender o áudio. Poderia repetir ou escrever a pergunta?'); await descartar(); return; }
        pergunta = `[áudio] ${t}`;
        entrada.push({ type: 'text', text: t.slice(0, MAX_TEXTO_ENTRADA) });
      } else if (/image/i.test(tipo) && msgId) {
        const { bytes, mimetype } = await baixarMidia(msgId);
        if (bytes.length > MAX_ARQUIVO_BYTES) { await conversa.texto('A imagem é grande demais para análise (limite de 10 MB).'); await descartar(); return; }
        const tipoImg = /png|gif|webp/.test(mimetype) ? mimetype : 'image/jpeg';
        entrada.push({ type: 'image', source: { type: 'base64', media_type: tipoImg as any, data: base64(bytes) } });
        pergunta = `[imagem] ${textoMsg}`;
        entrada.push({ type: 'text', text: textoMsg ? textoMsg.slice(0, MAX_TEXTO_ENTRADA) : '(imagem enviada sem pergunta)' });
      } else if (/document/i.test(tipo) && msgId) {
        const { bytes, mimetype } = await baixarMidia(msgId);
        const nomeArq = String(conteudo.fileName ?? conteudo.title ?? 'documento');
        pergunta = `[documento: ${nomeArq}] ${textoMsg}`;
        if (bytes.length > MAX_ARQUIVO_BYTES) { await conversa.texto('O documento é grande demais para análise (limite de 10 MB).'); await descartar(); return; }
        if (ehOfx(nomeArq, mimetype, bytes)) {
          // Extrato OFX: o arquivo fica guardado (agente_dados_ofx) e o modelo recebe só o resumo e o id, para
          // importar com a ferramenta importar_ofx (os lançamentos podem ser milhares).
          const texto = textoOfx(bytes);
          let resumo;
          try { resumo = resumoOfx(parseOfx(texto)); } catch {
            await conversa.texto('Não consegui ler esse arquivo OFX. Poderia exportar o extrato de novo no internet banking e reenviar?');
            await descartar(); return;
          }
          const { data: arq, error: erroArq } = await db.from('agente_dados_ofx')
            .insert({ chave_telefone: chave, nome_arquivo: nomeArq.slice(0, 200), conteudo: texto }).select('id').single();
          if (erroArq || !arq) throw new Error(`agente_dados_ofx: ${erroArq?.message ?? 'sem id'}`);
          pergunta = `[extrato OFX id=${arq.id}: ${nomeArq}] ${textoMsg}`; // no histórico: dá para importar numa mensagem seguinte
          entrada.push({ type: 'text', text: `<arquivo_ofx id="${arq.id}" nome="${nomeArq.replace(/"/g, '')}">\n${JSON.stringify(resumo)}\n</arquivo_ofx>` });
        } else if (/pdf/i.test(mimetype) || /\.pdf$/i.test(nomeArq)) {
          // 1º: texto do próprio PDF (sem IA). Só se não houver texto (escaneado), vai como documento para a IA.
          let textoPdf = '';
          try {
            const pdf = await getDocumentProxy(bytes);
            const { text } = await extractText(pdf, { mergePages: true });
            textoPdf = String(text ?? '').trim();
          } catch { /* PDF sem camada de texto ou protegido */ }
          if (textoPdf.length > 200) {
            entrada.push({ type: 'text', text: `<documento nome="${nomeArq.replace(/"/g, '')}">\n${textoPdf.slice(0, 60_000)}\n</documento>` });
          } else {
            entrada.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64(bytes) } });
          }
        } else if (/text|csv/i.test(mimetype)) {
          entrada.push({ type: 'text', text: `<documento nome="${nomeArq.replace(/"/g, '')}">\n${new TextDecoder().decode(bytes).slice(0, 60_000)}\n</documento>` });
        } else {
          await conversa.texto('No momento consigo analisar documentos em PDF, imagens, textos e extratos OFX. Poderia enviar nesse formato?');
          await descartar(); return;
        }
        entrada.push({ type: 'text', text: textoMsg ? textoMsg.slice(0, MAX_TEXTO_ENTRADA) : '(documento enviado sem pergunta)' });
      } else if (textoMsg) {
        pergunta = textoMsg;
        entrada.push({ type: 'text', text: textoMsg.slice(0, MAX_TEXTO_ENTRADA) });
      } else {
        await descartar(); return;
      }

      // ---------- agrupamento: grava a entrada preparada, espera a janela e só a mensagem mais
      // recente responde, juntando todas as pendentes deste usuário (na ordem em que chegaram).
      await db.from('agente_dados_log').update({ entrada, pergunta: pergunta.slice(0, 4000), audio_segundos: audioSeg || null }).eq('id', log.id);
      await conversa.digitando();
      await new Promise((res) => setTimeout(res, JANELA_AGRUPAR_MS));
      const recente = new Date(Date.now() - 5 * 60_000).toISOString();
      const { data: maisNova } = await db.from('agente_dados_log').select('id')
        .eq('chave_telefone', chave).eq('estado', 'pendente').gt('id', log.id).gte('created_at', recente).limit(1);
      if (maisNova?.length) return; // a mais nova responde por esta também
      // Reivindica o lote (update condicional: duas execuções não pegam a mesma mensagem).
      const { data: lote } = await db.from('agente_dados_log')
        .update({ estado: 'processando' })
        .eq('chave_telefone', chave).eq('estado', 'pendente').lte('id', log.id).not('entrada', 'is', null)
        .select('id, pergunta, entrada, audio_segundos');
      const itens = ((lote ?? []) as Array<{ id: number; pergunta: string | null; entrada: Anthropic.ContentBlockParam[] | null; audio_segundos: number | null }>)
        .sort((a, b) => a.id - b.id);
      if (!itens.some((i) => i.id === log.id)) return; // outra execução já respondeu por esta
      loteIds = itens.map((i) => i.id);
      if (itens.length > 1) {
        entrada.splice(0, entrada.length, ...itens.flatMap((i) => i.entrada ?? []));
        pergunta = itens.map((i) => i.pergunta ?? '').filter(Boolean).join('\n');
        audioSeg = itens.reduce((s, i) => s + (i.audio_segundos ?? 0), 0);
      }

      // ---------- histórico curto (só texto das últimas trocas)
      const desde = new Date(Date.now() - HISTORICO_HORAS * 3600_000).toISOString();
      const { data: hist } = await db.from('agente_dados_mensagens').select('papel, conteudo')
        .eq('chave_telefone', chave).gte('created_at', desde).order('id', { ascending: false }).limit(HISTORICO_MSGS);
      const historico: Anthropic.MessageParam[] = [];
      for (const h of (hist ?? []).reverse()) {
        let texto = String((h.conteudo as any)?.texto ?? '').trim();
        if (!texto) continue;
        const usadas = (h.conteudo as any)?.consultas as { objetivo: string; sql: string; linhas?: number }[] | undefined;
        if (usadas?.length) {
          texto += `\n[consultas internas que usei nesta resposta (reaproveite; nunca mostre ao usuário):\n${
            usadas.map((c) => `- ${c.objetivo} (${c.linhas ?? '?'} linhas): ${c.sql}`).join('\n')}]`;
        }
        const papel = h.papel as 'user' | 'assistant';
        // Mantém a alternância user/assistant exigida pela API.
        if (historico.length && historico[historico.length - 1].role === papel) {
          (historico[historico.length - 1] as any).content += `\n${texto}`;
        } else {
          historico.push({ role: papel, content: texto });
        }
      }
      while (historico.length && historico[0].role !== 'user') historico.shift();
      if (historico.length && historico[historico.length - 1].role === 'user') historico.pop();

      await conversa.digitando();
      const r = await rodarAgente({
        db, conversa, nome: usuario.nome, rh: !!usuario.rh, chave, historico, entrada,
        sistemas: usuario.sistemas ?? null, hcmSoDepartamentos: !!usuario.hcm_so_departamentos, perfil: usuario.perfil ?? null,
        userRolesId: usuario.user_roles_id ?? null,
      });

      await db.from('agente_dados_mensagens').insert([
        { chave_telefone: chave, papel: 'user', conteudo: { texto: pergunta.slice(0, 4000) } },
        {
          chave_telefone: chave, papel: 'assistant',
          conteudo: {
            texto: (r.respostaFinal || (r.arquivos.length ? `[arquivo enviado: ${r.arquivos.map((a) => a.titulo).join(', ')}]` : '')).slice(0, 4000)
              // Conteúdo do manual gerado: o agente consegue ajustar depois sem refazer do zero.
              + (r.manual ? `\n[manual enviado; conteúdo usado: ${JSON.stringify(r.manual).slice(0, 30_000)}]` : ''),
            // Consultas que deram certo: a próxima pergunta continua daqui, sem redescobrir o banco.
            consultas: r.consultas.filter((c) => !c.erro).slice(-8)
              .map((c) => ({ objetivo: c.objetivo ?? '', sql: c.sql.slice(0, 1500), linhas: c.linhas })),
          },
        },
      ]);
      await db.from('agente_dados_log').update({
        pergunta: pergunta.slice(0, 4000),
        resposta: r.respostaFinal.slice(0, 8000),
        consultas: r.consultas,
        arquivos: r.arquivos,
        tokens_entrada: r.tokensEntrada,
        tokens_saida: r.tokensSaida,
        tokens_cache_leitura: r.tokensCacheLeitura,
        tokens_cache_escrita: r.tokensCacheEscrita,
        audio_segundos: audioSeg || null,
        custo_usd: Math.round((r.custoUsd + audioSeg * PRECO_AUDIO_SEG) * 1e6) / 1e6,
        duracao_ms: Date.now() - inicio,
        estado: 'processada',
        entrada: null,
      }).eq('id', log.id);
      const agrupadas = loteIds.filter((id) => id !== log.id);
      if (agrupadas.length) {
        await db.from('agente_dados_log').update({ estado: 'agrupada', agrupada_em: log.id, entrada: null }).in('id', agrupadas);
      }
      // Depois de cada pergunta: avisa se o consumo do mês passou de mais um degrau (US$ 10, 20...).
      try { await verificarAlertas(db); } catch (e) { console.error('alertas', e); }
    } catch (e) {
      console.error('agente-dados', e);
      await db.from('agente_dados_log').update({ pergunta: pergunta.slice(0, 4000), erro: String(e).slice(0, 1000), duracao_ms: Date.now() - inicio, estado: 'erro', entrada: null }).eq('id', log.id);
      const outras = loteIds.filter((id) => id !== log.id);
      if (outras.length) await db.from('agente_dados_log').update({ estado: 'erro', agrupada_em: log.id, entrada: null }).in('id', outras);
      try { await conversa.texto('Tive uma instabilidade ao processar sua solicitação. Poderia tentar novamente em instantes?'); } catch { /* sem envio */ }
    }
  })();
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime) EdgeRuntime.waitUntil(trabalho);
  else await trabalho;
  return ok();
});
