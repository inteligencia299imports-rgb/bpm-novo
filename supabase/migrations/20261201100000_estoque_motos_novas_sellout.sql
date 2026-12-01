-- Sellout (incentivo da montadora) na venda de moto 0km: soma só nas margens,
-- não entra na NF nem na cobrança do cliente.
ALTER TABLE public.estoque_motos_novas
  ADD COLUMN IF NOT EXISTS sellout numeric(14,2) NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.estoque_motos_novas.sellout IS 'Incentivo da montadora (sellout). Soma nas margens; não vai na NF nem é cobrado do cliente.';
