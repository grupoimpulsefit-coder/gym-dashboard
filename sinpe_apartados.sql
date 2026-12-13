-- ══════════════════════════════════════════════════════════════════════════
--  SINPE — montos apartados por Administración (solo administradores)
--  Correr en Supabase → SQL Editor después de sinpe_aclaraciones.sql.
--  Se puede repetir sin problema.
--
--  Un excedente que todavía no se sabe qué es (p. ej. un SINPE sin descripción
--  que hay que averiguar) se puede APARTAR: sale del saldo que ve recepción
--  (que queda en 0 si no hay nada más) y queda en sinpe_apartados, que solo
--  leen los administradores. En el cierre solo se ve "Apartado por
--  Administración", sin el detalle.
--  Después, desde el mismo botón «🔷 Saldo SINPE» de caja:
--    · Devolver al saldo: cuando por fin se factura (la factura baja el saldo
--      y esto lo vuelve a subir, así recepción queda en 0).
--    · Dar por aclarado: no se va a facturar (devolución, otra sede…).
-- ══════════════════════════════════════════════════════════════════════════

create table if not exists sinpe_apartados (
  id            uuid primary key default gen_random_uuid(),
  sede          text not null,
  monto         numeric not null check (monto > 0),
  nota          text not null,
  estado        text not null default 'pendiente' check (estado in ('pendiente','devuelto','aclarado')),
  cierre_id     uuid references cierres_caja(id) on delete set null,   -- cierre donde se apartó
  creado_por    text,
  created_at    timestamptz default now(),
  resuelto_por  text,
  resuelto_at   timestamptz,
  resolucion    text
);
create index if not exists sinpe_apartados_sede_idx on sinpe_apartados (sede, estado);

alter table sinpe_apartados enable row level security;
drop policy if exists sinpe_apartados_admin_select on sinpe_apartados;
create policy sinpe_apartados_admin_select on sinpe_apartados
  for select to authenticated
  using (public.mi_rol() in ('admin','admin_sedes','admin_g'));
-- Sin políticas de escritura: solo las funciones de abajo escriben aquí.

alter table sinpe_aclaraciones drop constraint if exists sinpe_aclaraciones_tipo_check;
alter table sinpe_aclaraciones add constraint sinpe_aclaraciones_tipo_check
  check (tipo in ('excedente','faltante','factura','asumido','apartado','devuelto'));

-- ── Apartar parte del excedente vigente de una sede ────────────────────────
create or replace function public.apartar_sinpe(p_sede text, p_monto numeric, p_nota text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := coalesce(auth.jwt() ->> 'email', '(directo en base de datos)');
  v_c     cierres_caja%rowtype;
  v_antes numeric;
  v_monto numeric := round(coalesce(p_monto, 0));
  v_desp  numeric;
  v_id    uuid;
  v_gen   text := 'Apartado por Administración';
begin
  if public.mi_rol() not in ('admin','admin_sedes','admin_g') then
    raise exception 'Solo un administrador puede apartar SINPE.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_nota, ''))) < 8 then
    raise exception 'Escriba una nota que explique qué se aparta (al menos 8 caracteres).';
  end if;
  select * into v_c from cierres_caja
   where sede = p_sede and sinpe_pendiente is not null
   order by fecha desc, created_at desc limit 1 for update;
  if not found then raise exception 'La sede % no tiene saldo SINPE registrado.', p_sede; end if;
  v_antes := round(v_c.sinpe_pendiente);
  if v_antes <= 0 then raise exception 'La sede no tiene excedente de SINPE (saldo %).', v_antes; end if;
  if v_monto <= 0 or v_monto > v_antes then
    raise exception 'El monto a apartar debe estar entre 1 y el excedente (%).', v_antes;
  end if;
  v_desp := v_antes - v_monto;

  insert into sinpe_apartados (sede, monto, nota, cierre_id, creado_por)
  values (p_sede, v_monto, btrim(p_nota), v_c.id, v_email) returning id into v_id;
  insert into sinpe_aclaraciones (sede, cierre_id, cierre_fecha, tipo, pendiente_antes, monto, pendiente_despues,
                                  nota, referencias, hecho_por, dias_marcados)
  values (p_sede, v_c.id, v_c.fecha, 'apartado', v_antes, v_monto, v_desp, btrim(p_nota),
          jsonb_build_array(jsonb_build_object('apartado_id', v_id)), v_email, true);

  -- En el cierre (lo ve recepción) solo queda el texto genérico
  update cierres_caja
     set sinpe_pendiente = v_desp,
         sinpe_reporte = jsonb_set(coalesce(sinpe_reporte, '{}'::jsonb)
             || jsonb_build_object('aclaraciones', coalesce(sinpe_reporte -> 'aclaraciones', '[]'::jsonb)
                  || jsonb_build_array(jsonb_build_object('tipo', 'apartado', 'antes', v_antes, 'monto', v_monto,
                       'despues', v_desp, 'nota', v_gen, 'por', v_email, 'at', now(), 'refs', 0))),
           '{pendAfter}', to_jsonb(v_desp))
   where id = v_c.id;
  perform public.sinpe_marcar_dias(v_c.id, 'excedente', v_monto,
    jsonb_build_object('tipo', 'apartado', 'nota', v_gen, 'por', v_email, 'at', now()));

  return jsonb_build_object('id', v_id, 'sede', p_sede, 'antes', v_antes, 'monto', v_monto, 'despues', v_desp);
end;
$$;
revoke all on function public.apartar_sinpe(text, numeric, text) from public, anon;
grant execute on function public.apartar_sinpe(text, numeric, text) to authenticated;

-- ── Resolver un apartado: 'devolver' (vuelve al saldo) o 'aclarar' ─────────
create or replace function public.resolver_sinpe_apartado(p_id uuid, p_accion text, p_nota text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := coalesce(auth.jwt() ->> 'email', '(directo en base de datos)');
  v_a     sinpe_apartados%rowtype;
  v_c     cierres_caja%rowtype;
  v_antes numeric;
  v_desp  numeric;
begin
  if public.mi_rol() not in ('admin','admin_sedes','admin_g') then
    raise exception 'Solo un administrador puede resolver un SINPE apartado.' using errcode = '42501';
  end if;
  if p_accion not in ('devolver','aclarar') then raise exception 'Acción inválida.'; end if;
  if length(btrim(coalesce(p_nota, ''))) < 8 then
    raise exception 'Escriba una nota (al menos 8 caracteres).';
  end if;
  select * into v_a from sinpe_apartados where id = p_id for update;
  if not found then raise exception 'No existe ese apartado.'; end if;
  if v_a.estado <> 'pendiente' then raise exception 'Ese apartado ya se resolvió (%).', v_a.estado; end if;

  if p_accion = 'devolver' then
    select * into v_c from cierres_caja
     where sede = v_a.sede and sinpe_pendiente is not null
     order by fecha desc, created_at desc limit 1 for update;
    v_antes := round(v_c.sinpe_pendiente);
    v_desp := v_antes + v_a.monto;
    insert into sinpe_aclaraciones (sede, cierre_id, cierre_fecha, tipo, pendiente_antes, monto, pendiente_despues,
                                    nota, referencias, hecho_por, dias_marcados)
    values (v_a.sede, v_c.id, v_c.fecha, 'devuelto', v_antes, v_a.monto, v_desp, btrim(p_nota),
            jsonb_build_array(jsonb_build_object('apartado_id', v_a.id)), v_email, true);
    update cierres_caja
       set sinpe_pendiente = v_desp,
           sinpe_reporte = jsonb_set(coalesce(sinpe_reporte, '{}'::jsonb)
               || jsonb_build_object('aclaraciones', coalesce(sinpe_reporte -> 'aclaraciones', '[]'::jsonb)
                    || jsonb_build_array(jsonb_build_object('tipo', 'devuelto', 'antes', v_antes, 'monto', v_a.monto,
                         'despues', v_desp, 'nota', 'Vuelve al saldo un monto apartado por Administración',
                         'por', v_email, 'at', now(), 'refs', 0))),
             '{pendAfter}', to_jsonb(v_desp))
     where id = v_c.id;
  end if;

  update sinpe_apartados
     set estado = case when p_accion = 'devolver' then 'devuelto' else 'aclarado' end,
         resuelto_por = v_email, resuelto_at = now(), resolucion = btrim(p_nota)
   where id = v_a.id;
  return jsonb_build_object('id', v_a.id, 'sede', v_a.sede, 'monto', v_a.monto, 'accion', p_accion,
                            'antes', v_antes, 'despues', v_desp);
end;
$$;
revoke all on function public.resolver_sinpe_apartado(uuid, text, text) from public, anon;
grant execute on function public.resolver_sinpe_apartado(uuid, text, text) to authenticated;
