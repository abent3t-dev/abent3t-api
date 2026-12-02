import {
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { Worker } from 'worker_threads';
import { PrismaService } from '../prisma/prisma.service';
import { resumir, resumirDevoluciones, totalesDe } from './almacen-resumen';
import { almacenesDelFiltro, sinZona } from './almacen.service';
import { GRUPOS } from './consulta/calculo';
import { nombreExcel } from './consulta/excel';
import {
  Motor,
  type ExcelConsulta,
  type Pedido,
  type Respuesta,
  type ResultadoConsulta,
} from './consulta/motor';
import { fechaLarga } from './consulta/notas';
import { VERSION_REPORTE } from './consulta/reporte';

/** La base publicada, sin sus datos (que se leen solo cuando el hilo no la tiene). */
interface BasePublicada {
  id: string;
  desde: string;
  hasta: string;
  lectura: { archivo: string; inicio: string; fin: string };
  cargadaEn: string;
}

/**
 * Un error del cálculo, con su mensaje en español para la página: los de Nest
 * pasan tal cual; los demás (por ejemplo, "No hay tipo de cambio…") van como
 * 500 con su mensaje, no como "Internal server error".
 */
const comoHttp = (e: unknown): HttpException =>
  e instanceof HttpException
    ? e
    : new InternalServerErrorException(
        e instanceof Error ? e.message : String(e),
      );

/** Quién calcula: un hilo aparte en el api compilado; en las pruebas, el mismo proceso. */
interface Calculadora {
  consulta(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ): Promise<ResultadoConsulta>;
  excel(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ): Promise<ExcelConsulta>;
  cerrar(): Promise<void>;
}

class CalculadoraEnProceso implements Calculadora {
  private motor = new Motor();
  private async lista(base: BasePublicada, datos: () => Promise<Uint8Array>) {
    if (this.motor.baseCargada() !== base.id)
      this.motor.cargar(base.id, await datos());
  }
  async consulta(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ) {
    await this.lista(base, datos);
    return this.motor.consulta(base.id, corte);
  }
  async excel(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ) {
    await this.lista(base, datos);
    return this.motor.excel(base.id, corte);
  }
  cerrar() {
    return Promise.resolve();
  }
}

/** Un pedido sin su número (el Omit de una unión, por cada variante). */
type SinId<T> = T extends unknown ? Omit<T, 'id'> : never;

/**
 * Sin pedidos por este tiempo, el hilo se cierra y suelta la memoria. En dev, con el hilo trabajando el api llega a unos 850 MB (el
 * pico es al armar un Excel) y sin él vuelve a unos 300 MB.
 */
const HILO_INACTIVO_MS = 5 * 60_000;
/** Un pedido que tarda más se da por perdido y el hilo se reinicia. */
const PEDIDO_MS = 180_000;

class CalculadoraEnHilo implements Calculadora {
  private readonly log = new Logger('AlmacenConsulta');
  private hilo: Worker | null = null;
  private baseEnHilo: string | null = null;
  private cargando: Promise<void> | null = null;
  private siguiente = 1;
  private pendientes = new Map<
    number,
    {
      resolve: (r: Respuesta) => void;
      reject: (e: Error) => void;
      reloj: NodeJS.Timeout;
    }
  >();
  private inactivo: NodeJS.Timeout | null = null;

  constructor(private readonly archivo: string) {}

  private abrir(): Worker {
    if (this.hilo) return this.hilo;
    const hilo = new Worker(this.archivo, {
      // Si el hilo pasa de esto, se cae él solo (el api sigue) y el pedido regresa un error.
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
    hilo.on('message', (r: Respuesta) => {
      const p = this.pendientes.get(r.id);
      if (!p) return;
      clearTimeout(p.reloj);
      this.pendientes.delete(r.id);
      p.resolve(r);
    });
    const caido = (motivo: string) => {
      if (this.hilo !== hilo) return;
      this.log.warn(`El hilo de las consultas se cerró: ${motivo}`);
      this.olvidar(
        new ServiceUnavailableException(
          'El cálculo se interrumpió; intenta de nuevo',
        ),
      );
    };
    hilo.on('error', (e) => caido(e.message));
    hilo.on('exit', (code) => caido(`código ${code}`));
    // No detiene la salida del api: el servidor lo mantiene vivo, y al cerrar se termina en onModuleDestroy.
    hilo.unref();
    this.hilo = hilo;
    return hilo;
  }

  /** Suelta el hilo y rechaza lo pendiente. */
  private olvidar(error: Error) {
    const hilo = this.hilo;
    this.hilo = null;
    this.baseEnHilo = null;
    this.cargando = null;
    for (const p of this.pendientes.values()) {
      clearTimeout(p.reloj);
      p.reject(error);
    }
    this.pendientes.clear();
    if (hilo) void hilo.terminate();
  }

  private pedir(p: SinId<Pedido>): Promise<Respuesta> {
    const hilo = this.abrir();
    const id = this.siguiente++;
    if (this.inactivo) clearTimeout(this.inactivo);
    this.inactivo = setTimeout(() => {
      if (!this.pendientes.size) this.olvidar(new Error('hilo inactivo'));
    }, HILO_INACTIVO_MS);
    this.inactivo.unref();
    return new Promise<Respuesta>((resolve, reject) => {
      const reloj = setTimeout(() => {
        this.log.warn(`Un pedido ${p.tipo} tardó más de ${PEDIDO_MS} ms`);
        this.olvidar(
          new ServiceUnavailableException(
            'El cálculo tardó demasiado; intenta de nuevo',
          ),
        );
      }, PEDIDO_MS);
      this.pendientes.set(id, { resolve, reject, reloj });
      hilo.postMessage({ ...p, id } as Pedido);
    });
  }

  private async lista(base: BasePublicada, datos: () => Promise<Uint8Array>) {
    if (this.baseEnHilo === base.id && this.hilo) return;
    if (!this.cargando)
      this.cargando = (async () => {
        const r = await this.pedir({
          tipo: 'cargar',
          baseId: base.id,
          datos: await datos(),
        });
        if (!r.ok) throw new InternalServerErrorException(r.error);
        this.baseEnHilo = base.id;
      })().finally(() => {
        this.cargando = null;
      });
    await this.cargando;
    if (this.baseEnHilo !== base.id) await this.lista(base, datos);
  }

  async consulta(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ) {
    await this.lista(base, datos);
    const r = await this.pedir({ tipo: 'consulta', baseId: base.id, corte });
    if (!r.ok) throw new InternalServerErrorException(r.error);
    return r.resultado!;
  }

  async excel(
    base: BasePublicada,
    datos: () => Promise<Uint8Array>,
    corte: string,
  ) {
    await this.lista(base, datos);
    const r = await this.pedir({ tipo: 'excel', baseId: base.id, corte });
    if (!r.ok) throw new InternalServerErrorException(r.error);
    return r.excel!;
  }

  async cerrar() {
    if (this.inactivo) clearTimeout(this.inactivo);
    const hilo = this.hilo;
    this.olvidar(new ServiceUnavailableException('El api se está cerrando'));
    if (hilo) await hilo.terminate();
  }
}

const CORTE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
/** Los cortes calculados que se guardan para la página (detalle, existencias y devoluciones de un mismo corte)… */
const RESULTADOS_EN_CACHE = 4;
/** …y se sueltan cuando nadie consulta, como el hilo. */
const RESULTADOS_MS = HILO_INACTIVO_MS;
/** La base publicada se vuelve a leer cada minuto: una carga nueva se ve sin reiniciar el api. */
const BASE_MS = 60_000;

/**
 * Almacén (0029) — consultas del inventario a cualquier fecha y hora (pedido
 * de Mariana del 2-dic; documentation/ALMACEN.md). Calcula el corte con la
 * base publicada (una lectura de Maximo, en almacen_bases) en un hilo aparte,
 * y lo regresa con la misma forma que un corte cargado, para que la página no
 * cambie. Solo lee.
 */
@Injectable()
export class AlmacenConsultaService implements OnModuleDestroy {
  private readonly calculadora: Calculadora;
  private base: { valor: BasePublicada | null; leidaEn: number } | null = null;
  private resultados = new Map<string, ResultadoConsulta>();
  private enCurso = new Map<string, Promise<ResultadoConsulta>>();
  private soltar: NodeJS.Timeout | null = null;
  private readonly log = new Logger('AlmacenConsulta');

  constructor(private readonly prisma: PrismaService) {
    // El hilo es el archivo compilado (dist/almacen/consulta/consulta.worker.js); sin él (pruebas), el mismo proceso.
    const hilo = join(__dirname, 'consulta', 'consulta.worker.js');
    const enHilo = existsSync(hilo);
    this.calculadora = enHilo
      ? new CalculadoraEnHilo(hilo)
      : new CalculadoraEnProceso();
    if (!enHilo && process.env.NODE_ENV === 'production')
      this.log.error(
        `No está ${hilo}: las consultas a otra fecha se calculan en el mismo proceso y un Excel detiene al api unos segundos. Revisa el build.`,
      );
  }

  async onModuleDestroy() {
    await this.calculadora.cerrar();
  }

  private async basePublicada(): Promise<BasePublicada | null> {
    if (this.base && Date.now() - this.base.leidaEn < BASE_MS)
      return this.base.valor;
    const b = await this.prisma.almacen_bases.findFirst({
      where: { estado: 'publicado' },
      select: {
        id: true,
        lectura_archivo: true,
        leido_desde: true,
        leido_hasta: true,
        consulta_desde: true,
        consulta_hasta: true,
        cargado_en: true,
      },
    });
    const valor = b
      ? {
          id: b.id,
          desde: sinZona(b.consulta_desde)!,
          hasta: sinZona(b.consulta_hasta)!,
          lectura: {
            archivo: b.lectura_archivo,
            inicio: sinZona(b.leido_desde)!,
            fin: sinZona(b.leido_hasta)!,
          },
          cargadaEn: b.cargado_en.toISOString(),
        }
      : null;
    if (this.base?.valor?.id !== valor?.id) this.resultados.clear();
    this.base = { valor, leidaEn: Date.now() };
    return valor;
  }

  private datosDe(id: string) {
    return async () => {
      const b = await this.prisma.almacen_bases.findUnique({
        where: { id },
        select: { datos: true },
      });
      if (!b) throw new NotFoundException('La base del almacén ya no está');
      return new Uint8Array(b.datos);
    };
  }

  /** Lo que se puede consultar: el rango y de qué lectura de Maximo sale. */
  async rango() {
    const b = await this.basePublicada();
    if (!b) return { disponible: false as const };
    return {
      disponible: true as const,
      desde: b.desde,
      hasta: b.hasta,
      lectura: b.lectura,
      cargadaEn: b.cargadaEn,
    };
  }

  /**
   * 'AAAA-MM-DDTHH:MM' (los segundos se ignoran: el corte es al minuto) →
   * 'AAAA-MM-DDTHH:MM:00', dentro del rango de la base. Si no, 400.
   */
  private async corteValido(texto: string) {
    const b = await this.basePublicada();
    if (!b)
      throw new NotFoundException(
        'Todavía no hay información de Maximo cargada para consultar otras fechas',
      );
    const x = CORTE.exec(texto ?? '');
    const [, y, mo, d, h, mi] = x ?? [];
    const fecha = x ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi)) : null;
    if (
      !fecha ||
      fecha.getUTCMonth() !== +mo - 1 ||
      fecha.getUTCDate() !== +d ||
      +h > 23 ||
      +mi > 59
    )
      throw new BadRequestException(
        'La fecha y hora del corte no es válida (AAAA-MM-DDTHH:MM)',
      );
    const corte = `${y}-${mo}-${d}T${h}:${mi}:00`;
    if (corte < b.desde || corte > b.hasta)
      throw new BadRequestException(
        `Solo hay información de Maximo del ${fechaLarga(b.desde)} al ${fechaLarga(b.hasta)}`,
      );
    return { base: b, corte };
  }

  private async resultado(texto: string): Promise<ResultadoConsulta> {
    const { base, corte } = await this.corteValido(texto);
    if (this.soltar) clearTimeout(this.soltar);
    this.soltar = setTimeout(() => this.resultados.clear(), RESULTADOS_MS);
    this.soltar.unref();
    const k = `${base.id}|${corte}`;
    const guardado = this.resultados.get(k);
    if (guardado) {
      this.resultados.delete(k);
      this.resultados.set(k, guardado);
      return guardado;
    }
    let p = this.enCurso.get(k);
    if (!p) {
      p = this.calculadora
        .consulta(base, this.datosDe(base.id), corte)
        .catch((e: unknown) => {
          throw comoHttp(e);
        })
        .then((r) => {
          this.resultados.set(k, r);
          // Los más viejos salen primero (el Map guarda el orden de entrada).
          for (const viejo of this.resultados.keys()) {
            if (this.resultados.size <= RESULTADOS_EN_CACHE) break;
            this.resultados.delete(viejo);
          }
          return r;
        })
        .finally(() => this.enCurso.delete(k));
      this.enCurso.set(k, p);
    }
    return p;
  }

  /**
   * El filtro de almacén de una consulta: como en un corte cargado, pero una
   * ubicación de Maximo o un grupo sin saldo a esa fecha también valen (el
   * filtro queda vacío). Así, al mover la fecha con un almacén elegido no sale
   * un error.
   */
  private almacenes(r: ResultadoConsulta, ubicacion?: string) {
    const u = ubicacion?.trim();
    if (u && !r.ubicaciones.some((x) => x.clave === u || x.grupo === u)) {
      if (r.ubicacionesMaximo.includes(u)) return [u];
      if ((GRUPOS as readonly string[]).includes(u)) return [];
    }
    return almacenesDelFiltro(r.ubicaciones, 'TODOS', ubicacion);
  }

  /** El corte calculado con sus notas, los totales y el resumen de lo que deja el filtro, con la forma de un corte cargado. */
  async detalle(texto: string, ubicacion?: string) {
    const r = await this.resultado(texto);
    const almacenes = this.almacenes(r, ubicacion);
    const filas = almacenes
      ? r.existencias.filter((f) => almacenes.includes(f.almacen))
      : r.existencias;
    return {
      id: `consulta-${r.corte}`,
      almacen: 'TODOS',
      fechaCorte: r.corte,
      version: 1,
      versionReporte: VERSION_REPORTE,
      estado: 'publicado' as const,
      revision: null,
      aceptadoEn: null,
      titulo: r.titulo,
      fuente: r.fuente,
      ubicaciones: r.ubicaciones,
      archivo: { nombre: nombreExcel(r.corte), sha256: null },
      cargadoEn: r.calculadoEn,
      reemplazadoEn: null,
      consulta: {
        calculadoEn: r.calculadoEn,
        desdeDevoluciones: r.desdeDevoluciones,
        negativos: r.negativos,
      },
      filtro: ubicacion?.trim() || null,
      almacenes: almacenes ?? [...new Set(filas.map((f) => f.almacen))],
      totales: totalesDe(filas),
      notas: r.notas,
      resumen: resumir(filas, r.corte),
    };
  }

  /** Lo que queda de cada entrada al corte (primero lo que tiene costo), con la forma de un corte cargado. */
  async existencias(texto: string, ubicacion?: string) {
    const r = await this.resultado(texto);
    const almacenes = this.almacenes(r, ubicacion);
    return almacenes
      ? r.existencias.filter((f) => almacenes.includes(f.almacen))
      : r.existencias;
  }

  /** Las devoluciones sin OT del periodo de la consulta, con su resumen. */
  async devoluciones(texto: string) {
    const r = await this.resultado(texto);
    return {
      lineas: r.devoluciones,
      resumen: resumirDevoluciones(r.devoluciones, r.devolucionesPorMes),
    };
  }

  /** El Excel de la consulta, generado al momento. */
  async excel(texto: string) {
    const { base, corte } = await this.corteValido(texto);
    const x = await this.calculadora
      .excel(base, this.datosDe(base.id), corte)
      .catch((e: unknown) => {
        throw comoHttp(e);
      });
    return { nombre: x.nombre, archivo: Buffer.from(x.archivo) };
  }
}
