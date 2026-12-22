-- OPCIONAL, só com o sim do Doug: marca 'carteira' nas ordens antigas (simulado em 22/12/2026: 1.718 de 2.554).
-- Atenção: muda "atualizado_em" dessas ordens, então os CRMs abertos baixam todas de novo uma vez.
-- Para desfazer: update public.ordens set origem = null where origem = 'carteira' and criado_em < '<data em que rodou>';
update public.ordens o set origem = 'carteira'
where o.origem is null and exists (
  select 1 from public.ordens p
  where p.id <> o.id and p.criado_em < o.criado_em - interval '1 day'
    and ((length(regexp_replace(coalesce(o.cel,''),'\D','','g')) >= 10 and regexp_replace(coalesce(p.cel,''),'\D','','g') = regexp_replace(coalesce(o.cel,''),'\D','','g'))
      or (length(regexp_replace(coalesce(o.cpf,''),'\D','','g')) >= 11 and regexp_replace(coalesce(p.cpf,''),'\D','','g') = regexp_replace(coalesce(o.cpf,''),'\D','','g'))));
