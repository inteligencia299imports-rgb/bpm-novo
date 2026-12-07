-- Agente de dados: lembretes com data de vencimento, enviados pelo WhatsApp do agente na verificação
-- diária das 08:00 (cron agente-dados-alertas). Cada lembrete sai uma vez, a partir de
-- (vence_em - dias_antes) e até o vencimento — se o cron falhar num dia, sai no seguinte.
-- destinatarios = nomes em agente_dados_usuarios (os telefones ficam só lá, fora do repositório).
create table if not exists public.agente_dados_lembretes (
  id uuid primary key default gen_random_uuid(),
  titulo text not null,
  mensagem text not null,
  vence_em date not null,
  dias_antes integer not null default 5 check (dias_antes >= 0),
  destinatarios text[] not null,
  ativo boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.agente_dados_lembretes enable row level security;
revoke all on public.agente_dados_lembretes from agente_leitura, agente_rh;

-- Certificados digitais A1 enviados ao Banco do Brasil (cadeia mTLS da API). Ao renovar, a nova
-- cadeia precisa ser reenviada no Portal Developers BB; depois, atualizar vence_em do lembrete.
insert into public.agente_dados_lembretes (titulo, mensagem, vence_em, dias_antes, destinatarios) values
  ('Certificado A1 FAG (BB)',
   'O certificado digital A1 da *FAG SOLUCOES E COMERCIO DE VEICULOS LTDA* (CNPJ 49.580.035/0001-36) vence em *18/03/2027*. Renove e reenvie a cadeia de certificados no Portal Developers do Banco do Brasil para não interromper a integração.',
   '2027-03-18', 5, array['Higor', 'Maurílio', 'Alline']),
  ('Certificado A1 MMATOS (BB)',
   'O certificado digital A1 da *MMATOS COMERCIO DE VEICULOS E PECAS LTDA* (CNPJ 21.194.795/0001-96) vence em *19/05/2027*. Renove e reenvie a cadeia de certificados no Portal Developers do Banco do Brasil para não interromper a integração.',
   '2027-05-19', 5, array['Higor', 'Maurílio', 'Alline']),
  ('Certificado A1 FLN (BB)',
   'O certificado digital A1 da *INTERCONTINENTAL MOTORSPORT LTDA - FLN* (CNPJ 05.564.902/0001-74) vence em *26/11/2027*. Renove e reenvie a cadeia de certificados no Portal Developers do Banco do Brasil para não interromper a integração.',
   '2027-11-26', 5, array['Higor', 'Maurílio', 'Alline']),
  ('Certificado A1 POA (BB)',
   'O certificado digital A1 da *INTERCONTINENTAL MOTORSPORT LTDA - POA* (CNPJ 05.564.902/0002-55) vence em *01/12/2027*. Renove e reenvie a cadeia de certificados no Portal Developers do Banco do Brasil para não interromper a integração.',
   '2027-12-01', 5, array['Higor', 'Maurílio', 'Alline']);

-- M2 MATRIZ (AC SyngularID Multipla).
insert into public.agente_dados_lembretes (titulo, mensagem, vence_em, dias_antes, destinatarios)
select 'Certificado A1 M2 MATRIZ (BB)',
       'O certificado digital A1 da *M2 COMERCIO DE EQUIPAMENTOS PARA MOTOS LTDA - MATRIZ* (CNPJ 15.490.693/0001-15) vence em *07/08/2027*. Renove e reenvie a cadeia de certificados no Portal Developers do Banco do Brasil para não interromper a integração.',
       '2027-08-07', 5, array['Higor', 'Maurílio', 'Alline']
 where not exists (select 1 from public.agente_dados_lembretes where titulo = 'Certificado A1 M2 MATRIZ (BB)');
