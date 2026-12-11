// 🧾 Ventas por artículo: tipos de ventas_tablero y la descarga en CSV (lógica pura, con pruebas).

export type LineaVenta = { articulo: number; descripcion: string | null; cantidad: number; combo: boolean };
export type Venta = {
  sucursal: number; id: number; fecha: string; cliente: string | null; ciudad: string | null; pedido: string | null;
  vendedor: string | null; tienda: string | null; quien: string; // quien: la seller, "Shopify" u otra tienda
  total: number | null; unidades: number; lineas: LineaVenta[];
  // Valores de la remisión: bruto sin flete, descuento, IVA, flete cobrado al cliente, flete de la guía y asumido.
  bruto?: number; descuento?: number; iva?: number; flete_cobrado?: number; flete?: number | null; flete_asumido?: number | null; devolucion?: number;
};
export type Valores = { total: number; bruto: number; iva: number; descuento: number; flete_cobrado: number; flete: number; flete_asumido: number; sin_guia: number;
  devoluciones?: number; devoluciones_n?: number; devolucion_productos?: number; devolucion_flete?: number; flete_iva?: number; neto?: number };
export type VentasDeQuien = { quien: string; seller: boolean; ventas: number; valor: number; unidades: number };
export type ArticuloVendido = { articulo: number; descripcion: string | null; combo: boolean; tipo: string | null; unidades: number; ventas: number };
export type TableroVentas = {
  estado: { ventas_en: string | null; articulos_en: string | null; historia_en: string | null; error: string | null; error_en: string | null } | null;
  totales: { ventas: number; unidades: number; combos: number; individuales: number; valor: number };
  valores?: Valores;
  vendedores: VentasDeQuien[];
  articulos: ArticuloVendido[];
  ventas: Venta[];
};

export const VACIO: TableroVentas = { estado: null, totales: { ventas: 0, unidades: 0, combos: 0, individuales: 0, valor: 0 }, vendedores: [], articulos: [], ventas: [] };

export const tipoTexto = (combo: boolean) => (combo ? "Combo" : "Individual");

const celda = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// CSV con ";" (Excel en español lo abre en columnas) y BOM para las tildes.
const csv = (filas: unknown[][]) => "﻿" + filas.map((f) => f.map(celda).join(";")).join("\r\n");

export function csvArticulos(a: ArticuloVendido[]) {
  return csv([["Ítem", "Artículo", "Tipo", "Unidades", "Ventas"], ...a.map((x) => [x.articulo, x.descripcion, tipoTexto(x.combo), x.unidades, x.ventas])]);
}

// Una fila por artículo de cada venta.
export function csvVentas(v: Venta[], fechaLocal: (iso: string) => string) {
  const filas: unknown[][] = [["Remisión", "Fecha", "Pedido", "Vendió", "Cliente", "Ciudad", "Total venta", "Valor bruto", "Descuentos", "IVA", "Flete cobrado", "Flete guía", "Flete asumido", "Devolución", "Artículos de la venta", "Ítem", "Artículo", "Cantidad", "Tipo"]];
  for (const x of v) {
    const base = [x.id, fechaLocal(x.fecha), x.pedido, x.quien, x.cliente, x.ciudad, x.total, x.bruto, x.descuento, x.iva, x.flete_cobrado, x.flete, x.flete_asumido, x.devolucion, x.unidades];
    if (!x.lineas.length) filas.push([...base, "", "", "", ""]);
    for (const l of x.lineas) filas.push([...base, l.articulo, l.descripcion, l.cantidad, tipoTexto(l.combo)]);
  }
  return csv(filas);
}

// Filtro de texto: ítem, artículo, cliente, pedido, quién vendió o número de remisión.
export function filtrarVentas(v: Venta[], texto: string) {
  const t = texto.trim().toLowerCase();
  if (!t) return v;
  return v.filter((x) =>
    `${x.id} ${x.pedido ?? ""} ${x.quien ?? ""} ${x.cliente ?? ""} ${x.ciudad ?? ""}`.toLowerCase().includes(t) ||
    x.lineas.some((l) => `${l.articulo} ${l.descripcion ?? ""}`.toLowerCase().includes(t)));
}
