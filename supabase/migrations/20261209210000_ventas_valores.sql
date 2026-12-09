-- 🧾 Ventas por artículo: el valor de las ventas discriminado (solo remisiones de venta).
-- - Venta total = total de la remisión. Valor bruto = bruto de la remisión sin la línea de flete (artículo 27 o "Flete...").
-- - Valor IVA = impuestos. Descuentos = descuento. Flete cobrado = la línea de flete de la remisión (lo que paga el cliente).
-- - Valor flete = valor_flete_guia (lo que cobra la transportadora por la guía). Asumido = flete de la guía menos el
--   cobrado, cuando es mayor (por venta; si se cobró más que la guía, el asumido es 0).
-- - Se vuelve a cargar la historia (90 días) para llenar los valores de las ventas ya guardadas.

alter table public.ventas_remisiones
  add column bruto numeric not null default 0,
  add column descuento numeric not null default 0,
  add column iva numeric not null default 0,
  add column flete_cobrado numeric not null default 0,
  add column flete_guia numeric;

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
      coalesce((x->>'bruto')::numeric, 0) as bruto,
      coalesce((x->>'descuento')::numeric, 0) as descuento,
      coalesce((x->>'impuestos')::numeric, 0) as iva,
      coalesce((select sum(coalesce((d->>'p_venta')::numeric, 0) * coalesce((d->>'cantidad')::numeric, 0))
        from jsonb_array_elements(coalesce(x->'lista_detalles', '[]'::jsonb)) d
        where d->>'articulo' = '27' or coalesce(d->>'descripcion', '') ~* '^\s*flete'), 0) as flete_cobrado,
      nullif(x->>'valor_flete_guia', '')::numeric as flete_guia,
      (x->>'vigente') = '1' as vigente,
      coalesce((select jsonb_agg(jsonb_build_object(
          'articulo', (d->>'articulo')::int, 'descripcion', d->>'descripcion', 'cantidad', (d->>'cantidad')::numeric))
        from jsonb_array_elements(coalesce(x->'lista_detalles', '[]'::jsonb)) d
        where (d->>'articulo') ~ '^\d+$'), '[]'::jsonb) as detalles
    from r
    where (x->>'id') ~ '^\d+$' and x->>'fecha_trans' is not null
  )
  insert into public.ventas_remisiones as a (cuenta, sucursal, id, fecha, cliente, ciudad, pedido, vendedor, tienda, total, bruto, descuento, iva, flete_cobrado, flete_guia, vigente, detalles, visto_en)
  select p_cuenta, sucursal, id, fecha, cliente, ciudad, pedido, vendedor, tienda, total, bruto, descuento, iva, flete_cobrado, flete_guia, vigente, detalles, now() from filas
  on conflict (cuenta, sucursal, id) do update set
    fecha = excluded.fecha, cliente = excluded.cliente, ciudad = excluded.ciudad, pedido = excluded.pedido,
    vendedor = excluded.vendedor, tienda = excluded.tienda,
    total = excluded.total, bruto = excluded.bruto, descuento = excluded.descuento, iva = excluded.iva,
    flete_cobrado = excluded.flete_cobrado, flete_guia = excluded.flete_guia, vigente = excluded.vigente, detalles = excluded.detalles, visto_en = now();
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
      -- Valor bruto = productos sin el flete cobrado. Venta total = bruto + flete cobrado - descuentos + IVA.
      'valores', (select jsonb_build_object(
          'total', coalesce(sum(total), 0),
          'bruto', coalesce(sum(bruto - flete_cobrado), 0),
          'iva', coalesce(sum(iva), 0),
          'descuento', coalesce(sum(descuento), 0),
          'flete_cobrado', coalesce(sum(flete_cobrado), 0),
          'flete', coalesce(sum(flete_guia), 0),
          'flete_asumido', coalesce(sum(greatest(flete_guia - flete_cobrado, 0)), 0),
          'sin_guia', count(*) filter (where flete_guia is null)) from v),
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
          'bruto', s.bruto - s.flete_cobrado, 'descuento', s.descuento, 'iva', s.iva, 'flete_cobrado', s.flete_cobrado,
          'flete', s.flete_guia, 'flete_asumido', greatest(s.flete_guia - s.flete_cobrado, 0),
          'unidades', (select coalesce(sum(cantidad), 0) from l where l.sucursal = s.sucursal and l.id = s.id),
          'lineas', coalesce((select jsonb_agg(jsonb_build_object('articulo', articulo, 'descripcion', descripcion,
              'cantidad', cantidad, 'combo', combo)) from l where l.sucursal = s.sucursal and l.id = s.id), '[]'::jsonb)
        ) order by s.fecha desc)
        from (select * from v order by fecha desc limit greatest(1, least(coalesce(p_limite, 300), 2000))) s), '[]'::jsonb)
    )
  );
end $$;
