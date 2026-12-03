-- 📦 Despachos por bodega: para tiendas que despachan desde varias bodegas (p. ej. una por ciudad).
--
-- - Inventario: la bodega lo lleva en una hoja de cálculo. El dueño pega el enlace CSV publicado de esa hoja (o de una
--   copia con IMPORTRANGE) y la función `despachos` la lee cada 10 minutos (despachos_stock). Encabezado esperado: una
--   columna ID (id del artículo en Effi) y una columna por bodega (BOGOTA, CALI, MEDELLIN...).
-- - Remisiones sin guía: cada 2 minutos se traen las remisiones de venta de los últimos 5 días (despachos_remisiones).
-- - Reglas aprendidas de las guías de los últimos 30 días (despachos_config.reglas): qué remitente (bodega) despacha a
--   cada departamento, y servicio y forma de pago de cada transportadora. Los remitentes cuyo nombre coincide con una
--   columna de la hoja son las bodegas.
-- - "Generar guía": despachos_generar marca la remisión y llama a despachos?accion=generar, que crea la guía en Effi
--   con el remitente de la bodega elegida y guarda el resultado.
-- Nada de esto cambia el inventario de Effi.

create table public.despachos_config (
  cuenta text primary key references public.effi_accounts (slug),
  url_inventario text,
  inventario_en timestamptz,
  inventario_error text,
  reglas jsonb,
  reglas_en timestamptz,
  remisiones_en timestamptz,
  remisiones_error text,
  actualizado_por text,
  actualizado_en timestamptz not null default now()
);

create table public.despachos_stock (
  cuenta text not null references public.effi_accounts (slug),
  bodega text not null,          -- nombre de la columna en la hoja (BOGOTA, CALI...)
  articulo integer not null,
  nombre text,
  stock numeric not null default 0,
  primary key (cuenta, bodega, articulo)
);

create table public.despachos_remisiones (
  cuenta text not null references public.effi_accounts (slug),
  sucursal integer not null,
  id integer not null,
  fecha timestamptz,
  cliente_codigo text,
  cliente text,
  telefono text,
  pais integer,
  provincia integer,
  nombre_provincia text,
  ciudad integer,
  nombre_ciudad text,
  direccion text,
  total numeric,
  pdte_cobro numeric,
  pedido text,
  centro_costos integer,
  detalles jsonb,                -- [{articulo, descripcion, cantidad}]
  vigente boolean,
  id_guia integer,
  guia text,
  visto_en timestamptz not null default now(),
  envio_estado text check (envio_estado in ('generando', 'hecha', 'error')),
  envio_intento integer not null default 0,
  envio_remitente integer,
  envio_transportadora integer,
  envio_guia text,
  envio_url text,
  envio_mensaje text,
  envio_datos jsonb,             -- lo enviado y lo respondido por Effi
  envio_por text,
  envio_en timestamptz,
  primary key (cuenta, sucursal, id)
);
create index despachos_remisiones_fecha on public.despachos_remisiones (cuenta, fecha desc);

alter table public.despachos_config enable row level security;
alter table public.despachos_stock enable row level security;
alter table public.despachos_remisiones enable row level security;
create policy despachos_config_leer on public.despachos_config for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('automatizacion'))::text[]));
create policy despachos_stock_leer on public.despachos_stock for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('automatizacion'))::text[]));
create policy despachos_remisiones_leer on public.despachos_remisiones for select to authenticated
  using (cuenta = any ((select public.app_cuentas_visibles('automatizacion'))::text[]));

-- Llama a la función despachos (cron o botones).
create function public.despachos_llamar(p_query text) returns void
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := public.effi_functions_url() || 'despachos?' || p_query,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-sync-token', (select decrypted_secret from vault.decrypted_secrets where name = 'effi_sync_token')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$$;

-- Guarda las remisiones que trae la función (respuestas crudas de api/remision_v). No pisa el resultado de un envío.
create function public.despachos_ingest(p_cuenta text, p_remisiones jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  with r as (
    select x from jsonb_array_elements(p_remisiones) p, jsonb_array_elements(p->'data') x
  ), filas as (
    select distinct on ((x->>'sucursal')::int, (x->>'id')::int)
      (x->>'sucursal')::int as sucursal, (x->>'id')::int as id,
      ((x->>'fecha_trans') || '+00')::timestamptz as fecha,
      x->>'cliente' as cliente_codigo, x->>'nombre_cliente' as cliente, x->>'telefono_cliente' as telefono,
      (x->>'pais_cliente')::int as pais, (x->>'provincia_cliente')::int as provincia, x->>'nombre_provincia' as nombre_provincia,
      (x->>'ciudad_cliente')::int as ciudad, x->>'nombre_ciudad' as nombre_ciudad, x->>'direccion_cliente' as direccion,
      (x->>'total')::numeric as total, (x->>'pdte_cobro')::numeric as pdte_cobro,
      coalesce(x->>'name_venta_ecommerce', x->>'observacion') as pedido,
      (x->>'centro_costos')::int as centro_costos,
      coalesce((select jsonb_agg(jsonb_build_object('articulo', (d->>'articulo')::int, 'descripcion', d->>'descripcion',
        'cantidad', (d->>'cantidad')::numeric)) from jsonb_array_elements(coalesce(x->'lista_detalles', '[]'::jsonb)) d), '[]'::jsonb) as detalles,
      (x->>'vigente') = '1' as vigente,
      (x->>'id_guia_transporte')::int as id_guia, x->>'guia' as guia
    from r
  )
  insert into public.despachos_remisiones as a (cuenta, sucursal, id, fecha, cliente_codigo, cliente, telefono, pais,
    provincia, nombre_provincia, ciudad, nombre_ciudad, direccion, total, pdte_cobro, pedido, centro_costos, detalles,
    vigente, id_guia, guia, visto_en)
  select p_cuenta, sucursal, id, fecha, cliente_codigo, cliente, telefono, pais, provincia, nombre_provincia, ciudad,
    nombre_ciudad, direccion, total, pdte_cobro, pedido, centro_costos, detalles, vigente, id_guia, guia, now()
  from filas
  on conflict (cuenta, sucursal, id) do update set
    fecha = excluded.fecha, cliente_codigo = excluded.cliente_codigo, cliente = excluded.cliente,
    telefono = excluded.telefono, pais = excluded.pais, provincia = excluded.provincia,
    nombre_provincia = excluded.nombre_provincia, ciudad = excluded.ciudad, nombre_ciudad = excluded.nombre_ciudad,
    direccion = excluded.direccion, total = excluded.total, pdte_cobro = excluded.pdte_cobro, pedido = excluded.pedido,
    centro_costos = excluded.centro_costos, detalles = excluded.detalles, vigente = excluded.vigente,
    id_guia = excluded.id_guia, guia = excluded.guia, visto_en = now();
  get diagnostics n = row_count;
  -- Lo de más de 15 días ya no se muestra: se borra para no llenar el disco.
  delete from public.despachos_remisiones where cuenta = p_cuenta and fecha < now() - interval '15 days';
  update public.despachos_config set remisiones_en = now(), remisiones_error = null where cuenta = p_cuenta;
  return n;
end $$;

-- Reemplaza el inventario de la cuenta con lo que trae la hoja: p_filas = [{bodega, articulo, nombre, stock}].
create function public.despachos_guardar_stock(p_cuenta text, p_filas jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  delete from public.despachos_stock where cuenta = p_cuenta;
  insert into public.despachos_stock (cuenta, bodega, articulo, nombre, stock)
  select distinct on (f->>'bodega', (f->>'articulo')::int) p_cuenta, f->>'bodega', (f->>'articulo')::int, f->>'nombre',
    coalesce((f->>'stock')::numeric, 0)
  from jsonb_array_elements(p_filas) f
  where f->>'bodega' is not null and (f->>'articulo') ~ '^\d+$';
  get diagnostics n = row_count;
  update public.despachos_config set inventario_en = now(), inventario_error = null where cuenta = p_cuenta;
  return n;
end $$;

create function public.despachos_guardar_reglas(p_cuenta text, p_reglas jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.despachos_config set reglas = p_reglas, reglas_en = now() where cuenta = p_cuenta;
$$;

create function public.despachos_error(p_cuenta text, p_tipo text, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.despachos_config set
    inventario_error = case when p_tipo = 'inventario' then left(p_error, 500) else inventario_error end,
    remisiones_error = case when p_tipo = 'remisiones' then left(p_error, 500) else remisiones_error end
  where cuenta = p_cuenta;
$$;

-- Resultado de "Generar guía".
create function public.despachos_resultado(p_cuenta text, p_sucursal integer, p_id integer, p_ok boolean, p_guia text,
  p_url text, p_mensaje text, p_datos jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.despachos_remisiones set
    envio_estado = case when p_ok then 'hecha' else 'error' end,
    envio_guia = p_guia, envio_url = p_url, envio_mensaje = left(p_mensaje, 1000), envio_datos = p_datos, envio_en = now(),
    guia = case when p_ok then coalesce(p_guia, guia) else guia end
  where cuenta = p_cuenta and sucursal = p_sucursal and id = p_id;
$$;

-- El dueño activa Despachos en una cuenta (o cambia el enlace de la hoja) y se carga todo de una vez.
create function public.despachos_activar(p_cuenta text, p_url text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_es_owner() then raise exception 'Solo el dueño puede configurar Despachos'; end if;
  if p_url is not null and p_url <> '' and p_url !~ '^https://docs\.google\.com/' then
    raise exception 'El enlace debe ser de Google Sheets (https://docs.google.com/...)';
  end if;
  insert into public.despachos_config (cuenta, url_inventario, actualizado_por, actualizado_en)
  values (p_cuenta, nullif(p_url, ''), (select email from auth.users where id = auth.uid()), now())
  on conflict (cuenta) do update set url_inventario = excluded.url_inventario, inventario_en = null,
    actualizado_por = excluded.actualizado_por, actualizado_en = now();
  perform public.despachos_llamar('accion=refrescar&todo=1&cuenta=' || p_cuenta);
end $$;

-- "Actualizar ahora": cualquier usuario con el módulo.
create function public.despachos_actualizar(p_cuenta text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (p_cuenta = any (public.app_cuentas_visibles('automatizacion'))) then raise exception 'Sin acceso a esta cuenta'; end if;
  perform public.despachos_llamar('accion=refrescar&inventario=1&cuenta=' || p_cuenta);
end $$;

-- "Generar guía" de una remisión desde la bodega (remitente) y transportadora elegidas.
create function public.despachos_generar(p_cuenta text, p_sucursal integer, p_id integer, p_remitente integer,
  p_transportadora integer) returns void
language plpgsql security definer set search_path = '' as $$
declare r record; reglas jsonb;
begin
  if not (p_cuenta = any (public.app_cuentas_visibles('automatizacion'))) then raise exception 'Sin acceso a esta cuenta'; end if;
  select c.reglas into reglas from public.despachos_config c where c.cuenta = p_cuenta;
  if reglas is null or reglas->'bodegas'->(p_remitente::text) is null then raise exception 'Esa bodega no está en las reglas'; end if;
  if reglas->'transportes'->(p_transportadora::text) is null then raise exception 'Esa transportadora no está en las reglas'; end if;
  select * into r from public.despachos_remisiones where cuenta = p_cuenta and sucursal = p_sucursal and id = p_id for update;
  if r is null or not r.vigente then raise exception 'La remisión no existe o está anulada'; end if;
  if r.id_guia is not null or r.envio_estado = 'hecha' then raise exception 'La remisión ya tiene guía'; end if;
  if r.envio_estado = 'generando' and r.envio_en > now() - interval '2 minutes' then raise exception 'La guía ya se está generando'; end if;
  update public.despachos_remisiones set envio_estado = 'generando', envio_intento = envio_intento + 1,
    envio_remitente = p_remitente, envio_transportadora = p_transportadora, envio_mensaje = null, envio_guia = null,
    envio_url = null, envio_datos = null, envio_por = (select email from auth.users where id = auth.uid()), envio_en = now()
  where cuenta = p_cuenta and sucursal = p_sucursal and id = p_id;
  perform public.despachos_llamar('accion=generar&cuenta=' || p_cuenta || '&remision=' || p_sucursal || '-' || p_id);
end $$;

-- Todo lo que muestra la pantalla: configuración, reglas, remisiones de 5 días e inventario.
create function public.despachos_tablero(p_cuenta text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (p_cuenta = any (public.app_cuentas_visibles('automatizacion'))) then return null; end if;
  return jsonb_build_object(
    'config', (select jsonb_build_object('url_inventario', case when public.app_es_owner() then url_inventario end,
        'inventario_en', inventario_en, 'inventario_error', inventario_error, 'reglas', reglas, 'reglas_en', reglas_en,
        'remisiones_en', remisiones_en, 'remisiones_error', remisiones_error)
      from public.despachos_config where cuenta = p_cuenta),
    'remisiones', coalesce((select jsonb_agg(jsonb_build_object(
        'sucursal', sucursal, 'id', id, 'fecha', fecha, 'cliente', cliente, 'telefono', telefono, 'provincia', provincia,
        'nombre_provincia', nombre_provincia, 'nombre_ciudad', nombre_ciudad, 'direccion', direccion, 'total', total,
        'pdte_cobro', pdte_cobro, 'pedido', pedido, 'detalles', detalles, 'guia', guia,
        'envio', case when envio_estado is null then null else jsonb_build_object('estado', envio_estado,
          'remitente', envio_remitente, 'transportadora', envio_transportadora, 'guia', envio_guia, 'url', envio_url,
          'mensaje', envio_mensaje, 'por', envio_por, 'en', envio_en) end
      ) order by fecha desc)
      from public.despachos_remisiones
      where cuenta = p_cuenta and vigente and fecha >= now() - interval '5 days'), '[]'::jsonb),
    'stock', coalesce((select jsonb_agg(jsonb_build_object('bodega', bodega, 'articulo', articulo, 'nombre', nombre, 'stock', stock)
      order by articulo, bodega) from public.despachos_stock where cuenta = p_cuenta), '[]'::jsonb)
  );
end $$;

revoke all on function public.despachos_llamar(text) from public, anon, authenticated;
revoke all on function public.despachos_ingest(text, jsonb) from public, anon, authenticated;
revoke all on function public.despachos_guardar_stock(text, jsonb) from public, anon, authenticated;
revoke all on function public.despachos_guardar_reglas(text, jsonb) from public, anon, authenticated;
revoke all on function public.despachos_error(text, text, text) from public, anon, authenticated;
revoke all on function public.despachos_resultado(text, integer, integer, boolean, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.despachos_activar(text, text) from public, anon;
revoke all on function public.despachos_actualizar(text) from public, anon;
revoke all on function public.despachos_generar(text, integer, integer, integer, integer) from public, anon;
revoke all on function public.despachos_tablero(text) from public, anon;
grant execute on function public.despachos_ingest(text, jsonb) to service_role;
grant execute on function public.despachos_guardar_stock(text, jsonb) to service_role;
grant execute on function public.despachos_guardar_reglas(text, jsonb) to service_role;
grant execute on function public.despachos_error(text, text, text) to service_role;
grant execute on function public.despachos_resultado(text, integer, integer, boolean, text, text, text, jsonb) to service_role;
grant execute on function public.despachos_activar(text, text) to authenticated;
grant execute on function public.despachos_actualizar(text) to authenticated;
grant execute on function public.despachos_generar(text, integer, integer, integer, integer) to authenticated;
grant execute on function public.despachos_tablero(text) to authenticated;

-- Cada 2 minutos: remisiones; la función decide si toca también inventario (10 min) y reglas (6 h).
select cron.schedule('despachos', '*/2 * * * *', $c$
  select public.despachos_llamar('accion=refrescar') where exists (select 1 from public.despachos_config);
$c$);
