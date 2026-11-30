import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  declaredDxfUnit,
  dxfFileLimit,
  dxfReferenceErrors,
  dxfReferenceLimit,
  dxfReferenceSchema,
  dxfUnits,
  parseDxf,
  visibleDxfSegments,
  type DxfDrawing,
  type DxfReference,
  type DxfUnit,
} from "../domain/dxf";
import { planDxfConversion } from "../domain/dxfConversion";
import { planeCoordinates, type WorkPlane } from "../domain/geometry";
import { uid, type Project } from "../domain/model";
import {
  formatQuantity,
  formatUnitInput,
  parseUnitInput,
  parseUnitNumber,
} from "../units";
import { useUnits } from "./Units";

type Draft = {
  drawing: DxfDrawing;
  id: string;
  unit: DxfUnit | "";
  sourceU: string;
  sourceV: string;
  targetU: string;
  targetV: string;
  scale: string;
  angle: string;
  plane: WorkPlane;
  visible: boolean;
  snap: boolean;
};

type Props = {
  project: Project;
  plane: WorkPlane;
  defaultSection: string;
  edit: (change: (project: Project) => void) => string | null;
  onClose: () => void;
  onApply: (plane: WorkPlane, memberIds: string[]) => void;
};

const pageSize = 50;

export default function DxfReferenceDialog({
  project,
  plane,
  defaultSection,
  edit,
  onClose,
  onApply,
}: Props) {
  const { units } = useUnits();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [section, setSection] = useState(defaultSection);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<string[]>([]);
  const [page, setPage] = useState(0);

  useLayoutEffect(() => {
    dialog.current?.showModal();
    return () => {
      request.current++;
    };
  }, []);

  function load(drawing: DxfDrawing, existing?: DxfReference) {
    const { sourceName, version, declaredUnit, layers, segments, ignored } =
      drawing;
    const source = existing?.sourceOrigin ?? segments[0].a;
    setDraft({
      drawing: { sourceName, version, declaredUnit, layers, segments, ignored },
      id: existing?.id ?? uid(),
      unit: existing?.unit ?? declaredDxfUnit(drawing) ?? "",
      sourceU: String(source.u),
      sourceV: String(source.v),
      targetU: formatUnitInput(existing?.targetOrigin.u ?? 0, "length", units),
      targetV: formatUnitInput(existing?.targetOrigin.v ?? 0, "length", units),
      scale: String(existing?.scale ?? 1),
      angle: String(existing?.angle ?? 0),
      plane: existing?.plane ?? plane,
      visible: existing?.visible ?? true,
      snap: existing?.snap ?? true,
    });
    setSelected(new Set());
    setMeasure([]);
    setPage(0);
    setError("");
  }

  async function read(file: File) {
    const token = ++request.current;
    setLoading(true);
    setDraft(null);
    setError("");
    try {
      if (file.size > dxfFileLimit)
        throw new Error("O arquivo DXF excede o limite de 2 MiB.");
      const data = parseDxf(await file.arrayBuffer(), file.name);
      if (request.current === token) load(data);
    } catch (err) {
      if (request.current === token)
        setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request.current === token) setLoading(false);
    }
  }

  const saved = project.dxfReferences.find(({ id }) => id === draft?.id);
  const checked = useMemo(() => {
    if (!draft) return null;
    return dxfReferenceSchema.safeParse({
      ...draft.drawing,
      id: draft.id,
      unit: draft.unit,
      sourceOrigin: {
        u: parseUnitNumber(draft.sourceU),
        v: parseUnitNumber(draft.sourceV),
      },
      targetOrigin: {
        u: parseUnitInput(
          draft.targetU,
          "length",
          units,
          saved?.targetOrigin.u,
        ),
        v: parseUnitInput(
          draft.targetV,
          "length",
          units,
          saved?.targetOrigin.v,
        ),
      },
      scale: parseUnitNumber(draft.scale),
      angle: parseUnitNumber(draft.angle),
      plane: draft.plane,
      visible: draft.visible,
      snap: draft.snap,
    });
  }, [draft, units, saved]);
  const ref = checked?.data;
  const problem = useMemo(
    () => (ref ? dxfReferenceErrors(ref, project.mode)[0] : undefined),
    [ref, project.mode],
  );
  const segments = useMemo(
    () => (ref && !problem ? visibleDxfSegments(ref) : []),
    [ref, problem],
  );
  const plan = useMemo(
    () =>
      ref && selected.size && !problem
        ? planDxfConversion(project, ref, selected, section)
        : null,
    [project, ref, selected, section, problem],
  );
  const duplicates =
    plan?.rows.filter(({ kind }) => kind === "duplicate").length ?? 0;
  const rows = new Map(plan?.rows.map((row) => [row.id, row]));
  const newNodes = new Set(plan?.nodes.map(({ id }) => id));
  const nodeLabel = ({ id, name }: { id: string; name: string }) =>
    `${name} (${newNodes.has(id) ? "novo" : "existente"})`;
  const referenceLimit =
    !saved && project.dxfReferences.length >= dxfReferenceLimit;

  function change(patch: Partial<Draft>) {
    setDraft((current) => (current ? { ...current, ...patch } : null));
    setError("");
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function apply(convert: boolean) {
    if (
      !ref ||
      problem ||
      referenceLimit ||
      (convert && (!plan?.members.length || plan.limitExceeded))
    )
      return;
    const failure = edit((model) => {
      const index = model.dxfReferences.findIndex(({ id }) => id === ref.id);
      if (index === -1) model.dxfReferences.push(ref);
      else model.dxfReferences[index] = ref;
      if (convert && plan) {
        model.nodes.push(...plan.nodes);
        model.members.push(...plan.members);
      }
    });
    if (failure) setError(failure);
    else
      onApply(
        ref.plane,
        convert && plan ? plan.members.map(({ id }) => id) : [],
      );
  }

  function remove() {
    const failure = edit((model) => {
      model.dxfReferences = model.dxfReferences.filter(
        ({ id }) => id !== saved?.id,
      );
    });
    if (failure) setError(failure);
    else onClose();
  }

  const activeLayer = (name: string, visible: boolean) => {
    if (!draft) return;
    change({
      drawing: {
        ...draft.drawing,
        layers: draft.drawing.layers.map((layer) =>
          layer.name === name ? { ...layer, visible } : layer,
        ),
      },
    });
    if (!visible) {
      const hidden = new Set(
        draft.drawing.segments
          .filter((s) => s.layer === name)
          .map(({ id }) => id),
      );
      setSelected(
        (current) => new Set([...current].filter((id) => !hidden.has(id))),
      );
    }
    setPage(0);
  };

  const guides = draft
    ? project.guides[planeCoordinates[draft.plane.kind][2]]
    : [];
  const axis = draft ? planeCoordinates[draft.plane.kind] : planeCoordinates.XZ;
  const endpoint = (id: string | undefined) => {
    const segment = segments.find(
      (s) => id === s.id + "/i" || id === s.id + "/j",
    );
    return id?.endsWith("/i") ? segment?.a : segment?.b;
  };
  const a = endpoint(measure[0]);
  const b = endpoint(measure[1]);
  // Fit the source and destination origins alongside the reference in the preview.
  let minU = ref?.targetOrigin.u ?? 0;
  let maxU = minU;
  let minV = ref?.targetOrigin.v ?? 0;
  let maxV = minV;
  for (const segment of segments) {
    minU = Math.min(minU, segment.a.u, segment.b.u);
    maxU = Math.max(maxU, segment.a.u, segment.b.u);
    minV = Math.min(minV, segment.a.v, segment.b.v);
    maxV = Math.max(maxV, segment.a.v, segment.b.v);
  }
  const scale = 1 / Math.max((maxU - minU) / 448, (maxV - minV) / 198, 1e-12);
  const x = (u: number) => 240 + (u - (maxU + minU) / 2) * scale;
  const y = (v: number) => 115 - (v - (maxV + minV) / 2) * scale;
  const length = (m: number) =>
    `${formatQuantity(m, "length", units)} ${units.length}`;
  const coords = (point: { u: number; v: number }) =>
    `(${formatQuantity(point.u, "length", units)}; ${formatQuantity(point.v, "length", units)})`;

  return (
    <dialog
      ref={dialog}
      className="dialog dxf-dialog"
      aria-labelledby="dxf-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2 id="dxf-title">Referência DXF</h2>
      <div className="dxf-fields">
        {project.dxfReferences.length > 0 && (
          <label>
            Referência no projeto
            <select
              value={saved?.id ?? ""}
              disabled={loading}
              onChange={(e) => {
                const existing = project.dxfReferences.find(
                  ({ id }) => id === e.target.value,
                );
                if (existing) load(existing, existing);
                else {
                  setDraft(null);
                  setError("");
                }
              }}
            >
              <option value="">Nova referência</option>
              {project.dxfReferences.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.sourceName} · {item.plane.kind} (
                  {length(item.plane.offset)})
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Arquivo DXF
          <input
            type="file"
            accept=".dxf"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void read(file);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      {loading && <p role="status">Lendo arquivo DXF…</p>}
      {error && <p role="alert">{error}</p>}
      {draft && (
        <>
          <p>
            {draft.drawing.sourceName} · {draft.drawing.version} ·{" "}
            {draft.drawing.segments.length} segmentos retos
          </p>
          {draft.drawing.ignored.length > 0 && (
            <details open>
              <summary>Entidades e trechos ignorados</summary>
              <ul>
                {draft.drawing.ignored.map(({ kind, count }) => (
                  <li key={kind}>
                    {kind} · {count}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="dxf-fields">
            <label>
              Unidade do desenho
              <select
                value={draft.unit}
                onChange={(e) =>
                  change({ unit: e.target.value as Draft["unit"] })
                }
              >
                <option value="">Escolha a unidade</option>
                {Object.keys(dxfUnits).map((unit) => (
                  <option key={unit}>{unit}</option>
                ))}
              </select>
            </label>
            <label>
              Plano de destino
              <select
                value={draft.plane.kind}
                disabled={project.mode === "planar"}
                onChange={(e) => {
                  const kind = e.target.value as WorkPlane["kind"];
                  change({
                    plane: {
                      kind,
                      offset:
                        project.guides[planeCoordinates[kind][2]][0].position,
                    },
                  });
                }}
              >
                {["XY", "XZ", "YZ"].map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
            </label>
            {project.mode === "spatial" && (
              <label>
                {draft.plane.kind === "XY" ? "Pavimento" : "Guia do plano"}
                <select
                  value={draft.plane.offset}
                  onChange={(e) =>
                    change({
                      plane: { ...draft.plane, offset: Number(e.target.value) },
                    })
                  }
                >
                  {!guides.some((g) => g.position === draft.plane.offset) && (
                    <option value={draft.plane.offset}>
                      {length(draft.plane.offset)} · sem guia
                    </option>
                  )}
                  {guides.map((g) => (
                    <option value={g.position} key={g.id}>
                      {g.name} · {length(g.position)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(
              [
                [
                  "sourceU",
                  `Origem DXF X (${draft.unit || "unidade do desenho"})`,
                ],
                [
                  "sourceV",
                  `Origem DXF Y (${draft.unit || "unidade do desenho"})`,
                ],
                [
                  "targetU",
                  `Origem no projeto ${axis[0].toUpperCase()} (${units.length})`,
                ],
                [
                  "targetV",
                  `Origem no projeto ${axis[1].toUpperCase()} (${units.length})`,
                ],
                ["scale", "Fator de escala"],
                ["angle", "Rotação (°)"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  inputMode="decimal"
                  value={draft[key]}
                  onChange={(e) => change({ [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          {!draft.unit && (
            <p role="status">
              {draft.drawing.declaredUnit
                ? `$INSUNITS ${draft.drawing.declaredUnit} sem suporte.`
                : "O DXF não declara uma unidade."}{" "}
              Escolha a unidade do desenho.
            </p>
          )}
          {draft.unit && !ref && (
            <p role="alert">
              Confira as origens, a escala positiva e a rotação entre −360° e
              360°.
            </p>
          )}
          {problem && <p role="alert">{problem}</p>}
          {referenceLimit && (
            <p role="alert">
              O projeto já contém {dxfReferenceLimit} referências DXF.
            </p>
          )}
          <fieldset className="dxf-layers">
            <legend>Camadas e captura</legend>
            <label>
              <input
                type="checkbox"
                checked={draft.visible}
                onChange={(e) => change({ visible: e.target.checked })}
              />{" "}
              Mostrar referência
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.snap}
                onChange={(e) => change({ snap: e.target.checked })}
              />{" "}
              Capturar extremidades e pontos médios
            </label>
            {draft.drawing.layers.map(({ name, visible }) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => activeLayer(name, e.target.checked)}
                />{" "}
                {name}
              </label>
            ))}
          </fieldset>
          {ref && !problem && (
            <>
              <div className="dxf-controls">
                <label>
                  <input
                    type="checkbox"
                    checked={measuring}
                    onChange={(e) => setMeasuring(e.target.checked)}
                  />{" "}
                  Medir entre pontos
                </label>
                <button
                  type="button"
                  disabled={!segments.length}
                  onClick={() =>
                    setSelected(new Set(segments.map(({ id }) => id)))
                  }
                >
                  Selecionar segmentos visíveis
                </button>
                <button
                  type="button"
                  disabled={!selected.size}
                  onClick={() => setSelected(new Set())}
                >
                  Limpar seleção
                </button>
              </div>
              {measuring && (
                <div className="dxf-fields">
                  {[0, 1].map((index) => (
                    <label key={index}>
                      Ponto de medição {index + 1}
                      <select
                        value={endpoint(measure[index]) ? measure[index] : ""}
                        onChange={(e) =>
                          setMeasure((current) =>
                            index === 0
                              ? [e.target.value, current[1]]
                              : [current[0], e.target.value],
                          )
                        }
                      >
                        <option value="">Escolha uma extremidade</option>
                        {segments.flatMap((s) =>
                          (["i", "j"] as const).map((end) => (
                            <option key={s.id + end} value={s.id + "/" + end}>
                              {s.layer} · {s.id} · {end}{" "}
                              {coords(end === "i" ? s.a : s.b)}
                            </option>
                          )),
                        )}
                      </select>
                    </label>
                  ))}
                  {a && b && (
                    <output aria-label="Distância medida">
                      {length(Math.hypot(a.u - b.u, a.v - b.v))}
                    </output>
                  )}
                </div>
              )}
              {segments.length > 0 ? (
                <svg
                  className="dxf-preview"
                  viewBox="0 0 480 230"
                  aria-label={`Prévia DXF no plano ${ref.plane.kind}`}
                >
                  <path
                    className="dxf-origin"
                    d={`M 0 ${y(ref.targetOrigin.v)} H 480 M ${x(ref.targetOrigin.u)} 0 V 230`}
                  />
                  {segments.map((s) => (
                    <line
                      key={s.id}
                      x1={x(s.a.u)}
                      y1={y(s.a.v)}
                      x2={x(s.b.u)}
                      y2={y(s.b.v)}
                      className={selected.has(s.id) ? "dxf-selected" : ""}
                      onClick={(e) => {
                        if (!measuring) {
                          toggle(s.id);
                          return;
                        }
                        const rect =
                          e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                        if (!rect) return;
                        const svg = e.currentTarget.ownerSVGElement!;
                        const inverse = svg.getScreenCTM()?.inverse();
                        if (!inverse) return;
                        const p = new DOMPoint(
                          e.clientX,
                          e.clientY,
                        ).matrixTransform(inverse);
                        const fromI = Math.hypot(
                          p.x - x(s.a.u),
                          p.y - y(s.a.v),
                        );
                        const fromJ = Math.hypot(
                          p.x - x(s.b.u),
                          p.y - y(s.b.v),
                        );
                        const point = s.id + (fromI <= fromJ ? "/i" : "/j");
                        setMeasure((current) =>
                          current[0] && !current[1]
                            ? [current[0], point]
                            : [point],
                        );
                      }}
                    >
                      <title>
                        {s.layer} · {s.id}
                      </title>
                    </line>
                  ))}
                  {measuring && a && <circle cx={x(a.u)} cy={y(a.v)} r="4" />}
                  {measuring && b && <circle cx={x(b.u)} cy={y(b.v)} r="4" />}
                </svg>
              ) : (
                <p>Nenhum segmento visível.</p>
              )}
              {segments.length > 0 && (
                <>
                  <div className="dxf-segments">
                    <table>
                      <thead>
                        <tr>
                          <th>Segmento</th>
                          <th>i → j ({units.length})</th>
                          <th>Conversão</th>
                        </tr>
                      </thead>
                      <tbody>
                        {segments
                          .slice(page * pageSize, (page + 1) * pageSize)
                          .map((s) => {
                            const row = rows.get(s.id);
                            return (
                              <tr key={s.id}>
                                <td>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={selected.has(s.id)}
                                      onChange={() => toggle(s.id)}
                                    />{" "}
                                    {s.layer} · {s.id}
                                  </label>
                                </td>
                                <td>
                                  {coords(s.a)} → {coords(s.b)} ·{" "}
                                  {length(
                                    Math.hypot(s.a.u - s.b.u, s.a.v - s.b.v),
                                  )}
                                </td>
                                <td>
                                  {row?.kind === "duplicate"
                                    ? `Coincide com ${row.member.name}`
                                    : row?.kind === "short"
                                      ? "Comprimento abaixo da tolerância"
                                      : row?.kind === "create"
                                        ? `${row.member.name} · ${nodeLabel(row.i)} → ${nodeLabel(row.j)}`
                                        : "—"}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                  {segments.length > pageSize && (
                    <div className="dxf-controls">
                      <button
                        disabled={!page}
                        onClick={() => setPage(page - 1)}
                      >
                        Anterior
                      </button>
                      <span>
                        Página {page + 1} de{" "}
                        {Math.ceil(segments.length / pageSize)}
                      </span>
                      <button
                        disabled={(page + 1) * pageSize >= segments.length}
                        onClick={() => setPage(page + 1)}
                      >
                        Seguinte
                      </button>
                    </div>
                  )}
                  <label>
                    Seção das barras
                    <select
                      value={section}
                      onChange={(e) => setSection(e.target.value)}
                    >
                      {project.sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {plan && (
                    <p role="status">
                      {plan.nodes.length}{" "}
                      {plan.nodes.length === 1 ? "nó novo" : "nós novos"} ·{" "}
                      {plan.reused}{" "}
                      {plan.reused === 1
                        ? "nó reutilizado"
                        : "nós reutilizados"}{" "}
                      · {plan.members.length}{" "}
                      {plan.members.length === 1
                        ? "barra nova"
                        : "barras novas"}{" "}
                      · {duplicates}{" "}
                      {duplicates === 1
                        ? "barra coincidente"
                        : "barras coincidentes"}
                    </p>
                  )}
                  {plan?.limitExceeded && (
                    <p role="alert">
                      A conversão excederia o limite de nós ou barras do
                      projeto.
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      <div className="modal-actions">
        {saved && (
          <button onClick={remove} disabled={loading}>
            Remover referência
          </button>
        )}
        <button onClick={onClose}>Cancelar</button>
        <button
          onClick={() => apply(false)}
          disabled={loading || !ref || !!problem || referenceLimit}
        >
          Aplicar referência
        </button>
        <button
          className="primary"
          onClick={() => apply(true)}
          disabled={
            loading ||
            !plan?.members.length ||
            plan.limitExceeded ||
            referenceLimit
          }
        >
          Converter selecionados
        </button>
      </div>
    </dialog>
  );
}
