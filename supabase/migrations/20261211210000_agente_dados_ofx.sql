-- Agente de dados (Cérebro): extratos OFX recebidos pelo WhatsApp, para a ferramenta importar_ofx gravar na
-- Conciliação do SISFIN (extrato_lancamentos). O modelo recebe só o resumo e o id; o arquivo fica aqui.
-- A permissão é conferida na function (login vinculado em agente_dados_usuarios.user_roles_id, master ou gerente
-- com a aba Conciliação no SISFIN). Só a service role acessa (RLS sem políticas).
create table if not exists public.agente_dados_ofx (
  id bigint generated always as identity primary key,
  chave_telefone text not null,
  nome_arquivo text,
  conteudo text not null,
  created_at timestamptz not null default now(),
  importado_em timestamptz,
  conta_bancaria_id uuid references public.contas_bancarias(id) on delete set null,
  resultado jsonb
);
create index if not exists agente_dados_ofx_tel on public.agente_dados_ofx (chave_telefone, id desc);
alter table public.agente_dados_ofx enable row level security;
revoke all on public.agente_dados_ofx from anon, authenticated;
-- Extrato bruto não entra nas consultas do agente (papéis somente leitura).
revoke all on public.agente_dados_ofx from agente_leitura, agente_rh;
