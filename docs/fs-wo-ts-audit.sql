-- ============================================================================
-- AUDITORIA fs_wo_ts_ (submisiones generadas por work order + timesheet)
--
-- Contexto:
--   El backend genera una submission sintetica por cada (work_order_id,
--   shift_id, template_id) con un id determinista:
--     fs_wo_ts_ + sha256(JSON.stringify([workOrderId, shiftId, templateId]))
--                    .slice(0, 48)
--   Ver backend/src/modules/operations/services/form-submissions.service.ts
--   (bloque "identity" / createHash('sha256')) y el prefijo en
--   form-submissions.service.ts:4039.
--
-- Requisitos: PostgreSQL 14+ (sha256() nativo, NO requiere pgcrypto).
--   Si el server fuera < 14:  CREATE EXTENSION pgcrypto;  y usar
--   digest(convert_to(x, 'UTF8'), 'sha256') en lugar de sha256(convert_to(x,'UTF8')).
--
-- Ejecutar contra PRODUCCION (solo lectura, no modifica datos).
-- ============================================================================

-- 0) Contexto rapido
SELECT count(*) AS fs_wo_ts_total
FROM form_submissions
WHERE left(id, 9) = 'fs_wo_ts_';

-- ============================================================================
-- A) INTEGRIDAD DEL ID DETERMINISTA
--    LEFT JOIN a proposito: si el shift fue borrado, computed_id queda NULL
--    y la fila aparece con matches = false (no se oculta).
--    Esperado: matches = true en todas las filas.
-- ============================================================================
WITH calc AS (
  SELECT
    fs.id,
    fs.shift_id,
    fs.work_order_id AS fs_work_order_id,
    fs.template_id,
    ws.work_order_id AS shift_work_order_id,
    CASE WHEN ws.id IS NULL THEN NULL
      ELSE '["' || ws.work_order_id || '","' || ws.id || '","' || fs.template_id || '"]'
    END AS identity
  FROM form_submissions fs
  LEFT JOIN work_order_shifts ws ON ws.id = fs.shift_id
  WHERE left(fs.id, 9) = 'fs_wo_ts_'
)
SELECT
  c.id AS existing_id,
  c.shift_id,
  c.template_id,
  'fs_wo_ts_' || substr(encode(sha256(convert_to(c.identity, 'UTF8')), 'hex'), 1, 48) AS computed_id,
  (c.id = 'fs_wo_ts_' || substr(encode(sha256(convert_to(c.identity, 'UTF8')), 'hex'), 1, 48)) AS matches
FROM calc c
ORDER BY c.id;

-- ============================================================================
-- B) HUERFANOS / work_order_id INCONSISTENTE
--    Si fs.work_order_id != ws.work_order_id, remove() no borra la fila
--    (form-submissions.service.ts:4040 filtra por work_order_id + shift_id).
--    Esperado: 0 filas.
-- ============================================================================
SELECT
  fs.id,
  fs.shift_id,
  fs.work_order_id AS fs_work_order_id,
  ws.work_order_id AS shift_work_order_id,
  (ws.id IS NULL) AS shift_inexistente
FROM form_submissions fs
LEFT JOIN work_order_shifts ws ON ws.id = fs.shift_id
WHERE left(fs.id, 9) = 'fs_wo_ts_'
  AND (ws.id IS NULL OR fs.work_order_id IS DISTINCT FROM ws.work_order_id);

-- ============================================================================
-- C) MARCADOR _sourceWorkOrderSubmissionId
--    'SIN MARCADOR' es CRITICO: timesheets.service.ts:622 solo salta las
--    filas que lo tienen -> sin el, las horas se reconcilian dos veces.
--    Esperado: estado = 'ok' en todas las filas.
-- ============================================================================
SELECT
  fs.id,
  fs.shift_id,
  fs.data ->> '_sourceWorkOrderSubmissionId' AS source_id,
  CASE
    WHEN fs.data ->> '_sourceWorkOrderSubmissionId' IS NULL
      THEN 'SIN MARCADOR (se reconcilia dos veces)'
    WHEN s.id IS NULL
      THEN 'MARCADOR APUNTA A FILA INEXISTENTE'
    WHEN s.shift_id IS DISTINCT FROM fs.shift_id
      THEN 'MARCADOR APUNTA A OTRO SHIFT'
    ELSE 'ok'
  END AS estado
FROM form_submissions fs
LEFT JOIN form_submissions s
  ON s.id = fs.data ->> '_sourceWorkOrderSubmissionId'
WHERE left(fs.id, 9) = 'fs_wo_ts_'
ORDER BY fs.id;

-- ============================================================================
-- D) DUPLICADOS POR IDENTIDAD (work_order_id, shift_id, template_id)
--    El id determinista lo hace imposible en filas canonicas.
--    Esperado: 0 filas.
-- ============================================================================
SELECT
  work_order_id,
  shift_id,
  template_id,
  count(*) AS filas,
  array_agg(id ORDER BY id) AS ids
FROM form_submissions
WHERE left(id, 9) = 'fs_wo_ts_'
GROUP BY work_order_id, shift_id, template_id
HAVING count(*) > 1;

-- ============================================================================
-- E) SUBMISSIONS TIMESHEET NO GENERADAS (posible doble conteo de horas)
--    Se reconcilian por timesheets.service.ts (no por el prefijo fs_wo_ts_).
--    Cada fila aqui es una submission whose template es timesheet y que
--    ademas genera/compite con una fila fs_wo_ts_ del mismo shift.
-- ============================================================================
SELECT
  s.id,
  s.shift_id,
  s.work_order_id,
  s.template_id,
  t.name,
  t.category
FROM form_submissions s
JOIN form_templates t ON t.id = s.template_id
WHERE left(s.id, 9) <> 'fs_wo_ts_'
  AND s.status = 'submitted'
  AND lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g'))
    NOT LIKE '%work order%'
  AND lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g'))
    NOT LIKE '%workorder%'
  AND (
    lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g')) LIKE '%timesheet%'
    OR lower(regexp_replace(coalesce(t.name, ''), '[_\s-]+', ' ', 'g')) LIKE '%timesheet%'
  )
ORDER BY s.id;

-- ============================================================================
-- F) COBERTURA: shifts con template timesheet y su id esperado
--    rows_existentes = 0 -> falta generar (o no se completo el timesheet).
-- ============================================================================
WITH ts_templates AS (
  SELECT t.id
  FROM form_templates t
  WHERE lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g'))
          NOT LIKE '%work order%'
    AND lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g'))
          NOT LIKE '%workorder%'
    AND (
      lower(regexp_replace(coalesce(t.category, ''), '[_\s-]+', ' ', 'g')) LIKE '%timesheet%'
      OR lower(regexp_replace(coalesce(t.name, ''), '[_\s-]+', ' ', 'g')) LIKE '%timesheet%'
    )
),
pairs AS (
  SELECT
    ws.id AS shift_id,
    ws.work_order_id,
    f.template_id,
    '["' || ws.work_order_id || '","' || ws.id || '","' || f.template_id || '"]' AS identity
  FROM work_order_shifts ws
  CROSS JOIN LATERAL unnest(ws.form_template_ids) AS f(template_id)
  JOIN ts_templates tt ON tt.id = f.template_id
)
SELECT
  p.shift_id,
  p.work_order_id,
  p.template_id,
  'fs_wo_ts_' || substr(encode(sha256(convert_to(p.identity, 'UTF8')), 'hex'), 1, 48) AS expected_id,
  (SELECT count(*) FROM form_submissions fs
    WHERE fs.id = 'fs_wo_ts_' || substr(
      encode(sha256(convert_to(p.identity, 'UTF8')), 'hex'), 1, 48
    )
  ) AS rows_existentes
FROM pairs p
ORDER BY p.shift_id;
