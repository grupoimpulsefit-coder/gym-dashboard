// Pruebas del detalle del saldo SINPE (sinpe_explicar.js). Correr: npm test
const test = require('node:test');
const assert = require('node:assert');
const S = require('../sinpe_explicar.js');

// Cierre final con su resumen SINPE (como lo guarda caja.html)
const cierre = (fecha, pendPrev, recibido, facturado, cruce, extra = {}) => ({
  id: 'c-' + fecha, fecha, turno_num: 1, sinpe_pendiente: pendPrev + recibido - facturado,
  sinpe_reporte: { pendPrev, nuevosMonto: recibido, facturado, cruce, ...extra },
});
const cruce = (o = {}) => ({ sinTrans: [], refSinTrans: [], sinCobro: [], difMonto: [], compartidas: [], ...o });

test('saldo en 0: no hay nada que aclarar', () => {
  const a = S.analizar([cierre('2026-11-20', 0, 50000, 50000, cruce())]);
  assert.strictEqual(a.tipo, 'cero');
  assert.match(a.parrafos[0], /₡0/);
});

test('excedente: lista las transferencias sin cobro y sugiere la nota', () => {
  const rows = [
    cierre('2026-11-21', 20000, 30000, 30000, cruce()),
    cierre('2026-11-20', 0, 45000, 25000, cruce({ sinCobro: [{ origen: 'ANA MORA SOLIS', cuando: '8:15', monto: 20000, detalle: 'mensualidad dic', ref: '123456' }] })),
    cierre('2026-11-19', 0, 10000, 10000, cruce()),
  ];
  const a = S.analizar(rows, 20000);
  assert.strictEqual(a.tipo, 'excedente');
  assert.strictEqual(a.desde, '2026-11-20');
  assert.strictEqual(a.items.length, 1);
  assert.strictEqual(a.items[0].cliente, 'ANA MORA SOLIS');
  assert.strictEqual(a.sinDetalle, 0);
  assert.match(a.nota, /ANA MORA SOLIS 20\/11 ₡20[ .,  ]?000 "mensualidad dic"/);
  assert.ok(a.parrafos.some(p => /1 transferencia/.test(p)));
});

test('mismo pago en dos días: se empareja y no se cuenta como excedente', () => {
  const rows = [
    cierre('2026-11-21', 25000, 0, 15000, cruce({ sinTrans: [{ cliente: 'Luis Rojas', cuando: '9:00', total: 15000 }] })),
    cierre('2026-11-20', 0, 25000, 0, cruce({ sinCobro: [
      { origen: 'LUIS ROJAS', cuando: '19:40', monto: 15000, detalle: '', ref: '1' },
      { origen: 'MARTA', cuando: '10:00', monto: 10000, detalle: 'devolucion', ref: '2' } ] })),
  ];
  const a = S.analizar(rows, 10000);
  assert.strictEqual(a.pares.length, 1);
  assert.strictEqual(a.pares[0].trans.cliente, 'LUIS ROJAS');
  assert.deepStrictEqual(a.items.map(x => x.cliente), ['MARTA']);
  assert.strictEqual(a.sinDetalle, 0);
});

test('faltante: lista los cobros sin transferencia y los montos distintos', () => {
  const rows = [cierre('2026-11-22', 0, 20000, 32000, cruce({
    sinTrans: [{ cliente: 'Pedro Vargas', cuando: '7:10', total: 10000 }],
    difMonto: [{ cliente: 'Sofía', facturado: 12000, recibido: 10000, origen: 'SOFIA' }],
  }))];
  const a = S.analizar(rows, -12000);
  assert.strictEqual(a.tipo, 'faltante');
  assert.deepStrictEqual(a.items.map(x => x.cliente), ['Pedro Vargas']);
  assert.strictEqual(a.montos.length, 1);
  assert.strictEqual(a.montos[0].dif, -2000);
  assert.strictEqual(a.sinDetalle, 0);
});

test('cierres sin detalle del cruce: avisa lo que no se puede ligar', () => {
  const rows = [cierre('2026-10-05', 0, 30000, 22000, null)];
  const a = S.analizar(rows, 8000);
  assert.strictEqual(a.sinDetalle, 8000);
  assert.ok(a.parrafos.some(p => /anteriores al 13\/10/.test(p)));
});

test('lo ya aclarado de un día no vuelve a contar', () => {
  const rows = [cierre('2026-11-20', 0, 30000, 20000, cruce(), { aclarado: 10000 })];
  const a = S.analizar(rows, 5000);
  assert.ok(!a.parrafos.some(p => /1 día\(s\) sobró ₡10/.test(p)));
});
