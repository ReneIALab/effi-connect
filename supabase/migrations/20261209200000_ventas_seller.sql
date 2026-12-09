-- 🧾 Ventas por artículo: quién vendió cada venta.
-- - Las ventas de Sellers traen en Effi el campo "vendedor" de la remisión (nombre_vendedor). Las de Shopify no traen
--   vendedor pero sí la tienda (nombre_ecommerce). ventas_quien da el nombre a mostrar: la seller, "Shopify" u otra tienda.
-- - Se vuelve a cargar la historia (90 días) para llenar el vendedor de las ventas ya guardadas.

alter table public.ventas_remisiones add column vendedor text, add column tienda text;

create function public.ventas_quien(p_vendedor text, p_tienda text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(p_vendedor, case when p_tienda ~* 'shopify' then 'Shopify' else p_tienda end, 'Sin vendedor');
$$;
revoke all on function public.ventas_quien(text, text) from public, anon;
grant execute on function public.ventas_quien(text, text) to authenticated, service_role;

create or replace function public.ventas_ingest(p_cuenta text, p_paginas jsonb, p_historia boolean default false) returns integer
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
      nullif(trim(x->>'nombre_vendedor'), '') as vendedor,
      nullif(trim(x->>'nombre_ecommerce'), '') as tienda,
      (x->>'total')::numeric as total,
      (x->>'vigente') = '1' as vigente,
      coalesce((select jsonb_agg(jsonb_build_object(
          'articulo', (d->>'articulo')::int, 'descripcion', d->>'descripcion', 'cantidad', (d->>'cantidad')::numeric))
        from jsonb_array_elements(coalesce(x->'lista_detalles', '[]'::jsonb)) d
        where (d->>'articulo') ~ '^\d+$'), '[]'::jsonb) as detalles
    from r
    where (x->>'id') ~ '^\d+$' and x->>'fecha_trans' is not null
  )
  insert into public.ventas_remisiones as a (cuenta, sucursal, id, fecha, cliente, ciudad, pedido, vendedor, tienda, total, vigente, detalles, visto_en)
  select p_cuenta, sucursal, id, fecha, cliente, ciudad, pedido, vendedor, tienda, total, vigente, detalles, now() from filas
  on conflict (cuenta, sucursal, id) do update set
    fecha = excluded.fecha, cliente = excluded.cliente, ciudad = excluded.ciudad, pedido = excluded.pedido,
    vendedor = excluded.vendedor, tienda = excluded.tienda,
    total = excluded.total, vigente = excluded.vigente, detalles = excluded.detalles, visto_en = now();
  get diagnostics n = row_count;
  insert into public.ventas_estado (cuenta, ventas_en, historia_en, error)
  values (p_cuenta, now(), case when p_historia then now() end, null)
  on conflict (cuenta) do update set ventas_en = now(), error = null,
    historia_en = case when p_historia then now() else ventas_estado.historia_en end;
  return n;
end $$;

update public.ventas_estado set historia_en = null;

create or replace function public.ventas_tablero(p_cuenta text, p_desde date, p_hasta date, p_limite integer default 300) returns jsonb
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
        coalesce(a.combo, public.ventas_parece_combo(d->>'descripcion')) as combo,
        coalesce(a.tipo, case when public.ventas_parece_combo(d->>'descripcion') then 'Combo (por el nombre)' end) as tipo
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
      'vendedores', coalesce((select jsonb_agg(x order by (x->>'valor')::numeric desc) from (
          select jsonb_build_object('quien', public.ventas_quien(v.vendedor, v.tienda), 'seller', bool_or(v.vendedor is not null),
            'ventas', count(*), 'valor', coalesce(sum(v.total), 0),
            'unidades', coalesce(sum((select sum(l.cantidad) from l where l.sucursal = v.sucursal and l.id = v.id)), 0)) x
          from v group by public.ventas_quien(v.vendedor, v.tienda)) s), '[]'::jsonb),
      'articulos', coalesce((select jsonb_agg(x order by (x->>'unidades')::numeric desc, x->>'descripcion') from (
          select jsonb_build_object('articulo', articulo, 'descripcion', max(descripcion), 'combo', bool_or(combo),
            'tipo', max(tipo), 'unidades', sum(cantidad), 'ventas', count(distinct (sucursal, id))) x
          from l group by articulo) s), '[]'::jsonb),
      'ventas', coalesce((select jsonb_agg(jsonb_build_object(
          'sucursal', s.sucursal, 'id', s.id, 'fecha', s.fecha, 'cliente', s.cliente, 'ciudad', s.ciudad,
          'pedido', s.pedido, 'vendedor', s.vendedor, 'tienda', s.tienda, 'quien', public.ventas_quien(s.vendedor, s.tienda), 'total', s.total,
          'unidades', (select coalesce(sum(cantidad), 0) from l where l.sucursal = s.sucursal and l.id = s.id),
          'lineas', coalesce((select jsonb_agg(jsonb_build_object('articulo', articulo, 'descripcion', descripcion,
              'cantidad', cantidad, 'combo', combo)) from l where l.sucursal = s.sucursal and l.id = s.id), '[]'::jsonb)
        ) order by s.fecha desc)
        from (select * from v order by fecha desc limit greatest(1, least(coalesce(p_limite, 300), 2000))) s), '[]'::jsonb)
    )
  );
end $$;
