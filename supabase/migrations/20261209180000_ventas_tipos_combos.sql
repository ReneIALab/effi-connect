-- 🧾 Ventas por artículo: tipos de artículo cuando la API key no puede leer el recurso articulo de Effi.
-- - La API key del panel recibe "HTTP 403" al pedir articulo. Por eso se cargan aquí los 85 combos de Effi
--   (tipo "Producto terminado combo", leídos el 2026-12-09) para la cuenta RENE_CHARDON_CO.
-- - Un artículo sin tipo guardado cuenta como combo si su nombre dice combo, kit o pack; si no, individual.
-- - La función ventas ya no marca error por ese 403: solo vuelve a intentar cada 6 horas.

create function public.ventas_parece_combo(p_descripcion text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_descripcion, '') ~* '\m(combo|kit|pack)\M';
$$;
revoke all on function public.ventas_parece_combo(text) from public, anon;
grant execute on function public.ventas_parece_combo(text) to authenticated, service_role;

insert into public.ventas_articulos (cuenta, articulo, descripcion, tipo, combo, servicio)
select c.slug, x.articulo, x.descripcion, 'Producto terminado combo', true, false
from public.effi_accounts c
cross join (values
  (28, 'Mega combo aclarador'),
  (29, 'KIT ACLARADOR'),
  (30, 'Shampoo Rocío de Oro 500ml pack x 3'),
  (31, 'Loción Aclaradora Rocío de Oro 150 ml Pack X 3'),
  (32, 'KIT MATIZANTE'),
  (35, 'KIT DE BRONCEO #WeLoveGlow'),
  (37, 'KIT ACEITE REVITALIZADOR'),
  (39, 'KIT ROCIO DE ORO + BRONCEADOR MINI (60ml)'),
  (42, 'Crema Depilatoria Roció de Oro Paquete X 3 unidades de 30 ml c/u'),
  (50, 'Kit de aclarado natural'),
  (51, 'COMBO SHAMPOO + MASCARILLA'),
  (56, 'KIT DE BRONCEO SUN LOVERS'),
  (59, 'ACEITE BRONCEADOR CANELA X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML'),
  (62, 'KIT SKIN CARE KIT AGUA DE ROSAS + CREMA CORPORAL 240ML'),
  (64, 'ACEITE BRONCEADOR COCO X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML'),
  (67, 'KIT RESTAURADOR'),
  (71, 'ACEITE BRONCEADOR CON CANNABIS X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML'),
  (85, 'KIT GEL TONIFICANTE FRIO + GEL MOLDEADOR CALIENTE'),
  (98, 'TRATAMIENTO RENOVACIÓN EXTREMA GRATIS SHAMPOO CUIDADO INTENSIVO'),
  (100, 'Kit Rubios Extremos + gratis 2 cremas depilatorias x 30 ml c/u'),
  (102, 'TÓNICO FACIAL AGUA DE ROSAS Pack x 3'),
  (106, 'Cuidado Capilar Combo Cabello Oscuro GRATIS Mini Plancha para el cabello'),
  (108, 'KIT FOR MEN'),
  (110, 'Mantequilla Corporal Rocío de Oro PROMOCIÓN LLEVA 2 X 44.850'),
  (112, 'GRATIS Mantequilla Corporal Roció de Oro por la compra de Tratamiento Renovación extrema'),
  (115, 'GRATIS BOLSA PLAYERA POR LA COMPRA DE ACEITE BRONCEADOR CANELA X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML + CREMA'),
  (116, 'GRATIS BOLSA PLAYERA POR LA COMPRA DE BRONCEADOR COCO X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML + CREMA DEPILATOR'),
  (117, 'GRATIS BOLSA PLAYERA POR LA COMPRA DE ACEITE BRONCEADOR CON CANNABIS X 250 ML + LOCIÓN ACLARADORA ROCÍO DE ORO 150 ML +'),
  (118, 'MANTEQUILLA CORPORAL (200ML) + AGUA DE ROSAS (250ML) GRATIS POMO DE ALGODÓN  + SHAMPOO CUIDADO COLOR (250ML)'),
  (128, 'Kit Fitness'),
  (129, 'Kit Fortalecedor'),
  (130, 'Kit protección keratina para cabellos claros'),
  (131, 'Kit protección keratina para cabellos oscuros'),
  (132, 'Descuento kit aclarador adulto + shampoo kids1000ML'),
  (135, 'Kit Halloween'),
  (136, 'Aterrador Combo Rocío de Oro'),
  (137, 'Crema Autobronceadora Rocío de Oro GRATIS crema depilatoria x 100 ml'),
  (139, 'GRATIS Rocío de Oro Spray x 60 ml por la compra Tratamiento Repolarizador Renovación Extrema Y Splash Capilar'),
  (141, 'Combo Cuidado Capilar'),
  (142, 'Combo Cuidado Intensivo Capilar GRATIS Loción Rocío de Oro x 60ml'),
  (144, 'Kit Aclarador Recargado'),
  (145, 'Loción Aclaradora Rocío de Oro 150 ml Pack x  6 unidades'),
  (146, 'Pack x 3 Shampoo KIDS Rocío de Oro Sin Lagrimas x 500 ml'),
  (147, 'Pack x 2 Shampoo KIDS Rocío de Oro Sin Lagrimas x 1000 m'),
  (148, 'Mega Caja Mágica'),
  (151, 'Kit Bronceado Perfecto de Coco'),
  (152, 'Kit Bronceado Perfecto de Canela'),
  (153, 'Kit Bronceado Perfecto de Cannabis'),
  (156, 'Kit Restaurador Matizante'),
  (169, 'Combo cuidado Kids GRATIS Shampoo relajante'),
  (171, 'Kit Aclarado natural + exfoliante'),
  (173, '12 Unidades de Gotas Azules René Chardon x 20 ml'),
  (183, 'Kit Aclarado for Kids Shampoo de manzanillañ 630'),
  (184, 'Kit Aclarado for Kids Shampoo relajante'),
  (186, 'Kit Aclarado for Kids Shampoo de manzanilla 630 sin RC'),
  (187, 'Kit Protector Matizante'),
  (189, 'Kit Cuidado kids 630'),
  (193, 'Kit de Cuidado Capilar Brillo y Frescura manzanilla'),
  (194, 'Kit de Cuidado Capilar Brillo y Frescura lavanda'),
  (206, 'Loción Kids + Splash'),
  (207, 'Pack x 3 Loción Kids'),
  (208, 'Shampoo kids x 630 + Loción Aclaradora kids'),
  (209, 'Pack Shampoo Kids 630 + Mascarilla Kids'),
  (210, 'Shampoo Kids 630 + Mascarilla'),
  (211, 'Kit Shampoo Mamá e Hijos'),
  (212, 'Combo Piel Saludable'),
  (213, 'Combo Cuidado Extremo'),
  (224, 'Kit  Madre e hijos'),
  (228, 'PACK X 3 GOTAS AZULES X 20 ML'),
  (229, 'PACK X 3 ROCIO DE ORO SPRAY X 60 ML'),
  (234, 'COMBO ESPECIAL NIÑOS 630'),
  (235, 'COMBO FULL NIÑOS'),
  (247, 'Kit Fortalecimiento'),
  (250, 'Kit aclarador + Sérum capilar'),
  (251, 'Combo Solar Rocío de Oro'),
  (253, 'KIT CRECIMIENTO y FORTALECIMIENTO CAPILAR'),
  (255, 'COMBO FULL NIÑOS HALLOWEEN'),
  (256, 'Combo Basic Kids - 630'),
  (257, 'Combo sol y playa'),
  (258, 'Combo Aclarado termoprotector'),
  (259, 'Combo Cuidado Romero'),
  (260, 'Combo Aclarador'),
  (261, 'Combo Matizante'),
  (262, 'Combo Termoprotector Capilar'),
  (264, '3 unidades Shampoo KIDS  500 + 130 ml gratis')
) as x(articulo, descripcion)
where c.slug = 'RENE_CHARDON_CO'
on conflict (cuenta, articulo) do update set descripcion = excluded.descripcion, tipo = excluded.tipo,
  combo = true, servicio = false;

update public.ventas_estado set error = null, error_en = null where error ~ '^articulo HTTP 403';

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
