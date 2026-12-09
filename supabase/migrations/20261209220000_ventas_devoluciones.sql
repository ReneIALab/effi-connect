-- 🧾 Ventas por artículo: devoluciones de venta.
-- - Devoluciones = recurso devolucion_v de Effi (total con IVA, e IVA), por la fecha de la devolución.
-- - Se vuelve a cargar la historia (90 días) para traer las devoluciones.

create table public.ventas_devoluciones (
  cuenta text not null references public.effi_accounts (slug),
  sucursal integer not null,
  id integer not null,
  fecha timestamptz not null,
  remision_sucursal integer,
  remision_id integer,
  cliente text,
  total numeric not null default 0,
  iva numeric not null default 0,
  vigente boolean not null,
  visto_en timestamptz not null default now(),
  primary key (cuenta, sucursal, id)
);
create index ventas_devoluciones_fecha on public.ventas_devoluciones (cuenta, fecha desc);
alter table public.ventas_devoluciones enable row level security;
create policy ventas_devoluciones_leer on public.ventas_devoluciones for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('resumen'))::text[]));

-- Guarda devoluciones (respuestas crudas de api/devolucion_v, una o varias páginas).
create function public.ventas_devoluciones_ingest(p_cuenta text, p_paginas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.ventas_devoluciones as a (cuenta, sucursal, id, fecha, remision_sucursal, remision_id, cliente, total, iva, vigente, visto_en)
  select distinct on ((x->>'sucursal')::int, (x->>'id')::int)
    p_cuenta, (x->>'sucursal')::int, (x->>'id')::int, ((x->>'fecha_trans') || '+00')::timestamptz,
    nullif(x->>'sucursal_remision_v', '')::int, nullif(x->>'id_remision_v', '')::int, x->>'nombre_cliente',
    coalesce((x->>'total')::numeric, 0), coalesce((x->>'impuestos')::numeric, 0), (x->>'vigente') = '1', now()
  from jsonb_array_elements(p_paginas) p, jsonb_array_elements(coalesce(p->'data', '[]'::jsonb)) x
  where (x->>'id') ~ '^\d+$' and (x->>'sucursal') ~ '^\d+$' and x->>'fecha_trans' is not null
  on conflict (cuenta, sucursal, id) do update set fecha = excluded.fecha, remision_sucursal = excluded.remision_sucursal,
    remision_id = excluded.remision_id, cliente = excluded.cliente, total = excluded.total, iva = excluded.iva,
    vigente = excluded.vigente, visto_en = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.ventas_devoluciones_ingest(text, jsonb) from public, anon, authenticated;
grant execute on function public.ventas_devoluciones_ingest(text, jsonb) to service_role;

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
    ), dv as (
      select d.* from public.ventas_devoluciones d
      where d.cuenta = p_cuenta and d.vigente
        and (d.fecha + make_interval(mins => off))::date between p_desde and p_hasta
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
          'sin_guia', count(*) filter (where flete_guia is null),
          'devoluciones', (select coalesce(sum(total), 0) from dv),
          'devoluciones_iva', (select coalesce(sum(iva), 0) from dv),
          'devoluciones_n', (select count(*) from dv)) from v),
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
