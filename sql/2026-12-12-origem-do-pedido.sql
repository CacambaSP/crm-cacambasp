-- Origem do pedido (como o cliente nos achou). Rodar ANTES de publicar o index.html e o cadastro.html novos:
-- o CRM passa a gravar a coluna "origem" e, sem ela no banco, a gravação das ordens falha.
-- Coluna nova e opcional: as ordens antigas ficam com origem vazia.
alter table public.ordens add column if not exists origem text;
alter table public.ordens add constraint ordens_origem_valida
  check (origem is null or origem in ('google','mapa','anuncio','site','indicacao','carteira','outro')) not valid;
comment on column public.ordens.origem is 'Como o cliente nos achou: google, mapa, anuncio, site, indicacao, carteira, outro';
