-- Sellout é dado de margem (como valor_custo): fora do alcance do perfil vendedor.
insert into agente.restricao_perfil (perfil, tabela, coluna)
values ('vendedor', 'estoque_motos_novas', 'sellout')
on conflict do nothing;
