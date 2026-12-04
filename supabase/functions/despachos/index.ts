// despachos: inventario por bodega (hoja de cálculo), remisiones sin guía y "Generar guía" desde la bodega correcta.
//
// POST /functions/v1/despachos?accion=refrescar                    (cabecera x-sync-token) ← cron cada 2 minutos
//   Por cada cuenta de despachos_config: remisiones de venta de los últimos 5 días; el inventario de la hoja si pasaron
//   10 minutos (o con &inventario=1) y las reglas aprendidas de las guías si pasaron 6 horas (o con &todo=1).
// POST /functions/v1/despachos?accion=generar&cuenta=X&remision=1-123  ← despachos_generar ("Generar guía")
//   Crea la guía de la remisión en Effi con el remitente (bodega) y la transportadora elegidos y guarda el resultado.
//
// La hoja: el enlace CSV publicado (Archivo → Compartir → Publicar en la Web → CSV). Se busca la fila de encabezado que
// tenga una celda "ID"; las demás columnas con nombre (menos la del artículo) son bodegas. Una bodega se une a un
// remitente de Effi cuando el nombre del remitente contiene el de la columna (BOGOTA ↔ "Bodega … Bogotá").

import { aprender, cuerpoGuia, inventarioDeCsv, type Json } from './logica.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const EFFI_API = 'https://effi.com.co/api';
const MIN_GAP_MS = 560;
const DAY_MS = 86_400_000;
const DIAS_REMISIONES = 5;
const DIAS_REGLAS = 30;
const INVENTARIO_MIN = 10;
const REGLAS_HORAS = 6;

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
  async todas(recurso: string, params: Record<string, string | number>, max = 20): Promise<string[]> {
    const out: string[] = [];
    for (let p = 1, total = 1; p <= total && p <= max; p++) {
      const r = await this.pagina(recurso, { ...params, por_pagina: 100, pagina: p });
      total = r.paginas;
      out.push(r.raw);
    }
    return out;
  }
  async post(recurso: string, cuerpo: Json): Promise<{ status: number; ok: boolean; respuesta: Json | null }> {
    await this.turno();
    const res = await fetch(`${EFFI_API}/${recurso}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const texto = await res.text();
    let j: Json | null = null;
    try { j = JSON.parse(texto); } catch { j = { texto: texto.slice(0, 2000) }; }
    return { status: res.status, ok: res.ok && j?.ok === true, respuesta: j };
  }
}

async function cargarInventario(cuenta: string, url: string) {
  const res = await fetch(url, { redirect: 'follow' });
  const texto = await res.text();
  if (!res.ok) throw new Error(`La hoja respondió HTTP ${res.status}`);
  if (/^\s*<(!doctype|html)/i.test(texto)) throw new Error('El enlace no es un CSV publicado (Archivo → Compartir → Publicar en la Web → CSV)');
  const inv = inventarioDeCsv(texto);
  const n = await rpc('despachos_guardar_stock', { p_cuenta: cuenta, p_filas: inv.filas });
  return { bodegas: inv.bodegas, filas: n };
}

// ───────────────────────── Refrescar ─────────────────────────

async function llaves() {
  const keys: { slug: string; api_key: string }[] = await rpc('effi_get_api_keys', {});
  return new Map(keys.map((k) => [k.slug, k.api_key]));
}

async function refrescar(solo: string | null, forzarInventario: boolean, todo: boolean) {
  const filtro = solo ? `&cuenta=eq.${encodeURIComponent(solo)}` : '';
  const configs: Json[] = await sb(`despachos_config?select=*${filtro}`);
  if (!configs.length) return { cuentas: 0 };
  const keys = await llaves();
  const cuentas: { slug: string; tz_offset_min: number }[] = await sb('effi_accounts?select=slug,tz_offset_min');
  const resumen: Json = {};
  for (const cfg of configs) {
    const cuenta = cfg.cuenta as string;
    const r: Json = (resumen[cuenta] = {});
    const key = keys.get(cuenta);
    if (!key) { await rpc('despachos_error', { p_cuenta: cuenta, p_tipo: 'remisiones', p_error: 'Sin API key de Effi para esta cuenta' }); continue; }
    const api = new Effi(key);
    const off = cuentas.find((c) => c.slug === cuenta)?.tz_offset_min ?? 0;
    const hoy = Date.now() + off * 60_000;
    const dia = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    let columnas: string[] | null = null;

    // Las reglas se recalculan cada 6 horas, o cada 15 minutos si ninguna bodega quedó unida a una columna de la hoja.
    const sinBodegas = !Object.values((cfg.reglas?.bodegas ?? {}) as Record<string, Json>).some((b) => b.columna);
    const edadReglas = cfg.reglas_en ? Date.now() - Date.parse(cfg.reglas_en) : Infinity;
    const tocaReglas = todo || edadReglas > (sinBodegas ? 15 * 60_000 : REGLAS_HORAS * 3_600_000);

    // 1. Inventario (también cuando tocan reglas, para tener las columnas de la hoja tal como están).
    const viejo = !cfg.inventario_en || Date.now() - Date.parse(cfg.inventario_en) > INVENTARIO_MIN * 60_000;
    if (cfg.url_inventario && (viejo || forzarInventario || todo || tocaReglas)) {
      try { const inv = await cargarInventario(cuenta, cfg.url_inventario); columnas = inv.bodegas; r.inventario = inv; }
      catch (e) { r.inventario = String(e); await rpc('despachos_error', { p_cuenta: cuenta, p_tipo: 'inventario', p_error: String(e).replace(/^Error: /, '') }); }
    }

    // 2. Reglas.
    if (tocaReglas) {
      try {
        if (!columnas) {
          // Sin hoja nueva: las columnas guardadas (todas las filas, no solo las primeras, que son de una sola bodega).
          const filas: { bodega: string }[] = await sb(`despachos_stock?cuenta=eq.${cuenta}&select=bodega&limit=10000`);
          columnas = [...new Set(filas.map((f) => f.bodega))];
        }
        const paginas = await api.todas('guia_transporte', { desde: dia(hoy - DIAS_REGLAS * DAY_MS), hasta: dia(hoy + DAY_MS), vigente: 1 }, 25);
        const guias = paginas.flatMap((p) => JSON.parse(p).data ?? []);
        const reglas = aprender(guias, columnas);
        await rpc('despachos_guardar_reglas', { p_cuenta: cuenta, p_reglas: reglas });
        r.reglas = reglas.guias_vistas;
      } catch (e) { r.reglas = String(e); }
    }

    // 3. Remisiones de 5 días.
    try {
      const paginas = await api.todas('remision_v', { desde: dia(hoy - DIAS_REMISIONES * DAY_MS), hasta: dia(hoy + DAY_MS) }, 15);
      r.remisiones = await rpc('despachos_ingest', `{"p_cuenta":${JSON.stringify(cuenta)},"p_remisiones":[${paginas.join(',')}]}`);
    } catch (e) {
      r.remisiones = String(e);
      await rpc('despachos_error', { p_cuenta: cuenta, p_tipo: 'remisiones', p_error: String(e).replace(/^Error: /, '') });
    }
  }
  return resumen;
}

// ───────────────────────── Generar guía ─────────────────────────

const primeraGuia = (g: { respuesta: Json | null }) => {
  const d = g.respuesta?.data as Json | undefined;
  return (Array.isArray(d) ? d[0] : d?.guias?.[0] ?? d) as Json | undefined;
};

async function generar(cuenta: string, sucursal: number, id: number) {
  const [r] = await sb(`despachos_remisiones?cuenta=eq.${encodeURIComponent(cuenta)}&sucursal=eq.${sucursal}&id=eq.${id}&select=*`);
  if (!r || r.envio_estado !== 'generando') return { omitida: 'no está por generar' };
  const fin = (ok: boolean, mensaje: string, guia: string | null = null, url: string | null = null, datos: Json | null = null) =>
    rpc('despachos_resultado', { p_cuenta: cuenta, p_sucursal: sucursal, p_id: id, p_ok: ok, p_guia: guia, p_url: url, p_mensaje: mensaje, p_datos: datos });
  try {
    const [cfg] = await sb(`despachos_config?cuenta=eq.${encodeURIComponent(cuenta)}&select=reglas`);
    const key = (await llaves()).get(cuenta);
    if (!key) { await fin(false, 'Sin API key de Effi para esta cuenta'); return { ok: false }; }
    if (!cfg?.reglas?.transportes?.[String(r.envio_transportadora)]) { await fin(false, 'La transportadora no está en las reglas'); return { ok: false }; }
    const cuerpo = cuerpoGuia(r, cfg.reglas, Number(r.envio_remitente), Number(r.envio_transportadora));
    const g = await new Effi(key).post('guia_transporte', cuerpo);
    const p = primeraGuia(g);
    const ok = g.ok && !(p && String(p.vigente) === '0');
    const detalle = g.respuesta?.mensaje ?? p?.response ?? `HTTP ${g.status}`;
    const mensaje = ok ? `Guía ${p?.guia ?? ''} creada` : (typeof detalle === 'string' ? detalle : JSON.stringify(detalle));
    await fin(ok, mensaje, ok ? String(p?.guia ?? p?.id ?? '') || null : null, ok ? (p?.url_guia_transportadora ?? null) : null,
      { enviado: cuerpo, respuesta: g.respuesta, status: g.status });
    return { ok, mensaje };
  } catch (e) {
    await fin(false, String(e).replace(/^Error: /, '')).catch(() => {});
    return { ok: false, error: String(e) };
  }
}

// ───────────────────────── HTTP ─────────────────────────

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { ok: false, mensaje: 'Solo POST' });
  const token = req.headers.get('x-sync-token') || '';
  if (!token || !(await rpc('effi_check_sync_token', { p_token: token }))) return json(401, { ok: false, mensaje: 'Token inválido' });
  const q = new URL(req.url).searchParams;
  const cuenta = (q.get('cuenta') || '').toUpperCase();
  const valida = /^[A-Z0-9_]{3,32}$/.test(cuenta) ? cuenta : null;
  try {
    if (q.get('accion') === 'generar') {
      const m = (q.get('remision') || '').match(/^(\d+)-(\d+)$/);
      if (!valida || !m) return json(400, { ok: false, mensaje: 'Falta cuenta o remisión' });
      return json(200, { ok: true, resultado: await generar(valida, Number(m[1]), Number(m[2])) });
    }
    if (q.get('accion') === 'refrescar') {
      return json(200, { ok: true, resumen: await refrescar(valida, q.get('inventario') === '1', q.get('todo') === '1') });
    }
    return json(400, { ok: false, mensaje: 'Acción desconocida' });
  } catch (e) {
    return json(500, { ok: false, mensaje: String(e) });
  }
});
