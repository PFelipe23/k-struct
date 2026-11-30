import { z } from "zod";
import { planePoint, tolerance, type WorkPlane } from "./geometry";

const versions = [
  "AC1015",
  "AC1018",
  "AC1021",
  "AC1024",
  "AC1027",
  "AC1032",
] as const;
export const dxfUnits = {
  in: { code: 1, metres: 0.0254 },
  ft: { code: 2, metres: 0.3048 },
  mi: { code: 3, metres: 1609.344 },
  mm: { code: 4, metres: 0.001 },
  cm: { code: 5, metres: 0.01 },
  m: { code: 6, metres: 1 },
  km: { code: 7, metres: 1000 },
  yd: { code: 10, metres: 0.9144 },
  dm: { code: 14, metres: 0.1 },
};
export const dxfFileLimit = 2 * 1024 * 1024;
export const dxfReferenceLimit = 8;
const coordinate = z.number().min(-1e12).max(1e12);
const point2 = z.strictObject({ u: coordinate, v: coordinate });
const label = z.string().min(1).max(255);
const drawingSchema = z.strictObject({
  sourceName: label,
  version: z.enum(versions),
  declaredUnit: z.number().int().nonnegative().nullable(),
  layers: z
    .array(z.strictObject({ name: label, visible: z.boolean() }))
    .min(1)
    .max(256),
  segments: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(40),
        layer: label,
        a: point2,
        b: point2,
      }),
    )
    .min(1)
    .max(4096),
  ignored: z
    .array(z.strictObject({ kind: label, count: z.number().int().positive() }))
    .max(256),
});
export const dxfReferenceSchema = drawingSchema.extend({
  id: z.string().min(1).max(100),
  unit: z.enum(
    Object.keys(dxfUnits) as [
      keyof typeof dxfUnits,
      ...(keyof typeof dxfUnits)[],
    ],
  ),
  sourceOrigin: point2,
  targetOrigin: point2,
  scale: z.number().positive().max(1e9),
  angle: z.number().min(-360).max(360),
  plane: z.strictObject({
    kind: z.enum(["XY", "XZ", "YZ"]),
    offset: coordinate,
  }),
  visible: z.boolean(),
  snap: z.boolean(),
});
export type DxfDrawing = z.infer<typeof drawingSchema>;
export type DxfReference = z.infer<typeof dxfReferenceSchema>;
export type DxfUnit = DxfReference["unit"];

export function declaredDxfUnit(drawing: DxfDrawing): DxfUnit | undefined {
  return (Object.keys(dxfUnits) as DxfUnit[]).find(
    (key) => dxfUnits[key].code === drawing.declaredUnit,
  );
}

type Group = { code: number; value: string };
function group(groups: Group[], code: number) {
  return groups.find((item) => item.code === code)?.value;
}

function numeric(value: string | undefined, fallback = NaN) {
  if (value === undefined) return fallback;
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)
    ? Number(value)
    : NaN;
}

function standardExtrusion(groups: Group[]) {
  return (
    numeric(group(groups, 210), 0) === 0 &&
    numeric(group(groups, 220), 0) === 0 &&
    numeric(group(groups, 230), 1) === 1
  );
}

export function parseDxf(bytes: ArrayBuffer, sourceName: string): DxfDrawing {
  if (bytes.byteLength > dxfFileLimit)
    throw new Error("O arquivo DXF excede o limite de 2 MiB.");
  if (new Uint8Array(bytes).includes(0))
    throw new Error(
      "O DXF binário não é suportado. Exporte o desenho como DXF de texto.",
    );
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Salve o DXF como texto ASCII ou UTF-8.");
  }
  const lines = source.split(/\r\n|\n|\r/);
  while (lines.at(-1)?.trim() === "") lines.pop();
  if (!lines.length || lines.length % 2 !== 0)
    throw new Error("DXF inválido. Verifique os pares código/valor.");
  const groups: Group[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = lines[i].trim();
    if (!/^\d{1,4}$/.test(code))
      throw new Error(`Código DXF inválido na linha ${i + 1}.`);
    if (code !== "999")
      groups.push({ code: Number(code), value: lines[i + 1].trim() });
  }

  let section: string | null = null;
  let seenEntities = false;
  let seenEof = false;
  let version = "";
  let declaredUnit: number | null = null;
  const layers = new Map<string, boolean>();
  const segments: DxfDrawing["segments"] = [];
  const ignored = new Map<string, number>();
  const ignore = (kind: string) =>
    ignored.set(kind, (ignored.get(kind) ?? 0) + 1);

  for (let i = 0; i < groups.length; ) {
    const { code, value } = groups[i++];
    if (
      code === 0 &&
      value === "SECTION" &&
      !section &&
      groups[i]?.code === 2
    ) {
      section = groups[i++].value;
      if (section === "ENTITIES") seenEntities = true;
      continue;
    }
    if (code === 0 && value === "ENDSEC" && section) {
      section = null;
      continue;
    }
    if (code === 0 && value === "EOF" && !section && i === groups.length) {
      seenEof = true;
      break;
    }
    if (
      !section ||
      (code === 0 && ["SECTION", "ENDSEC", "EOF"].includes(value))
    )
      throw new Error("Estrutura de seções DXF inválida.");

    if (section === "HEADER" && code === 9) {
      if (value === "$ACADVER" && groups[i]?.code === 1)
        version = groups[i].value;
      if (value === "$INSUNITS" && groups[i]?.code === 70) {
        const unit = numeric(groups[i].value);
        if (!Number.isSafeInteger(unit) || unit < 0)
          throw new Error("$INSUNITS inválido no DXF.");
        declaredUnit = unit;
      }
    }

    if (code !== 0 || (section !== "TABLES" && section !== "ENTITIES"))
      continue;
    const start = i;
    while (i < groups.length && groups[i].code !== 0) i++;
    const data = groups.slice(start, i);
    if (section === "TABLES") {
      if (value === "LAYER") {
        const name = group(data, 2);
        if (name)
          layers.set(
            name,
            numeric(group(data, 62), 7) >= 0 &&
              !(numeric(group(data, 70), 0) & 1),
          );
      }
      continue;
    }

    if (numeric(group(data, 67), 0) === 1) {
      ignore(`${value} (espaço do papel)`);
      continue;
    }
    const layer = group(data, 8) || "0";
    const segment = (
      a: DxfDrawing["segments"][number]["a"],
      b: typeof a,
      edge: number,
    ) => {
      if (!point2.safeParse(a).success || !point2.safeParse(b).success) {
        ignore(`${value} (coordenadas inválidas)`);
        return;
      }
      layers.set(layer, layers.get(layer) ?? true);
      segments.push({ id: `${start}-${edge}`, layer, a, b });
      if (segments.length > 4096)
        throw new Error("O DXF excede o limite de 4.096 segmentos retos.");
    };

    if (value !== "LINE" && value !== "LWPOLYLINE") {
      ignore(value || "Entidade sem tipo");
    } else if (!standardExtrusion(data)) {
      ignore(`${value} (extrusão fora do plano XY)`);
    } else if (value === "LINE") {
      const z = numeric(group(data, 30), 0);
      if (!Number.isFinite(z) || z !== numeric(group(data, 31), 0)) {
        ignore("LINE (inclinação fora do plano XY)");
        continue;
      }
      segment(
        { u: numeric(group(data, 10)), v: numeric(group(data, 20)) },
        { u: numeric(group(data, 11)), v: numeric(group(data, 21)) },
        1,
      );
    } else {
      const vertices: { u: number; v: number; bulge: number }[] = [];
      for (const { code, value } of data) {
        const vertex = vertices.at(-1);
        if (code === 10) vertices.push({ u: numeric(value), v: NaN, bulge: 0 });
        if (code === 20 && vertex) vertex.v = numeric(value);
        if (code === 42 && vertex) vertex.bulge = numeric(value);
      }
      if (
        vertices.length < 2 ||
        numeric(group(data, 90), vertices.length) !== vertices.length ||
        vertices.some(
          ({ u, v, bulge }) =>
            !point2.safeParse({ u, v }).success || !Number.isFinite(bulge),
        )
      ) {
        ignore("LWPOLYLINE (vértices inválidos)");
        continue;
      }
      const closed = Boolean(numeric(group(data, 70), 0) & 1);
      for (let j = 0; j < vertices.length - (closed ? 0 : 1); j++) {
        const { u, v, bulge } = vertices[j];
        const next = vertices[(j + 1) % vertices.length];
        if (bulge !== 0) ignore("LWPOLYLINE (arco/bulge)");
        else segment({ u, v }, { u: next.u, v: next.v }, j + 1);
      }
    }
  }

  if (!seenEof || !seenEntities)
    throw new Error(
      "DXF incompleto. São necessárias a seção ENTITIES e a marca EOF.",
    );
  const supported = z.enum(versions).safeParse(version);
  if (!supported.success)
    throw new Error(
      `Versão DXF incompatível (${version || "sem $ACADVER"}). Exporte como AutoCAD 2000 a 2018.`,
    );
  const diagnostics = Array.from(ignored, ([kind, count]) => ({ kind, count }));
  if (!segments.length)
    throw new Error(
      `Nenhum segmento reto compatível. ${diagnostics.map(({ kind, count }) => `${kind}: ${count}`).join(", ")}`.trim(),
    );
  const usedLayers = new Set(segments.map(({ layer }) => layer));
  const drawing = drawingSchema.safeParse({
    sourceName,
    version: supported.data,
    declaredUnit,
    segments,
    ignored: diagnostics,
    layers: Array.from(layers, ([name, visible]) => ({ name, visible })).filter(
      ({ name }) => usedLayers.has(name),
    ),
  });
  if (!drawing.success)
    throw new Error(
      "O DXF excede o limite de camadas, diagnósticos ou tamanho dos nomes.",
    );
  return drawing.data;
}

export function transformDxfPoint(
  p: DxfReference["sourceOrigin"],
  ref: DxfReference,
) {
  const metres = dxfUnits[ref.unit].metres * ref.scale;
  const u = (p.u - ref.sourceOrigin.u) * metres;
  const v = (p.v - ref.sourceOrigin.v) * metres;
  const radians = (ref.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians)) < 1e-15 ? 0 : Math.cos(radians);
  const sin = Math.abs(Math.sin(radians)) < 1e-15 ? 0 : Math.sin(radians);
  return {
    u: ref.targetOrigin.u + u * cos - v * sin,
    v: ref.targetOrigin.v + u * sin + v * cos,
  };
}

export function visibleDxfSegments(ref: DxfReference) {
  if (!ref.visible) return [];
  const layers = new Set(
    ref.layers.filter(({ visible }) => visible).map(({ name }) => name),
  );
  return ref.segments
    .filter(({ layer }) => layers.has(layer))
    .map((segment) => ({
      ...segment,
      a: transformDxfPoint(segment.a, ref),
      b: transformDxfPoint(segment.b, ref),
    }));
}

export function dxfOverlay(refs: readonly DxfReference[], plane: WorkPlane) {
  return refs
    .filter(
      (ref) =>
        ref.plane.kind === plane.kind &&
        Math.abs(ref.plane.offset - plane.offset) < tolerance,
    )
    .flatMap((ref) =>
      visibleDxfSegments(ref).map((segment) => ({
        ...segment,
        referenceId: ref.id,
        label: `DXF · ${ref.sourceName} · ${segment.layer}`,
        snap: ref.snap,
        a: planePoint(segment.a.u, segment.a.v, plane),
        b: planePoint(segment.b.u, segment.b.v, plane),
      })),
    );
}

export function dxfReferenceErrors(
  ref: DxfReference,
  mode: "planar" | "spatial",
) {
  const layers = new Set(ref.layers.map(({ name }) => name));
  const errors: string[] = [];
  if (
    layers.size !== ref.layers.length ||
    new Set(ref.segments.map(({ id }) => id)).size !== ref.segments.length ||
    ref.segments.some(({ layer }) => !layers.has(layer))
  )
    errors.push(
      `A referência DXF ${ref.sourceName} contém camadas ou segmentos inconsistentes.`,
    );
  if (mode === "planar" && (ref.plane.kind !== "XZ" || ref.plane.offset !== 0))
    errors.push(
      `A referência DXF ${ref.sourceName} deve estar no plano XZ (Y = 0).`,
    );
  if (
    ref.segments.some(({ a, b }) =>
      [a, b].some((point) => {
        const { u, v } = transformDxfPoint(point, ref);
        return Math.max(Math.abs(u), Math.abs(v)) > 1e12;
      }),
    )
  )
    errors.push(
      `A transformação de ${ref.sourceName} excede o intervalo de coordenadas do DXF.`,
    );
  return errors;
}
