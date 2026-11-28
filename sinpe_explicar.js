// ══════════════════════════════════════════════════════════════════════════
//  SINPE — explicar de dónde viene el saldo pendiente de una sede
//  Lo usa la app móvil (movil.html → módulo SINPE). Sin red ni DOM: recibe los
//  cierres finales de la sede (los mismos que lee el desglose de caja.html) y
//  arma el detalle en palabras: qué días sobró o faltó, qué transferencias
//  entraron sin cobro (o qué cobros no tienen su transferencia), qué pagos
//  parecen ser el mismo en días distintos y una nota sugerida para aclarar.
//  Pruebas: tests/sinpe_explicar.test.js
// ══════════════════════════════════════════════════════════════════════════
(function (root) {
  const r0 = v => Math.round(Number(v) || 0);
  const fmt = n => '₡' + r0(n).toLocaleString('es-CR');
  const dm = s => { const [, m, d] = String(s || '').split('-'); return d && m ? `${Number(d)}/${Number(m)}` : String(s || ''); };
  const tokens = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !['del', 'las', 'los', 'por', 'sinpe', 'pago', 'factura', 'caja'].includes(w));
  const mismoNombre = (a, b) => { const ta = tokens(a), tb = tokens(b); return ta.some(x => tb.some(y => y.startsWith(x) || x.startsWith(y))); };

  // rows: cierres finales de la sede con sinpe_reporte, del más nuevo al más viejo
  // (id, fecha, turno_num, sinpe_pendiente, sinpe_reporte). Mismo cálculo que aclDesglose() de caja.html.
  function dias(rows) {
    return (rows || []).map(c => {
      const sr = c.sinpe_reporte || {}; const g = sr.cruce || null;
      const recibido = r0(sr.nuevosMonto), facturado = r0(sr.facturado);
      const faltan = g ? [...(g.sinTrans || []).map(x => ({ cliente: x.cliente, monto: r0(x.total), cuando: x.cuando || '', tipo: 'sin transferencia' })),
                          ...(g.refSinTrans || []).map(x => ({ cliente: x.cliente, monto: r0(x.total), cuando: 'ref …' + (x.ref || ''), tipo: 'la referencia no está en el reporte' }))] : [];
      const sobran = g ? (g.sinCobro || []).map(x => ({ cliente: x.origen || 'Sin nombre', monto: r0(x.monto), cuando: x.cuando || '', detalle: x.detalle || '', ref: x.ref || '' })) : [];
      const montos = g ? (g.difMonto || []).map(x => ({ cliente: x.cliente, facturado: r0(x.facturado), recibido: r0(x.recibido), origen: x.origen || '' })) : [];
      const comp = g ? (g.compartidas || []).filter(x => r0(x.recibido) - r0(x.suma) > 5).map(x => ({ clientes: x.clientes || [], sobra: r0(x.recibido) - r0(x.suma), ref: x.ref || '' })) : [];
      return { id: c.id, fecha: c.fecha, turno: c.turno_num, recibido, facturado, delta: recibido - facturado, aclarado: r0(sr.aclarado),
               antes: r0(sr.pendPrev), despues: r0(c.sinpe_pendiente), acl: sr.aclaraciones || [], cruce: !!g, faltan, sobran, montos, comp };
    });
  }
  // Desde el último día en que el saldo arrancó en 0 (o con el otro signo) hasta hoy
  function tramo(ds, max) {
    if (!ds.length) return [];
    const signo = Math.sign(ds[0].despues); let corte = ds.length;
    for (let i = 0; i < ds.length; i++) { if (ds[i].antes === 0 || Math.sign(ds[i].antes) !== signo) { corte = i + 1; break; } }
    return ds.slice(0, Math.min(corte, max || 30));
  }

  // El mismo pago visto dos veces: una transferencia sin cobro un día y un cobro sin transferencia otro día,
  // por el mismo monto (±₡100). Se compensan entre sí: no explican el saldo, pero conviene saberlo.
  function emparejar(trams) {
    const tr = [], co = [];
    trams.forEach(d => { d.sobran.forEach(t => tr.push({ ...t, fecha: d.fecha })); d.faltan.forEach(f => co.push({ ...f, fecha: d.fecha })); });
    const pares = [];
    tr.forEach(t => {
      let mejor = null, mp = -1;
      co.filter(c => !c.usado && Math.abs(c.monto - t.monto) <= 100).forEach(c => {
        const p = (c.monto === t.monto ? 2 : 0) + (mismoNombre(c.cliente, t.cliente + ' ' + t.detalle) ? 3 : 0) + (c.fecha !== t.fecha ? 1 : 0);
        if (p > mp) { mp = p; mejor = c; }
      });
      if (mejor && mp >= 3) { mejor.usado = true; t.usado = true; pares.push({ trans: t, cobro: mejor, nombre: mismoNombre(mejor.cliente, t.cliente + ' ' + t.detalle) }); }
    });
    return { pares, transSueltas: tr.filter(t => !t.usado), cobrosSueltos: co.filter(c => !c.usado) };
  }

  function analizar(rows, saldoVigente) {
    const ds = dias(rows); const tr = tramo(ds);
    const saldo = saldoVigente != null ? r0(saldoVigente) : (ds[0] ? ds[0].despues : 0);
    const out = { saldo, tipo: saldo > 0 ? 'excedente' : saldo < 0 ? 'faltante' : 'cero', dias: tr, total: ds.length,
                  desde: tr.length ? tr[tr.length - 1].fecha : null, cortado: tr.length < ds.length,
                  parrafos: [], items: [], pares: [], montos: [], sinDetalle: 0, nota: '' };
    if (!tr.length) { out.parrafos.push('Esta sede no tiene cierres finales con reporte SINPE.'); return out; }
    if (!saldo) { out.parrafos.push('El saldo SINPE está en ₡0: todo lo que entró por SINPE se facturó. No hay nada que aclarar.'); return out; }

    const exc = saldo > 0, monto = Math.abs(saldo);
    const pendDia = d => Math.max(0, Math.abs(d.delta) - d.aclarado);
    const diasMismo = tr.filter(d => Math.sign(d.delta) === Math.sign(saldo) && pendDia(d) > 0);
    const diasOtro = tr.filter(d => Math.sign(d.delta) === -Math.sign(saldo) && pendDia(d) > 0);
    const sMismo = diasMismo.reduce((a, d) => a + pendDia(d), 0), sOtro = diasOtro.reduce((a, d) => a + pendDia(d), 0);

    // 1) Qué es el saldo
    out.parrafos.push(exc
      ? `${fmt(monto)} de excedente: entró por SINPE más plata de la que se facturó. Puede ser un pago adelantado, un SINPE de otra sede o de otra cosa, o un cobro que falta facturar.`
      : `${fmt(monto)} de faltante: se facturó por SINPE más de lo que entró en el reporte. Puede ser un SINPE que llegó fuera del rango del reporte, a otro número, una factura duplicada o un cliente que transfirió de menos.`);
    // 2) Cómo se formó
    const rango = out.desde ? `desde el ${dm(out.desde)}${out.cortado ? ' (último día que arrancó en ₡0)' : ''}` : '';
    let como = `Se formó ${rango}: ${diasMismo.length} día(s) ${exc ? 'sobró' : 'faltó'} ${fmt(sMismo)}`;
    if (diasMismo.length) como += ` (${diasMismo.map(d => dm(d.fecha) + ' ' + fmt(pendDia(d))).join(', ')})`;
    if (diasOtro.length) como += ` y ${diasOtro.length} día(s) ${exc ? 'faltó' : 'sobró'} ${fmt(sOtro)}, que lo compensa en parte`;
    out.parrafos.push(como + '.');

    // 3) El detalle: qué transferencias / cobros lo explican
    const emp = emparejar(tr); out.pares = emp.pares;
    const lista = exc ? emp.transSueltas : emp.cobrosSueltos;
    out.items = lista.map(x => ({ ...x }));
    tr.forEach(d => d.montos.forEach(m => { const dif = m.recibido - m.facturado; if (dif && Math.sign(dif) === Math.sign(saldo)) out.montos.push({ ...m, fecha: d.fecha, dif }); }));
    if (exc) tr.forEach(d => d.comp.forEach(x => out.montos.push({ cliente: x.clientes.join(' + '), facturado: 0, recibido: x.sobra, origen: 'un solo SINPE para varios cobros', fecha: d.fecha, dif: x.sobra, comp: true })));
    const sItems = out.items.reduce((a, x) => a + x.monto, 0) + out.montos.reduce((a, x) => a + Math.abs(x.dif), 0);
    if (out.items.length) {
      out.parrafos.push(exc
        ? `Lo explican ${out.items.length} transferencia(s) que entraron sin un cobro que las respalde, por ${fmt(out.items.reduce((a, x) => a + x.monto, 0))} (abajo, con quién la mandó y cuándo).`
        : `Lo explican ${out.items.length} cobro(s) SINPE que no tienen su transferencia en el reporte, por ${fmt(out.items.reduce((a, x) => a + x.monto, 0))} (abajo, con el cliente y el día).`);
    }
    if (out.montos.length) out.parrafos.push(`Además hay ${out.montos.length} pago(s) donde lo transferido no es igual a lo facturado (${fmt(out.montos.reduce((a, x) => a + Math.abs(x.dif), 0))}).`);
    if (out.pares.length) out.parrafos.push(`${out.pares.length} pago(s) parecen ser el mismo en días distintos (la transferencia entró un día y se facturó otro). Se compensan solos: no hace falta aclararlos.`);
    out.sinDetalle = Math.max(0, monto - sItems);
    if (out.sinDetalle > 0) {
      const viejos = tr.filter(d => !d.cruce && Math.sign(d.delta) === Math.sign(saldo)).length;
      out.parrafos.push(`${fmt(out.sinDetalle)} no se pueden ligar a un pago concreto${viejos ? ` (${viejos} cierre(s) son anteriores al 13/10 y no guardaron el detalle de cada cobro)` : ' (diferencias que se cruzaron entre turnos o se compensaron con otros días)'}.`);
    } else if (sItems > monto) {
      out.parrafos.push(`El detalle suma ${fmt(sItems)}, más que el saldo: parte ya se compensó con días ${exc ? 'que faltó' : 'que sobró'}.`);
    }
    // 4) Qué hacer
    out.parrafos.push(exc
      ? 'Qué hacer: si alguna es un pago adelantado o falta facturarla, facturarla en WStudio con la referencia y no aclararla. Lo que no se va a facturar (otra sede, devolución, error del cliente) se aclara aquí con una nota.'
      : 'Qué hacer: si el SINPE llegó fuera del reporte, se aclara desde Caja (computadora) cargando el reporte que lo trae; si fue una factura duplicada, también desde Caja con el Informe corregido. Si es una diferencia que no se va a recuperar, la empresa la puede asumir aquí con una nota.');

    // Nota sugerida (máx. ~280 caracteres)
    const partes = out.items.map(x => `${x.cliente} ${dm(x.fecha)} ${fmt(x.monto)}${x.detalle ? ' "' + x.detalle + '"' : ''}`)
      .concat(out.montos.map(m => `${m.cliente} ${dm(m.fecha)} ${m.comp ? 'sobró ' + fmt(m.dif) : 'transfirió ' + fmt(m.recibido) + ' y se facturó ' + fmt(m.facturado)}`));
    let nota = exc ? 'Excedente SINPE: ' : 'Faltante SINPE: ';
    nota += partes.length ? partes.join('; ') : `diferencia acumulada desde el ${dm(out.desde)}`;
    out.nota = nota.length > 280 ? nota.slice(0, 277) + '…' : nota;
    return out;
  }

  const api = { analizar, dias, tramo, emparejar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SinpeExplicar = api;
})(typeof window !== 'undefined' ? window : globalThis);
