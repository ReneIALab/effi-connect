-- 🧾 Ventas por artículo: valor neto.
-- Valor neto (sin IVA, el IVA es de la DIAN) = valor bruto de productos - descuentos - devoluciones (productos sin IVA)
--   + flete cobrado (sin lo devuelto) - valor de las guías. Una devolución se reparte en proporción a la venta
--   (devolución / total); hoy todas son devoluciones completas ("Devolución a origen").

create or replace function public.ventas_parte_devuelta(p_devolucion numeric, p_total numeric) returns numeric
language sql immutable set search_path = '' as $$
  select case when coalesce(p_total, 0) <= 0 then 0 else least(greatest(coalesce(p_devolucion, 0) / p_total, 0), 1) end
$$;
revoke all on function public.ventas_parte_devuelta(numeric, numeric) from public, anon;
grant execute on function public.ventas_parte_devuelta(numeric, numeric) to authenticated, service_role;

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
          'sin_guia', count(*) filter (where flete_guia is null),
          'devoluciones', coalesce(sum(devolucion), 0),
          'devoluciones_n', count(*) filter (where devolucion > 0),
          -- Parte devuelta de cada venta (devolución / total): productos sin IVA y flete cobrado que se devolvieron.
          'devolucion_productos', coalesce(sum((bruto - flete_cobrado - descuento) * public.ventas_parte_devuelta(devolucion, total)), 0),
          'devolucion_flete', coalesce(sum(flete_cobrado * public.ventas_parte_devuelta(devolucion, total)), 0),
          -- Valor neto (sin IVA) = productos - descuentos - devoluciones + flete cobrado no devuelto - valor de las guías.
          'neto', coalesce(sum((bruto - descuento) * (1 - public.ventas_parte_devuelta(devolucion, total)) - coalesce(flete_guia, 0)), 0)) from v),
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
          'flete', s.flete_guia, 'flete_asumido', greatest(s.flete_guia - s.flete_cobrado, 0), 'devolucion', s.devolucion,
          'unidades', (select coalesce(sum(cantidad), 0) from l where l.sucursal = s.sucursal and l.id = s.id),
          'lineas', coalesce((select jsonb_agg(jsonb_build_object('articulo', articulo, 'descripcion', descripcion,
              'cantidad', cantidad, 'combo', combo)) from l where l.sucursal = s.sucursal and l.id = s.id), '[]'::jsonb)
        ) order by s.fecha desc)
        from (select * from v order by fecha desc limit greatest(1, least(coalesce(p_limite, 300), 2000))) s), '[]'::jsonb)
    )
  );
end $$;
