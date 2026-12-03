"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { dinero, entero, fechaHora, haceCuanto } from "@/lib/formato";
import { bodegasActivas, indiceStock, sugerir, type Remision, type Tablero } from "@/lib/despachos";
import { Panel, TablaScroll, Vacio } from "./ui";

// 📦 Despachos por bodega: cada remisión sin guía con la bodega que la debe despachar (la del departamento del cliente
// que tenga todos los productos según la hoja de inventario) y un botón para generar la guía en Effi desde ahí.

type Eleccion = { rem?: string; trans?: string };
const VISTAS = [{ id: "pendientes", label: "Sin guía" }, { id: "hechas", label: "Con guía" }, { id: "todas", label: "Todas" }] as const;

export function Despachos({ cuenta, inicial, esOwner }: { cuenta: string; inicial: Tablero; esOwner: boolean }) {
  const [datos, setDatos] = useState(inicial);
  const [eleccion, setEleccion] = useState<Record<string, Eleccion>>({});
  const [ocupada, setOcupada] = useState<Record<string, boolean>>({});
  const [aviso, setAviso] = useState<Record<string, string>>({});
  const [vista, setVista] = useState<(typeof VISTAS)[number]["id"]>("pendientes");
  const [buscar, setBuscar] = useState("");
  const [actualizando, setActualizando] = useState(false);
  const supabase = useMemo(() => createClient(), []);
  const vivo = useRef(true);

  const recargar = useCallback(async () => {
    const { data } = await supabase.rpc("despachos_tablero", { p_cuenta: cuenta });
    if (vivo.current && data) setDatos(data as Tablero);
  }, [supabase, cuenta]);
  const generando = datos.remisiones.some((r) => r.envio?.estado === "generando");
  useEffect(() => {
    vivo.current = true;
    const t = setInterval(recargar, generando ? 3_000 : 30_000);
    return () => { vivo.current = false; clearInterval(t); };
  }, [recargar, generando]);

  const reglas = datos.config?.reglas ?? null;
  const bodegas = useMemo(() => bodegasActivas(reglas), [reglas]);
  const idx = useMemo(() => indiceStock(datos.stock), [datos.stock]);
  const columnas = useMemo(() => [...new Set(datos.stock.map((s) => s.bodega))], [datos.stock]);
  const transportes = useMemo(() => Object.entries(reglas?.transportes ?? {}).sort((a, b) => b[1].guias - a[1].guias), [reglas]);
  const nombreBodega = (rem: string | number | null | undefined) => bodegas.find((b) => b.remitente === String(rem))?.nombre ?? "—";

  const clave = (r: Remision) => `${r.sucursal}-${r.id}`;
  const conGuia = (r: Remision) => !!r.guia || r.envio?.estado === "hecha";
  const filas = datos.remisiones.filter((r) => (vista === "todas" ? true : vista === "hechas" ? conGuia(r) : !conGuia(r)));
  const pendientes = datos.remisiones.filter((r) => !conGuia(r));
  const sugeridas = useMemo(() => new Map(datos.remisiones.map((r) => [clave(r), sugerir(r, reglas, idx)])), [datos.remisiones, reglas, idx]);

  async function generar(r: Remision) {
    const k = clave(r), s = sugeridas.get(k)!;
    const rem = eleccion[k]?.rem ?? s.remitente, trans = eleccion[k]?.trans ?? s.transportadora;
    if (!rem || !trans) { setAviso((a) => ({ ...a, [k]: "Elige la bodega y la transportadora" })); return; }
    setOcupada((o) => ({ ...o, [k]: true }));
    setAviso((a) => ({ ...a, [k]: "" }));
    const { error } = await supabase.rpc("despachos_generar", {
      p_cuenta: cuenta, p_sucursal: r.sucursal, p_id: r.id, p_remitente: Number(rem), p_transportadora: Number(trans),
    });
    if (error) setAviso((a) => ({ ...a, [k]: error.message }));
    await recargar();
    setOcupada((o) => ({ ...o, [k]: false }));
  }

  async function actualizar() {
    setActualizando(true);
    await supabase.rpc("despachos_actualizar", { p_cuenta: cuenta });
    setTimeout(async () => { await recargar(); setActualizando(false); }, 8_000);
  }

  if (!datos.config) return <Activar cuenta={cuenta} esOwner={esOwner} onListo={recargar} />;

  const totales = bodegas.map((b) => {
    const filasB = datos.stock.filter((s) => s.bodega === b.columna);
    return {
      ...b,
      unidades: filasB.reduce((t, s) => t + Math.max(0, Number(s.stock)), 0),
      referencias: filasB.filter((s) => Number(s.stock) > 0).length,
      pendientes: pendientes.filter((r) => sugeridas.get(clave(r))?.remitente === b.remitente).length,
    };
  });
  const inventario = [...idx.entries()]
    .map(([articulo, m]) => ({ articulo, nombre: datos.stock.find((s) => s.articulo === articulo)?.nombre ?? "", m }))
    .filter((a) => !buscar || `${a.articulo} ${a.nombre}`.toLowerCase().includes(buscar.toLowerCase()))
    .sort((a, b) => a.nombre.localeCompare(b.nombre));

  return (
    <div className="space-y-4">
      {/* Estado de los datos */}
      <div className="card p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="space-y-1">
          <div>📄 Inventario de la hoja: <b>{haceCuanto(datos.config.inventario_en)}</b>
            {datos.config.inventario_error && <span className="text-red"> · {datos.config.inventario_error}</span>}
            {!datos.config.inventario_en && !datos.config.inventario_error && <span className="text-muted"> · {esOwner ? "pega el enlace de la hoja abajo" : "falta el enlace de la hoja"}</span>}
          </div>
          <div>🧾 Remisiones de Effi: <b>{haceCuanto(datos.config.remisiones_en)}</b>
            {datos.config.remisiones_error && <span className="text-red"> · {datos.config.remisiones_error}</span>}
          </div>
          <div className="text-xs text-muted">Reglas aprendidas de {entero(reglas?.guias_vistas ?? 0)} guías de los últimos 30 días ({haceCuanto(datos.config.reglas_en)}).</div>
        </div>
        <button onClick={actualizar} disabled={actualizando}
          className="rounded-full border border-line px-4 py-2 font-semibold hover:bg-tint/5 disabled:opacity-50">
          {actualizando ? "Actualizando…" : "↻ Actualizar ahora"}
        </button>
      </div>

      {/* Bodegas */}
      {totales.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          {totales.map((b) => (
            <div key={b.remitente} className="card p-4">
              <div className="text-xs text-muted">Bodega</div>
              <div className="font-display text-lg font-semibold">{b.nombre}</div>
              <div className="num text-2xl font-semibold mt-1">{entero(b.unidades)} <span className="text-sm text-muted font-normal">unidades</span></div>
              <div className="text-xs text-muted mt-1">{entero(b.referencias)} productos con stock · {b.pendientes} por despachar</div>
            </div>
          ))}
        </div>
      )}

      {/* Remisiones */}
      <Panel titulo="Remisiones de los últimos 5 días" detalle="La bodega sugerida es la del departamento del cliente que tiene todos los productos. Puedes cambiarla antes de generar la guía.">
        <div className="inline-flex rounded-xl border border-line bg-tint/[0.02] p-0.5 mb-3">
          {VISTAS.map((v) => (
            <button key={v.id} onClick={() => setVista(v.id)}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold ${vista === v.id ? "bg-blue/25 text-text" : "text-muted hover:text-text"}`}>
              {v.label} {v.id === "pendientes" && `(${pendientes.length})`}
            </button>
          ))}
        </div>
        {!filas.length ? <Vacio>{vista === "pendientes" ? "No hay remisiones sin guía 🎉" : "Nada por aquí"}</Vacio> : (
          <TablaScroll>
            <thead>
              <tr><th>Remisión</th><th>Cliente</th><th>Productos</th><th>Bodega</th><th>Transportadora</th><th></th></tr>
            </thead>
            <tbody>
              {filas.map((r) => {
                const k = clave(r), s = sugeridas.get(k)!;
                const rem = eleccion[k]?.rem ?? s.remitente ?? "";
                const recaudo = Number(r.pdte_cobro ?? 0) > 0;
                const trans = eleccion[k]?.trans ?? s.transportadora ?? "";
                const faltan = rem ? s.faltan[rem] ?? [] : [];
                const hecha = conGuia(r);
                return (
                  <tr key={k} className="align-top">
                    <td>
                      <div className="font-semibold num">{r.id}</div>
                      <div className="text-xs text-muted">{fechaHora(r.fecha)}</div>
                      {r.pedido && <div className="text-xs text-muted">{r.pedido}</div>}
                    </td>
                    <td className="max-w-56">
                      <div className="font-semibold">{r.cliente}</div>
                      <div className="text-xs text-muted">{r.nombre_ciudad} · {r.nombre_provincia}</div>
                      <div className="text-xs">{dinero(r.total, cuenta)}{recaudo && <span className="text-amber"> · cobra {dinero(r.pdte_cobro, cuenta)}</span>}</div>
                    </td>
                    <td className="max-w-72 text-xs">
                      {r.detalles.filter((l) => !/\bFLETE\b/i.test(l.descripcion)).map((l, i) => {
                        const col = bodegas.find((b) => b.remitente === rem)?.columna;
                        const st = col ? idx.get(l.articulo)?.get(col) : undefined;
                        return (
                          <div key={i} className={faltan.some((f) => f.articulo === l.articulo) ? "text-red" : ""}>
                            {entero(l.cantidad)} × {l.descripcion}
                            {st != null && <span className="text-muted"> (hay {entero(st)})</span>}
                            {!idx.has(l.articulo) && <span className="text-muted"> (no está en la hoja)</span>}
                          </div>
                        );
                      })}
                    </td>
                    <td className="max-w-64">
                      {hecha ? <div>{nombreBodega(r.envio?.remitente)}</div> : (
                        <>
                          <select value={rem} onChange={(e) => setEleccion((x) => ({ ...x, [k]: { ...x[k], rem: e.target.value } }))}
                            className="rounded-lg border border-line bg-transparent px-2 py-1 text-sm">
                            {!rem && <option value="">Elige…</option>}
                            {bodegas.map((b) => (
                              <option key={b.remitente} value={b.remitente}>
                                {b.nombre}{b.remitente === s.remitente ? " ★" : ""}{(s.faltan[b.remitente]?.length ?? 0) > 0 ? " ⚠" : ""}
                              </option>
                            ))}
                          </select>
                          <div className={`text-xs mt-1 ${s.completa ? "text-muted" : "text-amber"}`}>{s.motivo}</div>
                        </>
                      )}
                    </td>
                    <td>
                      {hecha ? <div className="text-xs">{reglas?.transportes[String(r.envio?.transportadora)]?.nombre.split("|")[0] ?? "—"}</div> : (
                        <select value={trans} onChange={(e) => setEleccion((x) => ({ ...x, [k]: { ...x[k], trans: e.target.value } }))}
                          className="rounded-lg border border-line bg-transparent px-2 py-1 text-sm max-w-64">
                          {!trans && <option value="">Elige…</option>}
                          {transportes.filter(([, t]) => t.recaudo === recaudo).map(([id, t]) => <option key={id} value={id}>{t.nombre}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="min-w-44">
                      {r.guia || r.envio?.estado === "hecha" ? (
                        <div className="text-sm">
                          <div className="text-green font-semibold">✓ Guía {r.envio?.guia ?? r.guia}</div>
                          {r.envio?.url && <a href={r.envio.url} target="_blank" rel="noreferrer" className="text-xs text-blue-2 underline">Ver guía PDF</a>}
                        </div>
                      ) : r.envio?.estado === "generando" ? (
                        <div className="text-sm text-muted">⏳ Generando…</div>
                      ) : (
                        <>
                          <button onClick={() => generar(r)} disabled={ocupada[k] || !rem || !trans}
                            className="rounded-full bg-green px-4 py-2 text-sm font-bold text-black disabled:opacity-40">
                            Generar guía
                          </button>
                          {r.envio?.estado === "error" && <div className="text-xs text-red mt-1 max-w-56">No se pudo: {r.envio.mensaje}</div>}
                          {aviso[k] && <div className="text-xs text-red mt-1 max-w-56">{aviso[k]}</div>}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </TablaScroll>
        )}
      </Panel>

      {/* Inventario */}
      <Panel titulo="Inventario por bodega" detalle="Lo que dice la hoja de la bodega. Se lee sola cada 10 minutos."
        accion={<input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar producto"
          className="rounded-lg border border-line bg-transparent px-3 py-1.5 text-sm w-44" />}>
        {!inventario.length ? <Vacio>{datos.stock.length ? "Ningún producto coincide" : "Todavía no hay inventario"}</Vacio> : (
          <TablaScroll>
            <thead><tr><th>ID</th><th>Producto</th>{columnas.map((c) => <th key={c} className="text-right">{bodegas.find((b) => b.columna === c)?.nombre ?? c}</th>)}</tr></thead>
            <tbody>
              {inventario.slice(0, 300).map((a) => (
                <tr key={a.articulo}>
                  <td className="num text-muted">{a.articulo}</td>
                  <td>{a.nombre}</td>
                  {columnas.map((c) => {
                    const v = a.m.get(c) ?? 0;
                    return <td key={c} className={`num text-right ${v <= 0 ? "text-muted" : ""}`}>{entero(v)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </TablaScroll>
        )}
      </Panel>

      {esOwner && <Activar cuenta={cuenta} esOwner url={datos.config.url_inventario} onListo={recargar} />}
    </div>
  );
}

// El dueño pega el enlace CSV de la hoja de inventario (Archivo → Compartir → Publicar en la Web → CSV).
function Activar({ cuenta, esOwner, url, onListo }: { cuenta: string; esOwner: boolean; url?: string | null; onListo: () => Promise<void> }) {
  const [valor, setValor] = useState(url ?? "");
  const [estado, setEstado] = useState<string | null>(null);
  const supabase = useMemo(() => createClient(), []);
  if (!esOwner) return <div className="card p-10 text-center text-sm text-muted">El dueño todavía no activa Despachos en esta tienda.</div>;
  async function guardar() {
    setEstado("Guardando…");
    const { error } = await supabase.rpc("despachos_activar", { p_cuenta: cuenta, p_url: valor.trim() });
    if (error) { setEstado(error.message); return; }
    setEstado("Listo. Cargando la hoja y las remisiones (unos 30 segundos)…");
    setTimeout(async () => { await onListo(); setEstado(null); }, 15_000);
  }
  return (
    <Panel titulo={url === undefined ? "Activar Despachos" : "Hoja de inventario"}
      detalle="Pega el enlace CSV publicado de la hoja de inventario. En Google Sheets: Archivo → Compartir → Publicar en la Web → elige la pestaña del inventario y el formato CSV.">
      <div className="flex flex-wrap gap-2">
        <input value={valor} onChange={(e) => setValor(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?output=csv"
          className="flex-1 min-w-64 rounded-lg border border-line bg-transparent px-3 py-2 text-sm" />
        <button onClick={guardar} className="rounded-full bg-blue px-5 py-2 text-sm font-bold text-white">
          {url === undefined ? "Activar" : "Guardar"}
        </button>
      </div>
      {estado && <p className="text-xs text-muted mt-2">{estado}</p>}
    </Panel>
  );
}
