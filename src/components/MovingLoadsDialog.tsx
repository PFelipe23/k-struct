import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  movingDirections,
  movingModelError,
  movingReactions,
  movingSections,
  validateMovingOptions,
  type MovingDirection,
  type MovingOptions,
  type MovingProbe,
  type PassingSide,
  type RouteMember,
} from "../domain/movingLoads";
import type { Project } from "../domain/model";
import { hasSupport } from "../domain/supports";
import { desktop, exportFile } from "../solver/desktop";
import type { MovingResult } from "../solver/movingLoads";
import {
  formatQuantity,
  formatUnitInput,
  formatUnitValue,
  parseUnitInput,
  parseUnitNumber,
} from "../units";
import { useUnits } from "./Units";

const labels: Record<string, string> = {
  n: "N",
  v: "V",
  m: "M",
  vy: "Vy",
  vz: "Vz",
  fx: "RX",
  fy: "RY",
  fz: "RZ",
  mx: "Mx",
  my: "My",
  mz: "Mz",
};
const passage: Record<PassingSide, string> = {
  exact: "Na posição",
  before: "Limite anterior",
  after: "Limite posterior",
};

function InfluenceChart({ result }: { result: MovingResult }) {
  const { units } = useUnits();
  const length = result.route.length;
  const values = result.line.flatMap(({ before, value, after }) => [
    before,
    value,
    after,
  ]);
  const top = Math.max(0, ...values),
    bottom = Math.min(0, ...values);
  const x = (s: number) => 64 + (625 * s) / length;
  const y = (value: number) =>
    top === bottom ? 88 : 143 - (121 * (value - bottom)) / (top - bottom);
  const polyline = result.line
    .flatMap(({ s, before, after }) => [
      `${x(s)},${y(before)}`,
      `${x(s)},${y(after)}`,
    ])
    .join(" ");
  const ordinate = (value: number) =>
    result.options.probe.component.startsWith("m")
      ? formatQuantity(value, "length", units)
      : formatUnitValue(value);
  return (
    <svg
      viewBox="0 0 705 172"
      role="img"
      aria-label="Gráfico da linha de influência"
      className="influence-chart"
    >
      <path d={`M 64 17 V 143 H 690 M 64 ${y(0)} H 690`} />
      <text x="60" y="22" textAnchor="end">
        {ordinate(top)}
      </text>
      {bottom < top && (
        <text x="60" y="143" textAnchor="end">
          {ordinate(bottom)}
        </text>
      )}
      <text x="64" y="163">
        0
      </text>
      <text x="690" y="163" textAnchor="end">
        {formatQuantity(length, "length", units)} {units.length}
      </text>
      <polyline points={polyline} />
      {result.line.map(({ s, value }) => (
        <circle key={s} cx={x(s)} cy={y(value)} r="2" />
      ))}
    </svg>
  );
}

type Bound = "minimum" | "maximum";
const sameInputs = (a: MovingOptions, b: MovingOptions) => {
  const signature = (options: MovingOptions) =>
    JSON.stringify(options, (_, value) =>
      typeof value === "number" ? Number(value.toPrecision(13)) : value,
    );
  return signature(a) === signature(b);
};

export function MovingLoadsDialog({
  project,
  initial,
  initialBound,
  result,
  running,
  cancelling,
  progress,
  failure,
  onRun,
  onCancel,
  onClose,
  onPreview,
}: {
  project: Project;
  initial: MovingOptions | null;
  initialBound: Bound;
  result: MovingResult | null;
  running: boolean;
  cancelling: boolean;
  progress: string;
  failure: string;
  onRun: (options: MovingOptions) => void;
  onCancel: () => void;
  onClose: () => void;
  onPreview: (bound: Bound) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const { units } = useUnits();
  const [route, setRoute] = useState<RouteMember[]>(
    () =>
      initial?.route ??
      (project.members[0]
        ? [{ memberId: project.members[0].id, forward: true }]
        : []),
  );
  const [axles, setAxles] = useState(() =>
    (
      initial?.axles ?? [
        { offset: 0, force: 60_000 },
        { offset: 2, force: 40_000 },
      ]
    ).map((item) => ({
      offset: formatUnitInput(item.offset, "length", units),
      force: formatUnitInput(item.force, "force", units),
    })),
  );
  const [direction, setDirection] = useState<MovingDirection>(
    initial?.direction ?? "-Z",
  );
  const [step, setStep] = useState(() =>
    formatUnitInput(initial?.step ?? 1, "length", units),
  );
  const [probe, setProbe] = useState<MovingProbe>(
    initial?.probe ?? {
      kind: "section",
      memberId: project.members[0]?.id ?? "",
      t: 0.5,
      side: "left",
      component: project.mode === "planar" ? "m" : "my",
    },
  );
  const [section, setSection] = useState(
    probe.kind === "section" ? formatUnitValue(probe.t) : "0,5",
  );
  const [error, setError] = useState("");
  const [bound, setBound] = useState(initialBound);
  const supports = project.nodes.filter(hasSupport);
  const modelIssue = movingModelError(project);
  const formMembers = project.members.map(({ id, name }) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));
  const setMember = (i: number, changes: Partial<RouteMember>) =>
    setRoute((rows) =>
      rows.map((row, j) => (j === i ? { ...row, ...changes } : row)),
    );
  const setAxle = (i: number, key: "force" | "offset", value: string) =>
    setAxles((rows) =>
      rows.map((row, j) => (i === j ? { ...row, [key]: value } : row)),
    );
  const removeAxle = (index: number) => {
    const next = axles.filter((_, i) => i !== index);
    const datum =
      index === 0
        ? parseUnitInput(next[0]?.offset ?? "", "length", units)
        : null;
    setAxles(
      datum === null
        ? next
        : next.map((axle, i) => {
            const offset = parseUnitInput(axle.offset, "length", units);
            return i === 0 || offset === null
              ? axle
              : {
                  ...axle,
                  offset: formatUnitInput(offset - datum, "length", units),
                };
          }),
    );
  };

  let options: MovingOptions | null = null;
  let formIssue = "";
  try {
    const candidate: MovingOptions = {
      route,
      direction,
      step: parseUnitInput(step, "length", units) ?? NaN,
      axles: axles.map((row, i) => ({
        offset: i ? (parseUnitInput(row.offset, "length", units) ?? NaN) : 0,
        force: parseUnitInput(row.force, "force", units) ?? NaN,
      })),
      probe:
        probe.kind === "section"
          ? { ...probe, t: parseUnitNumber(section) ?? NaN }
          : probe,
    };
    validateMovingOptions(project, candidate);
    options = candidate;
  } catch (e) {
    formIssue = e instanceof Error ? e.message : String(e);
  }
  const shown =
    result && options && sameInputs(result.options, options) ? result : null;
  const extreme = shown?.[bound];
  const isMoment = shown?.options.probe.component.startsWith("m");
  const quantity = isMoment ? "moment" : "force";
  const distance = (value: number) => formatQuantity(value, "length", units);
  const influence = (value: number) =>
    isMoment ? distance(value) : formatUnitValue(value);
  const nodeNames = new Map(project.nodes.map(({ id, name }) => [id, name]));

  return (
    <dialog
      ref={dialog}
      className="modal launch-modal moving-dialog"
      aria-labelledby="moving-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!running) onClose();
      }}
    >
      <button
        className="modal-close"
        type="button"
        aria-label="Fechar cargas móveis"
        disabled={running}
        onClick={onClose}
      >
        <X />
      </button>
      <h2 id="moving-title">Cargas móveis</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (options) {
            setError("");
            onRun(options);
          }
        }}
      >
        <fieldset
          disabled={running || !project.members.length || Boolean(modelIssue)}
          className="moving-fields"
        >
          <legend>Rota contínua</legend>
          {route.map((row, i) => (
            <div className="moving-row" key={i}>
              <label>
                Barra {i + 1}
                <select
                  value={row.memberId}
                  onChange={(event) =>
                    setMember(i, { memberId: event.target.value })
                  }
                >
                  {formMembers}
                </select>
              </label>
              <label>
                Sentido {i + 1}
                <select
                  value={row.forward ? "i-j" : "j-i"}
                  onChange={(event) =>
                    setMember(i, { forward: event.target.value === "i-j" })
                  }
                >
                  <option value="i-j">i → j</option>
                  <option value="j-i">j → i</option>
                </select>
              </label>
              <button
                type="button"
                aria-label={`Remover barra ${i + 1} da rota`}
                onClick={() => setRoute(route.filter((_, j) => i !== j))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={route.length >= Math.min(40, project.members.length)}
            onClick={() => {
              const member = project.members.find(
                ({ id }) => !route.some(({ memberId }) => memberId === id),
              );
              if (!member) return;
              const previous = route.at(-1);
              const last = project.members.find(
                ({ id }) => id === previous?.memberId,
              );
              const exit = previous?.forward ? last?.end : last?.start;
              const next =
                project.members.find(
                  (m) =>
                    !route.some(({ memberId }) => memberId === m.id) &&
                    (m.start === exit || m.end === exit),
                ) ?? member;
              setRoute([
                ...route,
                { memberId: next.id, forward: next.end !== exit },
              ]);
            }}
          >
            Adicionar barra à rota
          </button>
        </fieldset>
        <fieldset disabled={running} className="moving-fields">
          <legend>Veículo</legend>
          <label>
            Direção global
            <select
              value={direction}
              onChange={(event) =>
                setDirection(event.target.value as MovingDirection)
              }
            >
              {movingDirections
                .filter((d) => project.mode === "spatial" || !d.endsWith("Y"))
                .map((d) => (
                  <option key={d}>{d}</option>
                ))}
            </select>
          </label>
          {axles.map((axle, i) => (
            <div className="moving-row" key={i}>
              <label>
                Força do eixo {i + 1} ({units.force})
                <input
                  inputMode="decimal"
                  required
                  value={axle.force}
                  onChange={(event) => setAxle(i, "force", event.target.value)}
                />
              </label>
              <label>
                Distância do eixo {i + 1} ao primeiro ({units.length})
                <input
                  inputMode="decimal"
                  required
                  readOnly={i === 0}
                  value={i ? axle.offset : "0"}
                  onChange={(event) => setAxle(i, "offset", event.target.value)}
                />
              </label>
              <button
                type="button"
                aria-label={`Remover eixo ${i + 1}`}
                disabled={axles.length <= 1}
                onClick={() => removeAxle(i)}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={axles.length >= 12}
            onClick={() => setAxles([...axles, { force: "", offset: "" }])}
          >
            Adicionar eixo
          </button>
        </fieldset>
        <fieldset disabled={running} className="moving-fields">
          <legend>Resposta consultada</legend>
          <div className="moving-row">
            <label>
              Tipo de resposta
              <select
                value={probe.kind}
                onChange={(event) => {
                  setProbe(
                    event.target.value === "reaction"
                      ? {
                          kind: "reaction",
                          nodeId: supports[0]?.id ?? "",
                          component: "fz",
                        }
                      : {
                          kind: "section",
                          memberId: project.members[0]?.id ?? "",
                          t: 0.5,
                          side: "left",
                          component: project.mode === "planar" ? "m" : "my",
                        },
                  );
                }}
              >
                <option value="section">Esforço em seção</option>
                <option value="reaction" disabled={!supports.length}>
                  Reação no apoio
                </option>
              </select>
            </label>
            {probe.kind === "section" ? (
              <label>
                Barra da seção
                <select
                  value={probe.memberId}
                  onChange={(event) =>
                    setProbe({ ...probe, memberId: event.target.value })
                  }
                >
                  {formMembers}
                </select>
              </label>
            ) : (
              <label>
                Apoio
                <select
                  value={probe.nodeId}
                  onChange={(event) =>
                    setProbe({ ...probe, nodeId: event.target.value })
                  }
                >
                  {supports.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Componente
              <select
                value={probe.component}
                onChange={(event) =>
                  setProbe({
                    ...probe,
                    component: event.target.value,
                  } as MovingProbe)
                }
              >
                {(probe.kind === "section"
                  ? movingSections[project.mode]
                  : movingReactions[project.mode]
                ).map((key) => (
                  <option value={key} key={key}>
                    {labels[key]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="moving-row">
            {probe.kind === "section" && (
              <>
                <label>
                  Posição da seção x/L
                  <input
                    required
                    inputMode="decimal"
                    value={section}
                    onChange={(event) => setSection(event.target.value)}
                  />
                </label>
                <label>
                  Lado da seção
                  <select
                    value={probe.side}
                    onChange={(event) =>
                      setProbe({
                        ...probe,
                        side: event.target.value as "left" | "right",
                      })
                    }
                  >
                    <option value="left">Lado i</option>
                    <option value="right">Lado j</option>
                  </select>
                </label>
              </>
            )}
            <label>
              Passo de varredura ({units.length})
              <input
                required
                inputMode="decimal"
                value={step}
                onChange={(event) => setStep(event.target.value)}
              />
            </label>
          </div>
        </fieldset>
        {(modelIssue || formIssue) && (
          <p className="solver-error">{modelIssue || formIssue}</p>
        )}
        {!desktop() && (
          <p>Execute o KStruct desktop para calcular as ordenadas no OOFEM.</p>
        )}
        <div className="modal-actions">
          {running ? (
            <button
              type="button"
              key="cancel"
              onClick={onCancel}
              disabled={cancelling}
            >
              Cancelar varredura
            </button>
          ) : (
            <button type="submit" key="run" disabled={!options || !desktop()}>
              Calcular cargas móveis
            </button>
          )}
        </div>
      </form>
      {running && <p role="status">{progress}</p>}
      {(failure || error) && (
        <p role="alert" className="solver-error">
          {failure || error}
        </p>
      )}
      {shown && extreme && (
        <>
          <h3>
            Linha de influência ({isMoment ? units.length : "adimensional"})
          </h3>
          <InfluenceChart result={shown} />
          <details>
            <summary>Ordenadas e limites laterais</summary>
            <div className="moving-table">
              <table aria-label="Ordenadas da linha de influência">
                <thead>
                  <tr>
                    <th>Abscissa ({units.length})</th>
                    <th>Antes</th>
                    <th>Na posição</th>
                    <th>Depois</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.line.map(({ s, before, value, after }) => (
                    <tr key={s}>
                      <td>{distance(s)}</td>
                      <td>{influence(before)}</td>
                      <td>{influence(value)}</td>
                      <td>{influence(after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <h3>Envelope do veículo</h3>
          <p>
            {shown.line.length} ordenadas calculadas · {shown.candidateCount}{" "}
            posições de varredura. O envelope interpola entre as ordenadas. O
            OOFEM confirma as duas posições governantes da varredura.
          </p>
          <div className="moving-table">
            <table aria-label="Extremos do veículo">
              <thead>
                <tr>
                  <th>Extremo</th>
                  <th>Primeiro eixo ({units.length})</th>
                  <th>Passagem</th>
                  <th>Varredura ({units[quantity]})</th>
                  <th>Confirmação ({units[quantity]})</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["minimum", "Mínimo"],
                    ["maximum", "Máximo"],
                  ] as const
                ).map(([key, label]) => {
                  const item = shown[key];
                  return (
                    <tr key={key}>
                      <th>
                        <button
                          type="button"
                          aria-pressed={bound === key}
                          onClick={() => setBound(key)}
                        >
                          {label}
                        </button>
                      </th>
                      <td>{distance(item.position)}</td>
                      <td>{passage[item.side]}</td>
                      <td>{formatQuantity(item.estimate, quantity, units)}</td>
                      <td>{formatQuantity(item.value, quantity, units)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p>
            Estado selecionado · {bound === "maximum" ? "Máximo" : "Mínimo"}
          </p>
          <div className="moving-table">
            <table aria-label="Posições simultâneas dos eixos">
              <thead>
                <tr>
                  <th>Eixo</th>
                  <th>Abscissa ({units.length})</th>
                  <th>Força ({units.force})</th>
                  <th>Posição no modelo</th>
                </tr>
              </thead>
              <tbody>
                {shown.options.axles.map(({ offset, force }, i) => {
                  const item = extreme.axles.find(
                    ({ number }) => number === i + 1,
                  );
                  return (
                    <tr key={i}>
                      <th>{i + 1}</th>
                      <td>{distance(extreme.position - offset)}</td>
                      <td>{formatQuantity(force, "force", units)}</td>
                      <td>
                        {item?.nodeId
                          ? nodeNames.get(item.nodeId)
                          : item
                            ? project.members.find(
                                ({ id }) => id === item.memberId,
                              )?.name
                            : "Fora da rota"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details>
            <summary>Reações simultâneas no estado selecionado</summary>
            <div className="moving-table">
              <table aria-label="Reações simultâneas">
                <thead>
                  <tr>
                    <th>Apoio</th>
                    {movingReactions[project.mode].map((key) => (
                      <th key={key}>
                        {labels[key]} (
                        {units[key.startsWith("m") ? "moment" : "force"]})
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {extreme.structure.reactions.map((row) => (
                    <tr key={row.nodeId}>
                      <th>{nodeNames.get(row.nodeId)}</th>
                      {movingReactions[project.mode].map((key) => (
                        <td key={key}>
                          {formatQuantity(
                            row[key],
                            key.startsWith("m") ? "moment" : "force",
                            units,
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <div className="modal-actions">
            <button
              type="button"
              onClick={() =>
                void exportFile(
                  "cargas-moveis.json",
                  JSON.stringify(
                    {
                      projectId: project.id,
                      units: "N-m-kg-s",
                      ...shown,
                    },
                    null,
                    2,
                  ),
                  "application/json",
                ).catch((e) => setError(String(e)))
              }
            >
              Exportar resultados
            </button>
            <button type="button" onClick={() => onPreview(bound)}>
              Ver veículo no modelo
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
