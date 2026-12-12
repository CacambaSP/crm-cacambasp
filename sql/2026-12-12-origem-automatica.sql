-- Origem automática, sem nenhum passo da equipe (proposta de 12/12/2026, aguardando o Douglas).
-- Ao gravar uma ordem sem origem: se o celular ou o CPF já tem ordem anterior, marca 'carteira'.
-- O formulário do site já manda origem='site' sozinho (cadastro.html).
create or replace function public.ordens_origem_auto() returns trigger
language plpgsql as $$
declare tel text := regexp_replace(coalesce(new.cel,''),'\D','','g');
        doc text := regexp_replace(coalesce(new.cpf,''),'\D','','g');
begin
  if new.origem is null and (length(tel) >= 10 or length(doc) >= 11) then
    if exists (select 1 from public.ordens p
               where p.id <> new.id
                 and p.criado_em < coalesce(new.criado_em, now()) - interval '1 day'
                 and ((length(tel) >= 10 and regexp_replace(coalesce(p.cel,''),'\D','','g') = tel)
                   or (length(doc) >= 11 and regexp_replace(coalesce(p.cpf,''),'\D','','g') = doc))) then
      new.origem := 'carteira';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists ordens_origem_auto on public.ordens;
create trigger ordens_origem_auto before insert on public.ordens
  for each row execute function public.ordens_origem_auto();

-- Opcional, com o sim do Doug: marcar também as ordens antigas (conta feita em 12/12/2026: 1.677 de 2.482).
update public.ordens o set origem = 'carteira'
where o.origem is null and exists (
  select 1 from public.ordens p
  where p.id <> o.id and p.criado_em < o.criado_em - interval '1 day'
    and ((length(regexp_replace(coalesce(o.cel,''),'\D','','g')) >= 10 and regexp_replace(coalesce(p.cel,''),'\D','','g') = regexp_replace(coalesce(o.cel,''),'\D','','g'))
      or (length(regexp_replace(coalesce(o.cpf,''),'\D','','g')) >= 11 and regexp_replace(coalesce(p.cpf,''),'\D','','g') = regexp_replace(coalesce(o.cpf,''),'\D','','g'))));
