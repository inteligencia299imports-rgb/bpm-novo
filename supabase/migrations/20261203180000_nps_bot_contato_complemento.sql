-- Robô de NPS: telefones (WhatsApp) de atendimento por loja e mensagens depois do fechamento.
--
-- Quando o cliente pede algo que precisa de atendimento (agendar, resolver um problema, negociar...),
-- o robô não grava isso como feedback: indica o telefone da loja. Na oficina de Brasília o número
-- depende da moto (Ducati ou multimarcas).

alter table public.nps_bot_lojas
  add column if not exists contato text,
  add column if not exists contato_oficina text,
  add column if not exists contato_oficina_ducati text;

comment on column public.nps_bot_lojas.contato is 'Telefone/WhatsApp de atendimento da loja (vendas), indicado pelo robô quando o cliente precisa de atendimento.';
comment on column public.nps_bot_lojas.contato_oficina is 'Telefone/WhatsApp da oficina multimarcas (itens da oficina de motos que não são Ducati).';
comment on column public.nps_bot_lojas.contato_oficina_ducati is 'Telefone/WhatsApp da oficina Ducati.';

update public.nps_bot_lojas set contato = '(61) 3020-1545', contato_oficina = '(61) 98595-2640', contato_oficina_ducati = '(61) 99109-3868' where loja = 'Ducati BSB';
update public.nps_bot_lojas set contato = '(48) 2500-0654' where loja in ('Ducati FLN', '299f');
update public.nps_bot_lojas set contato = '(51) 99252-8658' where loja in ('Ducati POA', '299p');
update public.nps_bot_lojas set contato = '(61) 3710-5687' where loja in ('299i', '299s', 'Aventura');

-- Atendente respondeu pelo próprio WhatsApp depois da pesquisa: o robô para de tratar as mensagens
-- seguintes dessa conversa (não fala por cima do atendimento humano).
alter table public.nps_bot_conversas add column if not exists humano_at timestamptz;
comment on column public.nps_bot_conversas.humano_at is 'Quando um atendente escreveu ao cliente pelo WhatsApp (fora do robô); depois disso o robô não responde complementos.';
