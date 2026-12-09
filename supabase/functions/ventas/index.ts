// ventas: remisiones de venta de Effi con sus artículos, y el tipo de cada artículo (combo o individual).
//
// POST /functions/v1/ventas?accion=refrescar[&cuenta=X]   (cabecera x-sync-token) ← cron cada 10 minutos o botón
//   Por cada tienda activa: remisiones de los últimos 3 días; la primera vez 90 días y luego 30 días cada 6 horas
//   (anulaciones y cambios), con las devoluciones de venta del mismo periodo. Los artículos (tipo) cada 6 horas o cuando aparece uno que no se conoce.
// No escribe nada en Effi.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const EFFI_API = 'https://effi.com.co/api';
const MIN_GAP_MS = 560;
const DAY_MS = 86_400_000;
const DIAS_CORTO = 3;
const DIAS_PRIMERA = 90;
const DIAS_HISTORIA = 30;
const HISTORIA_HORAS = 6;
const ARTICULOS_HORAS = 6;

// deno-lint-ignore no-explicit-any
type Json = Record<string, any>;

async function sb(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`supabase ${path.split('?')[0]} HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const rpc = (fn: string, body: unknown) =>
  sb(`rpc/${fn}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Effi {
  private ultimo = 0;
  constructor(private key: string) {}
  private async turno() {
    const espera = this.ultimo + MIN_GAP_MS - Date.now();
    if (espera > 0) await sleep(espera);
    this.ultimo = Date.now();
  }
  // Una página cruda (texto) para reenviarla a Postgres sin parsear.
  async pagina(recurso: string, params: Record<string, string | number>): Promise<{ raw: string; paginas: number }> {
    for (let intento = 0; ; intento++) {
      await this.turno();
      const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res = await fetch(`${EFFI_API}/${recurso}?${qs}`, { headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' } });
      const raw = await res.text();
      if (res.status === 429 && intento < 4) { await sleep(1000 * Math.min(30, Number(res.headers.get('retry-after')) || 8)); continue; }
      if (!res.ok || !/^\s*\{\s*"ok"\s*:\s*true/.test(raw)) {
        throw new Error(`${recurso} HTTP ${res.status}: ${raw.match(/"mensaje"\s*:\s*"([^"]*)"/)?.[1] ?? raw.slice(0, 120)}`);
      }
      return { raw, paginas: Number(raw.match(/"total_paginas"\s*:\s*(\d+)/)?.[1] ?? 1) };
    }
  }
}

const viejo = (en: string | null | undefined, horas: number) => !en || Date.now() - Date.parse(en) > horas * 3_600_000;

async function refrescar(solo: string | null) {
  const filtro = solo ? `&slug=eq.${encodeURIComponent(solo)}` : '';
  const cuentas: { slug: string; tz_offset_min: number }[] = await sb(`effi_accounts?select=slug,tz_offset_min&activa=is.true&tipo=eq.tienda${filtro}`);
  if (!cuentas.length) return { cuentas: 0 };
  const keys: { slug: string; api_key: string }[] = await rpc('effi_get_api_keys', {});
  const resumen: Json = {};
  for (const c of cuentas) {
    const r: Json = (resumen[c.slug] = {});
    const key = keys.find((k) => k.slug === c.slug)?.api_key;
    if (!key) { r.error = 'sin API key'; continue; }
    const api = new Effi(key);
    const [estado]: Json[] = await sb(`ventas_estado?cuenta=eq.${c.slug}&select=*`);
    try {
      // 1. Remisiones.
      const dias = !estado?.historia_en ? DIAS_PRIMERA : viejo(estado.historia_en, HISTORIA_HORAS) ? DIAS_HISTORIA : DIAS_CORTO;
      const hoy = Date.now() + (c.tz_offset_min ?? 0) * 60_000;
      const dia = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      let n = 0;
      for (let p = 1, total = 1; p <= total && p <= 60; p++) {
        const pg = await api.pagina('remision_v', { desde: dia(hoy - dias * DAY_MS), hasta: dia(hoy + DAY_MS), por_pagina: 100, pagina: p });
        total = pg.paginas;
        const ultima = p >= total || p >= 60;
        n += await rpc('ventas_ingest', `{"p_cuenta":${JSON.stringify(c.slug)},"p_paginas":[${pg.raw}],"p_historia":${ultima && dias > DIAS_CORTO}}`);
      }
      r.remisiones = { dias, filas: n };

      // 1b. Devoluciones de venta del mismo periodo . Sin permiso en Effi: se sigue sin ellas.
      try {
        let m = 0;
        for (let p = 1, total = 1; p <= total && p <= 20; p++) {
          const pg = await api.pagina('devolucion_v', { desde: dia(hoy - dias * DAY_MS), hasta: dia(hoy + DAY_MS), por_pagina: 100, pagina: p });
          total = pg.paginas;
          m += await rpc('ventas_devoluciones_ingest', `{"p_cuenta":${JSON.stringify(c.slug)},"p_paginas":[${pg.raw}]}`);
        }
        r.devoluciones = m;
      } catch (e) {
        if (!/HTTP 403/.test(String(e))) throw e;
        r.devoluciones = 'sin permiso (403)';
      }

      // 2. Artículos: cada 6 horas o si hay ventas con artículos sin tipo.
      // (Si faltan tipos, a lo sumo una vez por hora.)
      const faltan = !viejo(estado?.articulos_en, ARTICULOS_HORAS) && viejo(estado?.articulos_en, 1) &&
        (await sb(`rpc/ventas_articulos_faltan`, { method: 'POST', body: JSON.stringify({ p_cuenta: c.slug }) })) > 0;
      if (viejo(estado?.articulos_en, ARTICULOS_HORAS) || faltan) {
        let m = 0;
        try {
          for (let p = 1, total = 1; p <= total && p <= 30; p++) {
            const pg = await api.pagina('articulo', { por_pagina: 100, pagina: p });
            total = pg.paginas;
            m += await rpc('ventas_guardar_articulos', `{"p_cuenta":${JSON.stringify(c.slug)},"p_paginas":[${pg.raw}]}`);
          }
          r.articulos = m;
        } catch (e) {
          // La API key no puede leer artículos: se usan los tipos ya guardados y el nombre. Se reintenta en 6 horas.
          if (!/HTTP 403/.test(String(e))) throw e;
          await rpc('ventas_guardar_articulos', { p_cuenta: c.slug, p_paginas: [] });
          r.articulos = 'sin permiso (403)';
        }
      }
    } catch (e) {
      r.error = String(e);
      await rpc('ventas_error', { p_cuenta: c.slug, p_error: String(e).replace(/^Error: /, '') }).catch(() => {});
    }
  }
  return resumen;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  const token = req.headers.get('x-sync-token') || '';
  if (!token || !(await rpc('effi_check_sync_token', { p_token: token }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  const q = new URL(req.url).searchParams;
  const cuenta = (q.get('cuenta') || '').toUpperCase();
  const valida = /^[A-Z0-9_]{3,32}$/.test(cuenta) ? cuenta : null;
  try {
    if (q.get('accion') === 'refrescar') return json(200, { ok: true, resumen: await refrescar(valida) });
    return json(400, { ok: false, mensaje: 'Acción desconocida' });
  } catch (e) {
    return json(500, { ok: false, mensaje: String(e) });
  }
});
