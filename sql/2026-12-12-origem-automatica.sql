-- Origem automática, sem nenhum passo da equipe. Ligada em 22/12/2026 com o sim do Doug.
-- Ao gravar uma ordem sem origem, ou com origem 'site': se o celular ou o CPF/CNPJ já tem ordem
-- anterior, marca 'carteira'. O formulário (cadastro.html) manda 'site' quando o link veio do site;
-- cliente que já existia conta como 'carteira', e a página de onde veio continua anotada na obs.
-- Revisão de 22/12/2026: SECURITY DEFINER. O formulário (cadastro.html) grava sem login, e a RLS de
-- "ordens" não deixa quem está sem login ler as ordens anteriores; sem isto, cliente de carteira que
-- pede pelo formulário ficaria sem marcação. O bloco de exceção garante que um erro aqui nunca impeça a
-- gravação da ordem.
create or replace function public.ordens_origem_auto() returns trigger
language plpgsql security definer set search_path = '' as $$
declare tel text := regexp_replace(coalesce(new.cel,''),'\D','','g');
        doc text := regexp_replace(coalesce(new.cpf,''),'\D','','g');
begin
  if (new.origem is null or new.origem = 'site') and (length(tel) >= 10 or length(doc) >= 11) then
    if exists (select 1 from public.ordens p
               where p.id <> new.id
                 and p.criado_em < coalesce(new.criado_em, now()) - interval '1 day'
                 and ((length(tel) >= 10 and regexp_replace(coalesce(p.cel,''),'\D','','g') = tel)
                   or (length(doc) >= 11 and regexp_replace(coalesce(p.cpf,''),'\D','','g') = doc))) then
      new.origem := 'carteira';
    end if;
  end if;
  return new;
exception when others then
  return new;
end $$;
revoke all on function public.ordens_origem_auto() from public, anon, authenticated;
drop trigger if exists ordens_origem_auto on public.ordens;
create trigger ordens_origem_auto before insert on public.ordens
  for each row execute function public.ordens_origem_auto();

-- PARA DESLIGAR: drop trigger if exists ordens_origem_auto on public.ordens;

-- As ordens antigas ficam em arquivo separado (2026-12-22-origem-ordens-antigas.sql).
