-- =============================================================================
-- 0029_almacen_bases.sql — Almacén: la base para consultar el inventario a cualquier fecha y hora
--
-- Pedido de Mariana del 2026-12-02 (documentation/ALMACEN.md, "Consultas a cualquier fecha y hora"): filtros de fecha, hora y
-- minuto en la página, con el tablero y el Excel calculados a ese momento. El api calcula el corte al momento
-- (src/almacen/consulta/) con una lectura de Maximo guardada aquí: las tablas que usa el cálculo, ya normalizadas, en un .json.gz
-- (unos 1.5 MB), más su INVENTARIO AL CORTE del 9-nov. El api no lee Maximo: la base la arma
-- documentation/inventario_henry/exportar_base.js y la carga `npm run almacen:cargar-base` en un contenedor efímero, como los cortes.
--   * Se puede consultar de consulta_desde a consulta_hasta (el minuto en que empezó la lectura): de lo de después no se sabe nada
--     hasta que se cargue otra base.
--   * Una sola base publicada (índice parcial). Una base nueva deja la anterior 'reemplazado'; cargar otra vez una reemplazada la
--     vuelve a publicar. Nada se borra.
--   * La llave de la carga es el sha256 del archivo.
--   * Las fechas son hora de México, sin zona, como en almacen_cortes.
-- Aditiva: una tabla nueva; no toca las del 0026 y el 0027. (La 0028 la tiene apartada la marca "Es comprador" de compras.)
--
-- Despliegue: en el servidor B ANTES del rebuild que incluya este código (el api nuevo lee esta tabla).
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE almacen_bases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  formato         varchar(30)   NOT NULL,
  -- La lectura de Maximo: el archivo que se bajó de A, su sha256 y cuándo empezó y terminó (hora de México, sin zona)
  lectura_archivo varchar(120)  NOT NULL,
  lectura_sha256  char(64)      NOT NULL,
  leido_desde     timestamp(0)  NOT NULL,
  leido_hasta     timestamp(0)  NOT NULL,
  -- El primer y el último corte que se pueden consultar
  consulta_desde  timestamp(0)  NOT NULL,
  consulta_hasta  timestamp(0)  NOT NULL,
  -- El paquete tal cual (.json.gz) y su sha256, que es la llave de la carga
  datos           bytea         NOT NULL,
  datos_sha256    char(64)      NOT NULL,
  -- Las filas de cada tabla, para revisar la carga
  filas           jsonb         NOT NULL,
  estado          varchar(12)   NOT NULL DEFAULT 'publicado',
  cargado_por     varchar(120)  NOT NULL,
  cargado_en      timestamptz   NOT NULL DEFAULT now(),
  reemplazado_en  timestamptz,
  CONSTRAINT uq_almacen_bases_datos     UNIQUE (datos_sha256),
  CONSTRAINT ck_almacen_bases_estado    CHECK (estado IN ('publicado', 'reemplazado')),
  CONSTRAINT ck_almacen_bases_reemplazo CHECK ((estado = 'reemplazado') = (reemplazado_en IS NOT NULL)),
  CONSTRAINT ck_almacen_bases_sha256
    CHECK (datos_sha256 ~ '^[0-9a-f]{64}$' AND lectura_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_almacen_bases_formato   CHECK (btrim(formato) <> ''),
  CONSTRAINT ck_almacen_bases_datos     CHECK (octet_length(datos) > 0),
  CONSTRAINT ck_almacen_bases_lectura   CHECK (btrim(lectura_archivo) <> '' AND leido_desde <= leido_hasta),
  -- Después de que empezó la lectura no se sabe qué pasó: la consulta llega hasta ahí
  CONSTRAINT ck_almacen_bases_consulta  CHECK (consulta_desde < consulta_hasta AND consulta_hasta <= leido_desde),
  CONSTRAINT ck_almacen_bases_filas     CHECK (jsonb_typeof(filas) = 'object')
);

-- Una sola base publicada
CREATE UNIQUE INDEX uq_almacen_bases_publicada ON almacen_bases ((true)) WHERE estado = 'publicado';

COMMENT ON TABLE almacen_bases IS
  'Almacén (0029): una lectura de Maximo con las tablas que usa el cálculo del inventario al corte (src/almacen/consulta/), para consultar el inventario a cualquier fecha y hora entre consulta_desde y consulta_hasta. La carga npm run almacen:cargar-base; una sola publicada, nada se borra.';
COMMENT ON COLUMN almacen_bases.datos IS
  'El paquete almacen-base/1 tal cual (.json.gz): tablas por columnas, ya normalizadas, y su INVENTARIO AL CORTE del 9-nov (documentation/inventario_henry/exportar_base.js).';
COMMENT ON COLUMN almacen_bases.consulta_hasta IS
  'El último corte que se puede consultar: el minuto en que empezó la lectura de Maximo (hora de México, sin zona).';

-- -----------------------------------------------------------------------------
-- Permisos, como en almacen_cortes: sin DELETE, y de una base solo cambian su estado y la fecha en que se reemplazó. En dev, los
-- default privileges dan arwd en toda tabla nueva: se revoca explícito.
-- -----------------------------------------------------------------------------
REVOKE UPDATE, DELETE, TRUNCATE ON almacen_bases FROM abent3t_app;
GRANT SELECT, INSERT ON almacen_bases TO abent3t_app;
GRANT UPDATE (estado, reemplazado_en) ON almacen_bases TO abent3t_app;

COMMIT;
