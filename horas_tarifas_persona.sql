-- ══════════════════════════════════════════════════════════════════════════
--  TARIFA POR HORA DE CADA PERSONA EN CADA SEDE
--  Correr en Supabase → SQL Editor, DESPUÉS de horas_instructores.sql y
--  recibos_plantillas.sql. Se puede repetir sin problema.
--
--  · Antes, en la planilla por horas se elegía la tarifa de una lista general,
--    y cada semana podía salir distinta. Ahora un admin asigna la tarifa de
--    cada persona en cada sede (Gastos → ⚙️ Configuración) y la base la pone
--    sola al guardar las horas. Ej.: Carlos ₡2 200 en Sabanilla y ₡2 500 en 3 Ríos.
--  · Si la persona no tiene tarifa en esa sede, no se pueden guardar sus horas.
--  · Las semanas ya aprobadas guardan la tarifa con que se aprobaron.
-- ══════════════════════════════════════════════════════════════════════════

-- 1) Tarifa asignada ---------------------------------------------------------
create table if not exists instructor_horas_tarifa (
  instructor_id uuid not null references instructores(id) on delete cascade,
  sede          text not null,
  tarifa_id     uuid not null references hora_tarifas(id),
  updated_at    timestamptz default now(),
  updated_by    text,
  primary key (instructor_id, sede)
);

alter table instructor_horas_tarifa enable row level security;
drop policy if exists instructor_horas_tarifa_select on instructor_horas_tarifa;
create policy instructor_horas_tarifa_select on instructor_horas_tarifa for select to authenticated using (true);
drop policy if exists instructor_horas_tarifa_admin on instructor_horas_tarifa;
create policy instructor_horas_tarifa_admin on instructor_horas_tarifa for all to authenticated
  using (exists (select 1 from user_roles ur where ur.id = auth.uid() and ur.role in ('admin','admin_sedes','admin_g')))
  with check (exists (select 1 from user_roles ur where ur.id = auth.uid() and ur.role in ('admin','admin_sedes','admin_g')));

-- Lo que hubiera en el directorio con el esquema anterior (una sola sede)
insert into instructor_horas_tarifa (instructor_id, sede, tarifa_id)
select id, hora_sede, hora_tarifa_id from instructores
 where hora_tarifa_id is not null and hora_sede is not null
on conflict do nothing;

-- 2) Al guardar horas, la tarifa es la asignada (no la que mande el navegador)
create or replace function horas_semana_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  es_admin boolean := exists (select 1 from user_roles ur where ur.id = auth.uid() and ur.role in ('admin','admin_sedes','admin_g'));
  por_rpc  boolean := coalesce(current_setting('horas.rpc', true), '') = '1';
  t record;
  asignada uuid;
begin
  if tg_op = 'UPDATE' and old.estado = 'aprobada' and not por_rpc then
    raise exception 'Esta semana ya fue aprobada. Un admin puede reabrirla.';
  end if;
  if new.estado = 'aprobada' and not por_rpc then
    raise exception 'La semana se aprueba con el botón «Aprobar».';
  end if;
  if por_rpc then return new; end if;
  if extract(isodow from new.semana) <> 1 then raise exception 'La semana debe empezar en lunes.'; end if;
  if jsonb_typeof(new.dias) <> 'array' or jsonb_array_length(new.dias) <> 7 then
    raise exception 'Horas por día inválidas.';
  end if;
  if exists (select 1 from jsonb_array_elements(new.dias) v
             where jsonb_typeof(v) <> 'number' or v::text::numeric < 0 or v::text::numeric > 24) then
    raise exception 'Cada día debe tener entre 0 y 24 horas.';
  end if;
  select coalesce(sum(v::text::numeric), 0) into new.horas from jsonb_array_elements(new.dias) v;
  select a.tarifa_id into asignada from instructor_horas_tarifa a
   where a.instructor_id = new.instructor_id and a.sede = new.sede;
  if asignada is null then
    raise exception 'Falta la tarifa por hora de % en %. Pídale a un admin que la asigne en Gastos → Configuración.',
      coalesce((select nombre from instructores where id = new.instructor_id), 'esta persona'), new.sede;
  end if;
  new.tarifa_id := asignada;
  select tipo, monto into t from hora_tarifas where id = new.tarifa_id;
  if t.tipo is null then raise exception 'Tarifa por hora no encontrada.'; end if;
  new.tipo := t.tipo; new.tarifa := t.monto;
  if not es_admin then new.deduccion := case when tg_op = 'UPDATE' then old.deduccion else 0 end; end if;
  if new.deduccion < 0 or new.deduccion > new.horas * new.tarifa then raise exception 'El rebajo no puede ser mayor que el pago.'; end if;
  if new.estado = 'enviada' and (tg_op = 'INSERT' or old.estado <> 'enviada') then new.enviado_at := now(); end if;
  new.updated_at := now();
  new.registrado_por := coalesce(auth.jwt() ->> 'email', new.registrado_por);
  return new;
end $$;

-- 3) Las tarifas «por clase» que nunca se usaron en horas salen de la lista por hora
update hora_tarifas t set activo = false
 where t.activo and t.tipo ilike 'clase%'
   and not exists (select 1 from horas_semana h where h.tarifa_id = t.id)
   and not exists (select 1 from plantillas_pago p where p.tarifa_id = t.id);

-- Comprobación
select i.nombre, a.sede, t.tipo, t.monto
  from instructor_horas_tarifa a join instructores i on i.id = a.instructor_id join hora_tarifas t on t.id = a.tarifa_id
 order by i.nombre, a.sede;
