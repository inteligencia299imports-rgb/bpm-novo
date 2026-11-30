-- Reverte 20261130150000_pj_nome_maiusculo.sql: tira o gatilho de maiúsculas.
-- (Os nomes já convertidos para maiúsculas continuam assim.)
-- (Arquivo de reversão manual: não roda sozinho com as migrations.)

drop trigger if exists trg_clientes_fornecedores_pj_maiusculo on public.clientes_fornecedores;
drop function if exists public.clientes_fornecedores_pj_maiusculo();
