-- Moto Morini passa a ser marca do site (site-299: src/data/marcas.ts, slug "morini").
-- Sem isso a moto aparece em Publicações com a pendência "Marca (fora das marcas do site)".
begin;

create or replace function public.site_marca(nome text)
returns text language sql immutable as $$
  select case
    when upper(nome) like 'HARLEY%' then 'harley'
    when upper(nome) like 'ROYAL%' then 'royal'
    when upper(nome) like '%MORINI%' then 'morini'
    when lower(nome) in ('ducati', 'bmw', 'kawasaki', 'yamaha', 'honda', 'suzuki', 'triumph', 'ktm') then lower(nome)
  end
$$;

commit;
