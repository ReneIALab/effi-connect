"use client";

import { Fragment, useCallback, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { dinero, entero, fechaHora, haceCuanto } from "@/lib/formato";
import { csvArticulos, csvVentas, filtrarVentas, tipoTexto, type TableroVentas } from "@/lib/ventas";
import { Kpi, Panel, TablaScroll, Vacio } from "./ui";

// 🧾 Ventas por artículo: cuántos artículos lleva cada venta de Effi, cuáles, cuántos de cada uno y si son combos o
// productos individuales. Arriba, el resumen por artículo del periodo.

function Tipo({ combo }: { combo: boolean }) {
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${combo ? "bg-amber/15 text-amber" : "bg-blue/10 text-blue"}`}>
      {tipoTexto(combo)}
    </span>
  );
}

function Quien({ quien, seller }: { quien: string; seller: boolean }) {
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${seller ? "bg-green/15 text-green" : "bg-tint/10 text-muted"}`}>
      {seller ? "👤 " : ""}{quien}
    </span>
  );
}

function bajar(nombre: string, texto: string) {
  const url = URL.createObjectURL(new Blob([texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function VentasArticulos({ cuenta, desde, hasta, inicial, limite }: { cuenta: string; desde: string; hasta: string; inicial: TableroVentas; limite: number }) {
  const [datos, setDatos] = useState(inicial);
  const [buscar, setBuscar] = useState("");
  const [abierta, setAbierta] = useState<Record<string, boolean>>({});
  const [verTodos, setVerTodos] = useState(false);
  const [actualizando, setActualizando] = useState(false);
  const supabase = useMemo(() => createClient(), []);

  const recargar = useCallback(async () => {
    const { data } = await supabase.rpc("ventas_tablero", { p_cuenta: cuenta, p_desde: desde, p_hasta: hasta, p_limite: limite });
    if (data) setDatos(data as TableroVentas);
  }, [supabase, cuenta, desde, hasta, limite]);

  async function actualizar() {
    setActualizando(true);
    await supabase.rpc("ventas_actualizar", { p_cuenta: cuenta });
    setTimeout(async () => { await recargar(); setActualizando(false); }, 15_000);
  }

  const t = datos.totales;
  const articulos = datos.articulos.filter((a) => !buscar || `${a.articulo} ${a.descripcion ?? ""}`.toLowerCase().includes(buscar.toLowerCase()));
  const ventas = filtrarVentas(datos.ventas, buscar);
  const cargando = !datos.estado?.ventas_en;

  return (
    <div className="space-y-4">
      <div className="card p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="space-y-1">
          <div>🧾 Ventas de Effi: <b>{haceCuanto(datos.estado?.ventas_en)}</b> · tipos de artículo: <b>{haceCuanto(datos.estado?.articulos_en)}</b>
            {datos.estado?.error && <span className="text-red"> · {datos.estado.error}</span>}
          </div>
          <div className="text-xs text-muted">Ventas = remisiones de venta vigentes. El flete y los servicios no cuentan como artículos.</div>
        </div>
        <button onClick={actualizar} disabled={actualizando}
          className="rounded-full border border-line px-4 py-2 font-semibold hover:bg-tint/5 disabled:opacity-50">
          {actualizando ? "Actualizando…" : "↻ Actualizar ahora"}
        </button>
      </div>

      {cargando ? (
        <div className="card p-4"><Vacio>Cargando las ventas de Effi por primera vez. En unos minutos aparecen aquí.</Vacio></div>
      ) : (
        <>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <Kpi etiqueta="Ventas" valor={entero(t.ventas)} nota={dinero(t.valor, cuenta)} acento />
            <Kpi etiqueta="Artículos vendidos" valor={entero(t.unidades)} nota={t.ventas ? `${(t.unidades / t.ventas).toFixed(1).replace(".", ",")} por venta` : undefined} />
            <Kpi etiqueta="Combos" valor={entero(t.combos)} nota="unidades" />
            <Kpi etiqueta="Individuales" valor={entero(t.individuales)} nota="unidades" />
          </div>

          {datos.valores && (
            <Panel titulo="Valor de las ventas" detalle={`Solo remisiones de venta. Venta total = valor bruto + flete cobrado − descuentos + IVA. Valor neto = valor bruto − descuentos − devoluciones + flete cobrado sin IVA (19%) − valor de las guías.${datos.valores.sin_guia ? ` ${entero(datos.valores.sin_guia)} ventas aún sin guía (sin valor de flete).` : ""}`}>
              <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                {datos.valores.neto !== undefined && (
                  <Kpi etiqueta="Valor neto" valor={dinero(datos.valores.neto, cuenta)} acento nota="lo que queda, sin IVA" />
                )}
                <Kpi etiqueta="Venta total" valor={dinero(datos.valores.total, cuenta)} acento />
                <Kpi etiqueta="Valor bruto" valor={dinero(datos.valores.bruto, cuenta)} nota="productos, sin flete" />
                <Kpi etiqueta="Valor IVA" valor={dinero(datos.valores.iva, cuenta)} />
                <Kpi etiqueta="Descuentos" valor={dinero(datos.valores.descuento, cuenta)} />
                <Kpi etiqueta="Valor flete" valor={dinero(datos.valores.flete, cuenta)} nota="lo que cobran las guías" />
                <Kpi etiqueta="Flete cobrado" valor={dinero(datos.valores.flete_cobrado, cuenta)} nota={datos.valores.flete_iva !== undefined ? `lo que pagó el cliente · IVA 19%: ${dinero(datos.valores.flete_iva, cuenta)}` : "lo que pagó el cliente"} />
                <Kpi etiqueta="Asumido en flete" valor={dinero(datos.valores.flete_asumido, cuenta)} nota="guía menos lo cobrado" />
                <Kpi etiqueta="Devoluciones" valor={dinero(datos.valores.devoluciones ?? 0, cuenta)} nota={`${entero(datos.valores.devoluciones_n ?? 0)} remisiones con devolución, con IVA${datos.valores.devolucion_productos !== undefined ? ` · productos sin IVA ${dinero(datos.valores.devolucion_productos, cuenta)}` : ""}`} />
              </div>
            </Panel>
          )}

          <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar ítem, artículo, cliente, pedido o seller…"
            className="w-full sm:w-96 rounded-full border border-line bg-transparent px-4 py-2 text-sm" />

          {datos.vendedores?.length > 0 && (
            <Panel titulo="Quién vendió" detalle="Ventas de cada seller y de Shopify en el periodo. Toca una para ver solo sus ventas.">
              <TablaScroll>
                <thead><tr><th>Vendió</th><th className="text-right">Ventas</th><th className="text-right">Artículos</th><th className="text-right">Valor</th></tr></thead>
                <tbody>
                  {datos.vendedores.map((q) => (
                    <tr key={q.quien} onClick={() => setBuscar(buscar === q.quien ? "" : q.quien)} className={`cursor-pointer hover:bg-tint/5 ${buscar === q.quien ? "bg-tint/5" : ""}`}>
                      <td><Quien quien={q.quien} seller={q.seller} /></td>
                      <td className="num text-right font-semibold">{entero(q.ventas)}</td>
                      <td className="num text-right">{entero(q.unidades)}</td>
                      <td className="num text-right">{dinero(q.valor, cuenta)}</td>
                    </tr>
                  ))}
                </tbody>
              </TablaScroll>
            </Panel>
          )}

          <Panel titulo="Artículos vendidos" detalle="Unidades de cada artículo en el periodo, de más a menos."
            accion={<button onClick={() => bajar(`articulos-${desde}-a-${hasta}.csv`, csvArticulos(articulos))} className="text-sm font-semibold text-blue hover:underline">⬇ Descargar</button>}>
            {articulos.length ? (
              <TablaScroll>
                <thead><tr><th>Ítem</th><th>Artículo</th><th>Tipo</th><th className="text-right">Unidades</th><th className="text-right">Ventas</th></tr></thead>
                <tbody>
                  {(verTodos ? articulos : articulos.slice(0, 25)).map((a) => (
                    <tr key={a.articulo}>
                      <td className="num text-muted">{a.articulo}</td>
                      <td>{a.descripcion}</td>
                      <td><Tipo combo={a.combo} /></td>
                      <td className="num text-right font-semibold">{entero(a.unidades)}</td>
                      <td className="num text-right">{entero(a.ventas)}</td>
                    </tr>
                  ))}
                </tbody>
              </TablaScroll>
            ) : <Vacio>No hay artículos vendidos en estas fechas.</Vacio>}
            {articulos.length > 25 && (
              <button onClick={() => setVerTodos(!verTodos)} className="mt-3 text-sm font-semibold text-blue hover:underline">
                {verTodos ? "Ver menos" : `Ver los ${articulos.length}`}
              </button>
            )}
          </Panel>

          <Panel titulo="Ventas"
            detalle={t.ventas > datos.ventas.length ? `Las ${entero(datos.ventas.length)} más recientes de ${entero(t.ventas)}. Achica las fechas para ver las demás.` : "Toca una venta para ver sus artículos."}
            accion={<button onClick={() => bajar(`ventas-${desde}-a-${hasta}.csv`, csvVentas(ventas, fechaHora))} className="text-sm font-semibold text-blue hover:underline">⬇ Descargar</button>}>
            {ventas.length ? (
              <TablaScroll>
                <thead><tr><th>Remisión</th><th>Fecha</th><th>Vendió</th><th>Cliente</th><th className="text-right">Artículos</th><th>Productos</th><th className="text-right">Total</th></tr></thead>
                <tbody>
                  {ventas.map((v) => {
                    const k = `${v.sucursal}-${v.id}`;
                    const abrir = abierta[k] ?? !!buscar;
                    return (
                      <Fragment key={k}>
                        <tr onClick={() => setAbierta((a) => ({ ...a, [k]: !abrir }))} className="cursor-pointer hover:bg-tint/5">
                          <td className="num">{abrir ? "▾" : "▸"} {v.id}<div className="text-xs text-muted">{v.pedido}</div></td>
                          <td className="text-sm">{fechaHora(v.fecha)}</td>
                          <td><Quien quien={v.quien} seller={!!v.vendedor} /></td>
                          <td>{v.cliente}<div className="text-xs text-muted">{v.ciudad}</div></td>
                          <td className="num text-right font-semibold">{entero(v.unidades)}</td>
                          <td className="text-sm max-w-[22rem] truncate">{v.lineas.map((l) => `${entero(l.cantidad)} × ${l.descripcion}`).join(" · ") || "—"}</td>
                          <td className="num text-right">{dinero(v.total, cuenta)}</td>
                        </tr>
                        {abrir && v.lineas.map((l, i) => (
                          <tr key={`${k}-${i}`} className="bg-tint/[0.03] text-sm">
                            <td></td>
                            <td></td>
                            <td className="num text-muted">Ítem {l.articulo}</td>
                            <td>{l.descripcion}</td>
                            <td className="num text-right">{entero(l.cantidad)}</td>
                            <td><Tipo combo={l.combo} /></td>
                            <td></td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </TablaScroll>
            ) : <Vacio>No hay ventas en estas fechas.</Vacio>}
          </Panel>
        </>
      )}
    </div>
  );
}
