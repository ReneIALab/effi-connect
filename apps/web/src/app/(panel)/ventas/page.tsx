import { createClient, exigirModulo } from "@/lib/supabase/server";
import { leerFiltros } from "@/lib/filtros";
import { infoCuenta } from "@/lib/paises";
import { Encabezado } from "@/components/encabezado";
import { VentasArticulos } from "@/components/ventas-articulos";
import { VACIO, type TableroVentas } from "@/lib/ventas";

const LIMITE = 300;

// 🧾 Ventas por artículo: cada venta de Effi con sus artículos, cantidades y si son combos o individuales.
export default async function VentasPage({ searchParams }: PageProps<"/ventas">) {
  await exigirModulo("resumen");
  const f = leerFiltros(await searchParams);
  const cuenta = f.cuentas?.[0] ?? "";
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ventas_tablero", { p_cuenta: cuenta, p_desde: f.desde, p_hasta: f.hasta, p_limite: LIMITE });
  const pais = infoCuenta(cuenta);

  return (
    <>
      <Encabezado
        titulo="🧾 Ventas por artículo"
        subtitulo={`${pais.bandera} ${pais.nombre} · cada venta con sus artículos, la cantidad y si son combos o individuales.`}
        f={f}
      />
      {error && <p className="text-sm text-red mb-4">{error.message}</p>}
      <VentasArticulos key={`${cuenta}-${f.desde}-${f.hasta}`} cuenta={cuenta} desde={f.desde} hasta={f.hasta}
        inicial={(data as TableroVentas | null) ?? VACIO} limite={LIMITE} />
    </>
  );
}
