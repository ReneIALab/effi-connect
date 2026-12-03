// Lógica pura de despachos (sin red): se prueba con Vitest en supabase/test/despachos.test.ts.

// deno-lint-ignore no-explicit-any
export type Json = Record<string, any>;

// Transportadoras que en Effi piden las medidas del paquete (sin ellas Effi responde 500 vacío).
const CON_MEDIDAS = /COORDINADORA|SERVIENTREGA|LAAR|CAEX/i;

export const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

// Hoja de cálculo publicada en CSV.
export function leerCsv(texto: string): string[][] {
  const filas: string[][] = [];
  let fila: string[] = [], celda = '', comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { celda += '"'; i++; }
      else if (c === '"') comillas = false;
      else celda += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { fila.push(celda); celda = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(celda); filas.push(fila); fila = []; celda = '';
    } else celda += c;
  }
  if (celda !== '' || fila.length) { fila.push(celda); filas.push(fila); }
  return filas;
}

// "1.234" → 1234 · "-3" → -3 · "12,5" → 12.5 · "" → 0
export function numero(s: string): number {
  let t = String(s ?? '').trim().replace(/[$\s]/g, '');
  if (!t) return 0;
  if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  else t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
}

export function inventarioDeCsv(texto: string) {
  const filas = leerCsv(texto);
  const h = filas.findIndex((f) => f.some((c) => norm(c) === 'ID'));
  if (h < 0) throw new Error('La hoja no tiene una fila de encabezado con la columna ID');
  const enc = filas[h].map(norm);
  const colId = enc.indexOf('ID');
  const colNombre = enc.findIndex((c) => c.startsWith('ARTICULO') || c === 'DESCRIPCION' || c === 'PRODUCTO');
  const bodegas = enc.map((c, i) => ({ c, i })).filter(({ c, i }) => c && i !== colId && i !== colNombre);
  if (!bodegas.length) throw new Error('La hoja no tiene columnas de bodega al lado de ID');
  const out: { bodega: string; articulo: number; nombre: string | null; stock: number }[] = [];
  for (const f of filas.slice(h + 1)) {
    const id = String(f[colId] ?? '').trim();
    if (!/^\d+$/.test(id)) continue;
    for (const b of bodegas) out.push({ bodega: b.c, articulo: Number(id), nombre: colNombre >= 0 ? (f[colNombre] ?? '').trim() || null : null, stock: numero(f[b.i] ?? '') });
  }
  return { bodegas: bodegas.map((b) => b.c), filas: out };
}


// Reglas aprendidas de las guías.
export const masComun = <T,>(xs: T[]): T | undefined => {
  const c = new Map<string, { v: T; n: number }>();
  for (const x of xs) { const k = JSON.stringify(x); c.set(k, { v: x, n: (c.get(k)?.n ?? 0) + 1 }); }
  return [...c.values()].sort((a, b) => b.n - a.n)[0]?.v;
};

export function aprender(guias: Json[], columnas: string[]) {
  const vig = guias.filter((g) => String(g.vigente) !== '0' && g.remitente);
  const bodegas: Record<string, Json> = {};
  for (const id of new Set(vig.map((g) => String(g.remitente)))) {
    const xs = vig.filter((g) => String(g.remitente) === id);
    const nombre = String(xs[0].nombre_remitente ?? '');
    const n = ` ${norm(nombre)} `;
    const columna = columnas.find((c) => n.includes(` ${c} `)) ?? null;
    bodegas[id] = { nombre: nombre.trim(), columna, guias: xs.length };
  }
  const provincias: Record<string, string[]> = {};
  const porProv = new Map<string, Map<string, number>>();
  for (const g of vig) {
    const m = porProv.get(String(g.provincia_destinatario)) ?? new Map<string, number>();
    m.set(String(g.remitente), (m.get(String(g.remitente)) ?? 0) + 1);
    porProv.set(String(g.provincia_destinatario), m);
  }
  for (const [p, m] of porProv) provincias[p] = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => r);
  const conRecaudo = (g: Json) => String(g.recaudo) === '1' || Number(g.valor_recaudo ?? 0) > 0;
  const transportes: Record<string, Json> = {};
  for (const id of new Set(vig.map((g) => String(g.transportadora)))) {
    const xs = vig.filter((g) => String(g.transportadora) === id);
    const p = masComun(xs.map((g) => ({ t_servicio: Number(g.id_t_servicio), t_forma_pago: Number(g.t_forma_pago) })))!;
    transportes[id] = { nombre: String(xs[0].nombre_transportadora ?? id), ...p, recaudo: xs.filter(conRecaudo).length * 2 > xs.length, guias: xs.length };
  }
  const preferidas: Record<string, Json> = {};
  for (const id of Object.keys(bodegas)) {
    const xs = vig.filter((g) => String(g.remitente) === id);
    preferidas[id] = {
      con: masComun(xs.filter((g) => conRecaudo(g) && transportes[String(g.transportadora)]?.recaudo).map((g) => String(g.transportadora))) ?? null,
      sin: masComun(xs.filter((g) => !conRecaudo(g) && !transportes[String(g.transportadora)]?.recaudo).map((g) => String(g.transportadora))) ?? null,
    };
  }
  return { bodegas, provincias, transportes, preferidas, guias_vistas: vig.length };
}

export function cuerpoGuia(r: Json, reglas: Json, remitente: number, transportadora: number) {
  const t = reglas.transportes[String(transportadora)];
  const cuerpo: Json = {
    idempotency_key: `ec-desp-${r.sucursal}-${r.id}-${r.envio_intento}`,
    sucursal: Number(r.sucursal),
    transportadora, t_servicio: Number(t.t_servicio), t_forma_pago: Number(t.t_forma_pago),
    cant_paquetes: 1, peso_total: 1, volumen_total: 1,
    contenido_check: true, valor_declarado_check: true,
    t_trans_ref: [4], sucursal_ref: [Number(r.sucursal)], id_ref: [Number(r.id)],
    centro_costos: [Number(r.centro_costos ?? 1)], remitente: [remitente], destinatario: [Number(r.cliente_codigo)],
    id_pais_destinatario: [Number(r.pais)], id_provincia_destinatario: [Number(r.provincia)],
    id_ciudad_destinatario: [Number(r.ciudad)], direccion_destinatario: [r.direccion],
  };
  if (CON_MEDIDAS.test(String(t.nombre ?? ''))) Object.assign(cuerpo, { alto: 1, ancho: 1, largo: 1 });
  return cuerpo;
}

