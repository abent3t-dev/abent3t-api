/**
 * Almacén — el hilo de las consultas a cualquier fecha y hora: recibe la base
 * y los pedidos de almacen-consulta.service.ts y contesta con el corte o su
 * Excel. Corre aparte para que un cálculo (décimas de segundo) o un Excel
 * (unos segundos) no detengan al resto del api.
 */
import { parentPort } from 'worker_threads';
import { Motor, type Pedido, type Respuesta } from './motor';

const motor = new Motor();
const contestar = (r: Respuesta) => parentPort!.postMessage(r);

async function atender(p: Pedido) {
  try {
    if (p.tipo === 'cargar') {
      motor.cargar(p.baseId, p.datos);
      contestar({ id: p.id, ok: true });
    } else if (p.tipo === 'consulta')
      contestar({
        id: p.id,
        ok: true,
        resultado: motor.consulta(p.baseId, p.corte),
      });
    else
      contestar({
        id: p.id,
        ok: true,
        excel: await motor.excel(p.baseId, p.corte),
      });
  } catch (e) {
    contestar({
      id: p.id,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

parentPort!.on('message', (p: Pedido) => void atender(p));
