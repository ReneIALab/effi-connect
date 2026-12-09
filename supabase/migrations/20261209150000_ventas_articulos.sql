-- 🧾 Ventas por artículo: cada venta de Effi con sus artículos (ítem, nombre, cantidad) y si cada uno es combo o
-- producto individual.
--
-- - Ventas = remisiones de venta de Effi (los pedidos de la tienda llegan así). La función `ventas` trae cada 10
--   minutos las de los últimos 3 días; la primera vez, las de los últimos 90 días; cada 6 horas, las de 30 días (para
--   ver anulaciones y cambios).
-- - El tipo de cada artículo sale del recurso articulo de Effi (tipo_articulo "Producto terminado combo" = combo).
--   Los servicios y el flete no cuentan como artículos vendidos.
-- Nada de esto cambia Effi.

create table public.ventas_estado (
  cuenta text primary key references public.effi_accounts (slug),
  historia_en timestamptz,       -- última carga larga (90 días la primera vez, luego 30 días cada 6 horas)
  ventas_en timestamptz,
  articulos_en timestamptz,
  error text,
  error_en timestamptz
);

create table public.ventas_remisiones (
  cuenta text not null references public.effi_accounts (slug),
  sucursal integer not null,
  id integer not null,
  fecha timestamptz not null,
  cliente text,
  ciudad text,
  pedido text,
  total numeric,
  vigente boolean not null,
  detalles jsonb not null default '[]'::jsonb,   -- [{articulo, descripcion, cantidad}]
  visto_en timestamptz not null default now(),
  primary key (cuenta, sucursal, id)
);
create index ventas_remisiones_fecha on public.ventas_remisiones (cuenta, fecha desc);

create table public.ventas_articulos (
  cuenta text not null references public.effi_accounts (slug),
  articulo integer not null,
  descripcion text,
  tipo text,                     -- tipo_articulo de Effi
  combo boolean not null default false,
  servicio boolean not null default false,
  primary key (cuenta, articulo)
);

alter table public.ventas_estado enable row level security;
alter table public.ventas_remisiones enable row level security;
alter table public.ventas_articulos enable row level security;
create policy ventas_estado_leer on public.ventas_estado for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('resumen'))::text[]));
create policy ventas_remisiones_leer on public.ventas_remisiones for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('resumen'))::text[]));
create policy ventas_articulos_leer on public.ventas_articulos for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('resumen'))::text[]));

-- Llama a la función ventas (cron o botón).
create function public.ventas_llamar(p_query text) returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'ventas?' || p_query,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 120000);
$$;

-- Guarda remisiones (respuestas crudas de api/remision_v, una o varias páginas). p_historia: fue una carga larga.
create function public.ventas_ingest(p_cuenta text, p_paginas jsonb, p_historia boolean default false) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  with r as (
    select x from jsonb_array_elements(p_paginas) p, jsonb_array_elements(coalesce(p->'data', '[]'::jsonb)) x
  ), filas as (
    select distinct on ((x->>'sucursal')::int, (x->>'id')::int)
      (x->>'sucursal')::int as sucursal, (x->>'id')::int as id,
      ((x->>'fecha_trans') || '+00')::timestamptz as fecha,
      x->>'nombre_cliente' as cliente,
      nullif(concat_ws(' · ', x->>'nombre_ciudad', x->>'nombre_provincia'), '') as ciudad,
      coalesce(nullif(x->>'name_venta_ecommerce', ''), nullif(x->>'observacion', '')) as pedido,
      (x->>'total')::numeric as total,
      (x->>'vigente') = '1' as vigente,
      coalesce((select jsonb_agg(jsonb_build_object(
          'articulo', (d->>'articulo')::int, 'descripcion', d->>'descripcion', 'cantidad', (d->>'cantidad')::numeric))
        from jsonb_array_elements(coalesce(x->'lista_detalles', '[]'::jsonb)) d
        where (d->>'articulo') ~ '^\d+$'), '[]'::jsonb) as detalles
    from r
    where (x->>'id') ~ '^\d+$' and x->>'fecha_trans' is not null
  )
  insert into public.ventas_remisiones as a (cuenta, sucursal, id, fecha, cliente, ciudad, pedido, total, vigente, detalles, visto_en)
  select p_cuenta, sucursal, id, fecha, cliente, ciudad, pedido, total, vigente, detalles, now() from filas
  on conflict (cuenta, sucursal, id) do update set
    fecha = excluded.fecha, cliente = excluded.cliente, ciudad = excluded.ciudad, pedido = excluded.pedido,
    total = excluded.total, vigente = excluded.vigente, detalles = excluded.detalles, visto_en = now();
  get diagnostics n = row_count;
  insert into public.ventas_estado (cuenta, ventas_en, historia_en, error)
  values (p_cuenta, now(), case when p_historia then now() end, null)
  on conflict (cuenta) do update set ventas_en = now(), error = null,
    historia_en = case when p_historia then now() else ventas_estado.historia_en end;
  return n;
end $$;

-- Guarda el tipo de cada artículo (respuestas crudas de api/articulo).
create function public.ventas_guardar_articulos(p_cuenta text, p_paginas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.ventas_articulos as a (cuenta, articulo, descripcion, tipo, combo, servicio)
  select distinct on ((x->>'id')::int) p_cuenta, (x->>'id')::int, x->>'descripcion', x->>'tipo_articulo',
    coalesce(x->>'tipo_articulo', '') ~* 'combo', coalesce(x->>'tipo_articulo', '') ~* 'servicio'
  from jsonb_array_elements(p_paginas) p, jsonb_array_elements(coalesce(p->'data', '[]'::jsonb)) x
  where (x->>'id') ~ '^\d+$'
  on conflict (cuenta, articulo) do update set descripcion = excluded.descripcion, tipo = excluded.tipo,
    combo = excluded.combo, servicio = excluded.servicio;
  get diagnostics n = row_count;
  insert into public.ventas_estado (cuenta, articulos_en) values (p_cuenta, now())
  on conflict (cuenta) do update set articulos_en = now();
  return n;
end $$;

create function public.ventas_error(p_cuenta text, p_error text) returns void
language sql security definer set search_path = '' as $$
  insert into public.ventas_estado (cuenta, error, error_en) values (p_cuenta, left(p_error, 500), now())
  on conflict (cuenta) do update set error = left(p_error, 500), error_en = now();
$$;

-- Artículos vendidos en los últimos 3 días que todavía no tienen tipo (para traer los artículos antes de 6 horas).
create function public.ventas_articulos_faltan(p_cuenta text) returns integer
language sql stable security definer set search_path = '' as $$
  select count(distinct (d->>'articulo'))::int
  from public.ventas_remisiones r cross join lateral jsonb_array_elements(r.detalles) d
  where r.cuenta = p_cuenta and r.fecha > now() - interval '3 days'
    and not exists (select 1 from public.ventas_articulos a where a.cuenta = p_cuenta and a.articulo = (d->>'articulo')::int);
$$;

-- "Actualizar ahora": cualquier usuario con el módulo Datos en esa cuenta.
create function public.ventas_actualizar(p_cuenta text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (p_cuenta = any (public.app_cuentas_visibles('resumen'))) then raise exception 'Sin acceso a esta cuenta'; end if;
  perform public.ventas_llamar('accion=refrescar&cuenta=' || p_cuenta);
end $$;

-- ¿Cuenta como artículo vendido? No: servicios ni flete.
create function public.ventas_es_articulo(p_servicio boolean, p_descripcion text) returns boolean
language sql immutable set search_path = '' as $$
  select not coalesce(p_servicio, false) and coalesce(p_descripcion, '') !~* '\mflete\M';
$$;

-- Lo que muestra la pantalla para un rango de días (hora local de la cuenta): resumen por artículo y las ventas.
-- p_limite: cuántas ventas listar (las más recientes); el resumen siempre cuenta todas las del rango.
create function public.ventas_tablero(p_cuenta text, p_desde date, p_hasta date, p_limite integer default 300) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare off integer;
begin
  if not (p_cuenta = any (public.app_cuentas_visibles('resumen'))) then return null; end if;
  select coalesce(tz_offset_min, 0) into off from public.effi_accounts where slug = p_cuenta;
  return (
    with v as (
      select r.* from public.ventas_remisiones r
      where r.cuenta = p_cuenta and r.vigente
        and (r.fecha + make_interval(mins => off))::date between p_desde and p_hasta
    ), l as (
      select v.sucursal, v.id, (d->>'articulo')::int as articulo, d->>'descripcion' as descripcion,
        coalesce((d->>'cantidad')::numeric, 0) as cantidad,
        coalesce(a.combo, false) as combo, a.tipo
      from v cross join lateral jsonb_array_elements(v.detalles) d
      left join public.ventas_articulos a on a.cuenta = p_cuenta and a.articulo = (d->>'articulo')::int
      where public.ventas_es_articulo(a.servicio, d->>'descripcion')
    )
    select jsonb_build_object(
      'estado', (select jsonb_build_object('ventas_en', ventas_en, 'articulos_en', articulos_en, 'historia_en', historia_en,
          'error', error, 'error_en', error_en) from public.ventas_estado where cuenta = p_cuenta),
      'totales', jsonb_build_object(
        'ventas', (select count(*) from v),
        'unidades', (select coalesce(sum(cantidad), 0) from l),
        'combos', (select coalesce(sum(cantidad), 0) from l where combo),
        'individuales', (select coalesce(sum(cantidad), 0) from l where not combo),
        'valor', (select coalesce(sum(total), 0) from v)),
      'articulos', coalesce((select jsonb_agg(x order by (x->>'unidades')::numeric desc, x->>'descripcion') from (
          select jsonb_build_object('articulo', articulo, 'descripcion', max(descripcion), 'combo', bool_or(combo),
            'tipo', max(tipo), 'unidades', sum(cantidad), 'ventas', count(distinct (sucursal, id))) x
          from l group by articulo) s), '[]'::jsonb),
      'ventas', coalesce((select jsonb_agg(jsonb_build_object(
          'sucursal', s.sucursal, 'id', s.id, 'fecha', s.fecha, 'cliente', s.cliente, 'ciudad', s.ciudad,
          'pedido', s.pedido, 'total', s.total,
          'unidades', (select coalesce(sum(cantidad), 0) from l where l.sucursal = s.sucursal and l.id = s.id),
          'lineas', coalesce((select jsonb_agg(jsonb_build_object('articulo', articulo, 'descripcion', descripcion,
              'cantidad', cantidad, 'combo', combo)) from l where l.sucursal = s.sucursal and l.id = s.id), '[]'::jsonb)
        ) order by s.fecha desc)
        from (select * from v order by fecha desc limit greatest(1, least(coalesce(p_limite, 300), 2000))) s), '[]'::jsonb)
    )
  );
end $$;

revoke all on function public.ventas_llamar(text) from public, anon, authenticated;
revoke all on function public.ventas_ingest(text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.ventas_guardar_articulos(text, jsonb) from public, anon, authenticated;
revoke all on function public.ventas_error(text, text) from public, anon, authenticated;
revoke all on function public.ventas_articulos_faltan(text) from public, anon, authenticated;
revoke all on function public.ventas_actualizar(text) from public, anon;
revoke all on function public.ventas_tablero(text, date, date, integer) from public, anon;
grant execute on function public.ventas_ingest(text, jsonb, boolean) to service_role;
grant execute on function public.ventas_guardar_articulos(text, jsonb) to service_role;
grant execute on function public.ventas_error(text, text) to service_role;
grant execute on function public.ventas_articulos_faltan(text) to service_role;
grant execute on function public.ventas_actualizar(text) to authenticated;
grant execute on function public.ventas_tablero(text, date, date, integer) to authenticated;

-- Cada 10 minutos, para las tiendas activas (la función decide si toca carga larga o artículos).
select cron.schedule('ventas-articulos', '*/10 * * * *', $c$
  select public.ventas_llamar('accion=refrescar') where exists (select 1 from public.effi_accounts where activa and tipo = 'tienda');
$c$);
