-- NPS: libera o envio da pesquisa a todos os clientes com venda antes de 01/11/2026 (todas as unidades e
-- departamentos), desde que a etapa de entrega/conclusão do processo esteja marcada (as condições da etapa
-- na vw_envio_nps não mudam).
--  * vw_envio_nps: sem o corte de 01/09/2026 para Showroom/Equipamentos.
--  * vw_nps_bot_fila: a restrição a FLN/POA não vale para quem comprou antes de 01/11/2026 (Brasília entra);
--    a data usada é a da coluna Negociação do Cérebro (vw_nps.data_venda).
--  * nps_bot_config.enviar_desde deixa de cortar o acúmulo antigo (fica sem data).
-- O ritmo do robô não muda (limite diário por número, lotes manhã/tarde, intervalo aleatório).
-- Reversão: supabase/rollback/20261129120000_nps_liberar_antes_de_novembro_rollback.sql.

CREATE OR REPLACE VIEW public.vw_envio_nps AS
SELECT id,
    departamento,
    loja,
    negociacao,
    cliente,
    telefone,
    data_negociacao,
    data_previsao,
    nps_status,
    data_envio
   FROM ( SELECT DISTINCT ON (am.id) am.id,
            'SHOWROOM'::text AS departamento,
            le.loja,
            upper(am.interesse) AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            vh.created_at::date AS data_negociacao,
            pv.data_conclusao::date AS data_previsao,
            am.nps_status,
            am.nps_enviado_at::date AS data_envio
           FROM atendimentos_motos am
             JOIN loja_empresas le ON le.id = am.loja_id
             JOIN clientes_fornecedores cf ON cf.id = am.cliente_id
             JOIN pos_venda_processos pv ON pv.atendimento_id = am.id
             JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history sh
                  WHERE sh.entity_type = 'showroom'::text AND sh.entity_id = am.id AND sh.status = 'vendido'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) vh ON true
          WHERE am.interesse <> 'vender'::text AND am.nps_status = 'em_aberto'::text AND pv.etapa = 'ENTREGA DA MOTO'::text AND pv.concluida = true
        UNION ALL
         SELECT DISTINCT ON (av.id) av.id,
            'AVALIAÇÃO'::text AS departamento,
            le.loja,
            upper(av.tipo_aquisicao) AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            s.created_at::date AS data_negociacao,
            (pc.data_conclusao::date + '7 days'::interval)::date AS data_previsao,
            av.nps_status,
            av.nps_enviado_at::date AS data_envio
           FROM avaliacoes av
             JOIN atendimentos_motos a ON a.id = av.atendimento_id
             JOIN loja_empresas le ON le.id = a.loja_id
             JOIN clientes_fornecedores cf ON cf.id = a.cliente_id
             JOIN status_history s ON s.entity_type = 'avaliacao'::text AND s.entity_id = av.id AND s.status = 'adquirida'::text
             JOIN pos_compra_processos pc ON pc.avaliacao_id = av.id
          WHERE (av.tipo_aquisicao = ANY (ARRAY['convertida'::text, 'propria'::text])) AND a.interesse = 'vender'::text AND av.nps_status = 'em_aberto'::text AND pc.etapa = 'TRANSFERÊNCIA CONCLUÍDA'::text AND pc.concluida = true
        UNION ALL
         SELECT DISTINCT ON (av.id) av.id,
            'AVALIAÇÃO'::text AS departamento,
            le.loja,
            upper(av.tipo_aquisicao) AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            e.data_venda::date AS data_negociacao,
            (pv.data_conclusao::date + '1 day'::interval)::date AS data_previsao,
            av.nps_status,
            av.nps_enviado_at::date AS data_envio
           FROM avaliacoes av
             JOIN estoque_motos e ON e.avaliacao_id = av.id
             JOIN atendimentos_motos a ON a.id = av.atendimento_id
             JOIN loja_empresas le ON le.id = a.loja_id
             JOIN clientes_fornecedores cf ON cf.id = a.cliente_id
             JOIN pos_venda_processos pv ON pv.atendimento_id = e.atendimento_venda_id
          WHERE a.interesse = 'vender'::text AND av.tipo_aquisicao = 'consignada'::text AND av.nps_status = 'em_aberto'::text AND e.status = 'vendido'::text AND pv.etapa = 'PREVISÃO DE PAGAMENTO'::text AND pv.concluida = true
        UNION ALL
         SELECT DISTINCT ON (av.id) av.id,
            'AVALIAÇÃO'::text AS departamento,
            le.loja,
            'RETIRADA'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            s.created_at::date AS data_negociacao,
            (s.created_at + '1 day'::interval)::date AS data_previsao,
            av.nps_status,
            av.nps_enviado_at::date AS data_envio
           FROM avaliacoes av
             JOIN atendimentos_motos a ON a.id = av.atendimento_id
             JOIN loja_empresas le ON le.id = a.loja_id
             JOIN clientes_fornecedores cf ON cf.id = a.cliente_id
             JOIN status_history s ON s.entity_type = 'avaliacao'::text AND s.entity_id = av.id AND s.status = 'RETIRADA'::text
          WHERE a.interesse = 'vender'::text AND av.nps_status = 'em_aberto'::text
        UNION ALL
         SELECT DISTINCT ON (ae.id) ae.id,
            'EQUIPAMENTOS'::text AS departamento,
            le.loja,
            'COMPRAR'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            vh.created_at::date AS data_negociacao,
            (vh.created_at + '1 day'::interval)::date AS data_previsao,
            ae.nps_status,
            ae.nps_enviado_at::date AS data_envio
           FROM atendimento_equipamentos ae
             JOIN loja_empresas le ON le.id = ae.loja_id
             JOIN clientes_fornecedores cf ON cf.id = ae.cliente_id
             JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history_equipamentos sh
                  WHERE sh.entity_type = 'atendimento_equipamento'::text AND sh.entity_id = ae.id AND (sh.status = ANY (ARRAY['VENDIDO'::text, 'NF EMITIDA'::text]))
                  ORDER BY (sh.status = 'VENDIDO'::text) DESC, sh.created_at DESC
                 LIMIT 1) vh ON true
          WHERE ae.status = 'vendido'::text AND ae.nps_status = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text
        UNION ALL
         SELECT DISTINCT ON (ats.id) ats.id,
            'OFICINA'::text AS departamento,
            le.loja,
                CASE
                    WHEN ats.numero_venda_balcao IS NOT NULL THEN 'VENDA BALCÃO'::text
                    ELSE 'SERVIÇO'::text
                END AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            fh.created_at::date AS data_negociacao,
            (fh.created_at + '1 day'::interval)::date AS data_previsao,
            ats.nps_status,
            ats.nps_enviado_at::date AS data_envio
           FROM atendimento_servicos ats
             JOIN loja_empresas le ON le.id = ats.loja_id
             JOIN clientes_fornecedores cf ON cf.id = ats.cliente_id
             JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history_servicos sh
                  WHERE sh.entity_type = 'atendimento_servico'::text AND sh.entity_id = ats.id AND sh.status = 'faturado'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) fh ON true
          WHERE ats.status = 'faturado'::text AND ats.nps_status = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text AND COALESCE(ats.tipo_cliente, ''::text) <> 'frota_interna'::text
        UNION ALL
         SELECT DISTINCT ON (ae.id) ae.id,
            'EQUIPAMENTOS'::text AS departamento,
            le.loja,
            'PERDIDO'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            COALESCE(p.created_at, ae.created_at)::date AS data_negociacao,
            (COALESCE(p.created_at, ae.created_at) + '1 day'::interval)::date AS data_previsao,
            COALESCE(ae.nps_status, 'em_aberto'::text) AS nps_status,
            ae.nps_enviado_at::date AS data_envio
           FROM atendimento_equipamentos ae
             JOIN loja_empresas le ON le.id = ae.loja_id
             JOIN clientes_fornecedores cf ON cf.id = ae.cliente_id
             LEFT JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history_equipamentos sh
                  WHERE sh.entity_type = 'atendimento_equipamento'::text AND sh.entity_id = ae.id AND sh.status = 'PERDIDO'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) p ON true
          WHERE ae.status = 'perdido'::text AND COALESCE(ae.operacao, ''::text) <> 'voucher'::text AND COALESCE(ae.nps_status, 'em_aberto'::text) = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text AND NOT (EXISTS ( SELECT 1
                   FROM atendimento_equipamentos ae2
                  WHERE ae2.cliente_id = ae.cliente_id AND ae2.id <> ae.id AND ae2.created_at > ae.created_at))
        UNION ALL
         SELECT DISTINCT ON (ats.id) ats.id,
            'OFICINA'::text AS departamento,
            le.loja,
            'PERDIDO'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            COALESCE(p.created_at, ats.created_at)::date AS data_negociacao,
            (COALESCE(p.created_at, ats.created_at) + '1 day'::interval)::date AS data_previsao,
            COALESCE(ats.nps_status, 'em_aberto'::text) AS nps_status,
            ats.nps_enviado_at::date AS data_envio
           FROM atendimento_servicos ats
             JOIN loja_empresas le ON le.id = ats.loja_id
             JOIN clientes_fornecedores cf ON cf.id = ats.cliente_id
             LEFT JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history_servicos sh
                  WHERE sh.entity_type = 'atendimento_servico'::text AND sh.entity_id = ats.id AND sh.status = 'perdido'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) p ON true
          WHERE ats.status = 'perdido'::text AND COALESCE(ats.nps_status, 'em_aberto'::text) = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text AND COALESCE(ats.tipo_cliente, ''::text) <> 'frota_interna'::text AND NOT (EXISTS ( SELECT 1
                   FROM atendimento_servicos ats2
                  WHERE ats2.cliente_id = ats.cliente_id AND ats2.id <> ats.id AND ats2.created_at > ats.created_at))
        UNION ALL
         SELECT DISTINCT ON (am.id) am.id,
            'SHOWROOM'::text AS departamento,
            le.loja,
            'PERDIDO'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            COALESCE(p.created_at, am.created_at)::date AS data_negociacao,
            (COALESCE(p.created_at, am.created_at) + '1 day'::interval)::date AS data_previsao,
            COALESCE(am.nps_status, 'em_aberto'::text) AS nps_status,
            am.nps_enviado_at::date AS data_envio
           FROM atendimentos_motos am
             JOIN loja_empresas le ON le.id = am.loja_id
             JOIN clientes_fornecedores cf ON cf.id = am.cliente_id
             LEFT JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history sh
                  WHERE sh.entity_type = 'showroom'::text AND sh.entity_id = am.id AND sh.status = 'perdido'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) p ON true
          WHERE am.situacao = 'perdido'::text AND (am.interesse = ANY (ARRAY['comprar'::text, 'trocar'::text])) AND COALESCE(am.nps_status, 'em_aberto'::text) = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text AND NOT (EXISTS ( SELECT 1
                   FROM atendimentos_motos am2
                  WHERE am2.cliente_id = am.cliente_id AND am2.id <> am.id AND am2.created_at > am.created_at))
        UNION ALL
         SELECT DISTINCT ON (av.id) av.id,
            'AVALIAÇÃO'::text AS departamento,
            le.loja,
            'PERDIDO'::text AS negociacao,
            cf.nome_razao_social AS cliente,
            cf.telefone,
            COALESCE(p.created_at, av.created_at)::date AS data_negociacao,
            (COALESCE(p.created_at, av.created_at) + '1 day'::interval)::date AS data_previsao,
            COALESCE(av.nps_status, 'em_aberto'::text) AS nps_status,
            av.nps_enviado_at::date AS data_envio
           FROM avaliacoes av
             JOIN atendimentos_motos a ON a.id = av.atendimento_id
             JOIN loja_empresas le ON le.id = a.loja_id
             JOIN clientes_fornecedores cf ON cf.id = a.cliente_id
             LEFT JOIN LATERAL ( SELECT sh.created_at
                   FROM status_history sh
                  WHERE sh.entity_type = 'avaliacao'::text AND sh.entity_id = av.id AND sh.status = 'perdido'::text
                  ORDER BY sh.created_at DESC
                 LIMIT 1) p ON true
          WHERE a.interesse = 'vender'::text AND av.situacao = 'perdido'::text AND NOT (EXISTS ( SELECT 1
                   FROM status_history sr
                  WHERE sr.entity_type = 'avaliacao'::text AND sr.entity_id = av.id AND sr.status = 'RETIRADA'::text)) AND COALESCE(av.nps_status, 'em_aberto'::text) = 'em_aberto'::text AND cf.nome_razao_social IS DISTINCT FROM 'Consumidor Final'::text AND NOT (EXISTS ( SELECT 1
                   FROM atendimentos_motos a2
                  WHERE a2.cliente_id = a.cliente_id AND a2.id <> a.id AND a2.created_at > a.created_at))) t
  WHERE NOT (EXISTS ( SELECT 1
           FROM respostas_nps r
          WHERE r.atendimento_id = t.id))
  ORDER BY data_previsao, data_negociacao, id;

CREATE OR REPLACE VIEW public.vw_nps_bot_fila WITH (security_invoker = on) AS
WITH base AS (
         SELECT f.id,
            f.departamento,
            f.loja,
            f.negociacao,
            f.cliente,
            f.telefone,
            f.data_negociacao,
            f.data_previsao,
            f.nps_status,
            f.data_envio,
                CASE f.departamento
                    WHEN 'SHOWROOM'::text THEN 'atendimentos_motos'::text
                    WHEN 'AVALIAÇÃO'::text THEN 'avaliacoes'::text
                    WHEN 'EQUIPAMENTOS'::text THEN 'atendimento_equipamentos'::text
                    WHEN 'OFICINA'::text THEN 'atendimento_servicos'::text
                    ELSE NULL::text
                END AS tabela,
            COALESCE(am.cliente_id, av_am.cliente_id, ae.cliente_id, ats.cliente_id) AS cliente_id,
            nm.marca,
            (dv.data_venda AT TIME ZONE 'America/Sao_Paulo')::date AS data_venda_nps
           FROM vw_envio_nps f
             LEFT JOIN atendimentos_motos am ON f.departamento = 'SHOWROOM'::text AND am.id = f.id
             LEFT JOIN avaliacoes av ON f.departamento = 'AVALIAÇÃO'::text AND av.id = f.id
             LEFT JOIN atendimentos_motos av_am ON av_am.id = av.atendimento_id
             LEFT JOIN atendimento_equipamentos ae ON f.departamento = 'EQUIPAMENTOS'::text AND ae.id = f.id
             LEFT JOIN atendimento_servicos ats ON f.departamento = 'OFICINA'::text AND ats.id = f.id
             LEFT JOIN LATERAL ( SELECT n.marca
                   FROM vw_nps n
                  WHERE n.id_atendimento = f.id AND n.marca IS NOT NULL
                 LIMIT 1) nm ON true
             LEFT JOIN LATERAL ( SELECT n2.data_venda
                   FROM vw_nps n2
                  WHERE n2.id_atendimento = f.id AND n2.data_venda IS NOT NULL
                 LIMIT 1) dv ON true
        )
 SELECT b.id,
    b.tabela,
    b.departamento,
    b.negociacao,
    b.loja,
    l.cidade,
        CASE
            WHEN b.departamento = 'OFICINA'::text THEN COALESCE(l.nome_oficina, l.nome_exibicao)
            ELSE l.nome_exibicao
        END AS nome_exibicao,
        CASE
            WHEN b.departamento = 'OFICINA'::text THEN COALESCE(l.link_google_oficina, l.link_google)
            ELSE l.link_google
        END AS link_google,
    b.cliente_id,
    b.cliente,
    cf.email AS cliente_email,
    b.telefone,
    nps_bot_telefone(b.telefone) AS telefone_envio,
    nps_bot_chave_telefone(b.telefone) AS chave_telefone,
    b.data_negociacao,
        CASE
            WHEN b.departamento = 'AVALIAÇÃO'::text THEN b.data_previsao
            ELSE GREATEST(b.data_previsao, b.data_negociacao + 1)
        END AS enviar_a_partir,
        CASE
            WHEN b.departamento = 'OFICINA'::text THEN upper(COALESCE(b.marca, ''::text)) ~~ '%DUCATI%'::text
            ELSE upper(COALESCE(b.loja, ''::text)) ~~ '%DUCATI%'::text OR upper(COALESCE(b.marca, ''::text)) ~~ '%DUCATI%'::text
        END AS ducati
   FROM base b
     JOIN nps_bot_lojas l ON l.loja = b.loja AND l.ativo
     LEFT JOIN clientes_fornecedores cf ON cf.id = b.cliente_id
  WHERE b.nps_status = 'em_aberto'::text AND (b.negociacao = 'PERDIDO'::text OR (l.cidade = ANY (ARRAY['FLN'::text, 'POA'::text])) OR b.departamento = 'OFICINA'::text OR COALESCE(b.data_venda_nps, b.data_negociacao) < '2026-11-01'::date) AND NOT (EXISTS ( SELECT 1
           FROM nps_bot_optout o
          WHERE o.chave_telefone = nps_bot_chave_telefone(b.telefone)));

UPDATE public.nps_bot_config SET enviar_desde = NULL, updated_at = now() WHERE id;
