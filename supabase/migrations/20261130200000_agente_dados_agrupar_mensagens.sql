-- Agente de dados: mensagens seguidas do usuário são respondidas de uma vez (2026-11-30).
-- Cada mensagem prepara a entrada (texto, áudio transcrito, imagem, documento) e espera uma
-- janela curta; a mais recente da janela responde por todas. estado:
--   pendente   = preparada (entrada gravada) ou em preparo, aguardando a janela
--   processando = em resposta (lote reivindicado)
--   processada = respondida (é a linha da resposta: custo, tokens, resposta)
--   agrupada   = respondida junto com outra (agrupada_em = id da linha da resposta)
--   descartada = não gerou pergunta (áudio longo, formato não suportado...)
--   erro       = falhou
-- Linhas antigas ficam 'processada'.

alter table public.agente_dados_log
  add column if not exists estado text not null default 'processada',
  add column if not exists entrada jsonb,
  add column if not exists agrupada_em bigint;

create index if not exists agente_dados_log_pendentes_idx
  on public.agente_dados_log (chave_telefone, id) where estado = 'pendente';
