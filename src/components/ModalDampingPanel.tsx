import { useState } from "react";
import { uid, type ModalCase, type ModalDamping } from "../domain/model";
import {
  calibrateRayleigh,
  isCurrentDampingApplication,
  missingDampingModes,
  rayleighRatio,
  rayleighUsage,
  type RayleighCalibration,
} from "../solver/modalDamping";
import type { ModalResult } from "../solver/modalResult";
import { formatUnitValue as format, parseUnitNumber } from "../units";

type PointInput = { frequency: string; percent: string };
type FrequencyUnit = "rad/s" | "Hz";
type RayleighDefinition = Extract<ModalDamping, { kind: "rayleigh" }>;
type RayleighPoint = RayleighDefinition["points"][number];
const factor = 2 * Math.PI;
const percent = (ratio: number) => format(ratio * 100);
const dampingName = { direct: "Por modo", rayleigh: "Rayleigh" };

function frequencyToOmega(
  text: string,
  unit: FrequencyUnit,
  original?: number,
) {
  const value = parseUnitNumber(text);
  if (value === null) return NaN;
  if (unit === "rad/s") return value;
  return original !== undefined && value === original / factor
    ? original
    : value * factor;
}

function percentToRatio(value: number, original?: number) {
  return original !== undefined && value === original * 100
    ? original
    : value / 100;
}

function readPoints(
  [first, second]: [PointInput, PointInput],
  unit: FrequencyUnit,
  original?: RayleighDefinition,
): RayleighDefinition["points"] {
  function read({ frequency, percent }: PointInput, point?: RayleighPoint) {
    return {
      omega: frequencyToOmega(frequency, unit, point?.omega),
      ratio: percentToRatio(parseUnitNumber(percent) ?? NaN, point?.ratio),
    };
  }
  return [read(first, original?.points[0]), read(second, original?.points[1])];
}

function RayleighCurve({
  calibration,
  interval,
  unit,
}: {
  calibration: RayleighCalibration;
  interval: readonly [number, number];
  unit: FrequencyUnit;
}) {
  const [start, end] = interval;
  const samples = Array.from({ length: 101 }, (_, i) => {
    const omega = start + (end - start) * (i / 100);
    return [omega, rayleighRatio(calibration, omega)] as const;
  });
  const ratios = samples.map(([, ratio]) => ratio);
  const min = Math.min(0, ...ratios);
  const max = Math.max(0, ...ratios);
  const magnitude = Math.max(Math.abs(min), max) || 0.01;
  const bottom = min / magnitude;
  const top = max / magnitude || (min === 0 ? 1 : 0);
  const x = (omega: number) => 108 + 454 * ((omega - start) / (end - start));
  const y = (ratio: number) =>
    143 - 117 * ((ratio / magnitude - bottom) / (top - bottom));
  const [low, high] = calibration.interval;
  return (
    <svg
      className="rayleigh-curve"
      viewBox="0 0 620 196"
      role="img"
      aria-label={`Curva de Rayleigh, ζ em porcentagem por frequência em ${unit}. A faixa sombreada é o intervalo calibrado.`}
    >
      <rect
        className="rayleigh-band"
        x={x(low)}
        y={26}
        width={x(high) - x(low)}
        height={117}
      />
      <path
        className="rayleigh-axis"
        d={`M 108 26 V 143 H 562 M 108 ${y(0)} H 562`}
      />
      <polyline
        className="rayleigh-line"
        points={samples
          .map(([omega, ratio]) => `${x(omega)},${y(ratio)}`)
          .join(" ")}
      />
      {[low, high].map((omega) => (
        <circle
          key={omega}
          className="rayleigh-point"
          cx={x(omega)}
          cy={y(rayleighRatio(calibration, omega))}
          r="4"
        />
      ))}
      <text x="12" y="18">
        ζ (%)
      </text>
      <text x="101" y="30" textAnchor="end">
        {percent(top * magnitude)}
      </text>
      <text x="101" y="148" textAnchor="end">
        {percent(min)}
      </text>
      <text x="108" y="163">
        {format(unit === "Hz" ? start / factor : start)}
      </text>
      <text x="562" y="163" textAnchor="end">
        {format(unit === "Hz" ? end / factor : end)}
      </text>
      <text x="335" y="184" textAnchor="middle">
        Frequência ({unit})
      </text>
    </svg>
  );
}

function dampingWithoutRevision(definition: ModalDamping | undefined) {
  if (!definition) return undefined;
  const { revision: _revision, ...parameters } = definition;
  return parameters;
}

export default function ModalDampingPanel({
  modalCase,
  result,
  onSave,
  onApply,
}: {
  modalCase: ModalCase;
  result: ModalResult | null;
  onSave: (modalCase: ModalCase) => string | null;
  onApply: (modalCase: ModalCase) => string | null;
}) {
  const { damping } = modalCase;
  const [kind, setKind] = useState<ModalDamping["kind"] | "none">(
    damping?.kind ?? "none",
  );
  const [unit, setUnit] = useState<FrequencyUnit>("rad/s");
  const [ratios, setRatios] = useState(() =>
    damping?.kind === "direct"
      ? damping.ratios.map((ratio) => String(ratio * 100))
      : [],
  );
  const [points, setPoints] = useState<[PointInput, PointInput]>(() => {
    const point = (index: 0 | 1) =>
      damping?.kind === "rayleigh"
        ? {
            frequency: String(damping.points[index].omega),
            percent: String(damping.points[index].ratio * 100),
          }
        : { frequency: "", percent: "" };
    return [point(0), point(1)];
  });
  const [actionError, setActionError] = useState("");
  let definition: ModalDamping | undefined;
  let calibration: RayleighCalibration | null = null;
  let inputError = "";
  if (kind === "direct") {
    const values = Array.from({ length: modalCase.modes }, (_, index) =>
      parseUnitNumber(ratios[index] ?? ""),
    );
    const missing = missingDampingModes(values, modalCase.modes);
    if (missing.length)
      inputError = `Informe ζ para os modos solicitados: ${missing.join(", ")}. Use 0% para um modo sem amortecimento.`;
    else if (values.some((value) => value! < 0))
      inputError = "O percentual de cada modo deve ser não negativo.";
    else
      definition = {
        kind,
        revision: "",
        ratios: values.map((value, index) =>
          percentToRatio(
            value!,
            damping?.kind === "direct" ? damping.ratios[index] : undefined,
          ),
        ),
      };
  } else if (kind === "rayleigh") {
    const candidate = {
      kind,
      revision: "",
      points: readPoints(
        points,
        unit,
        damping?.kind === "rayleigh" ? damping : undefined,
      ),
    };
    try {
      calibration = calibrateRayleigh(candidate);
      definition = candidate;
    } catch (error) {
      inputError = error instanceof Error ? error.message : String(error);
    }
  }
  const usage = calibration
    ? rayleighUsage(calibration, result?.modes ?? [])
    : null;
  const unchanged =
    JSON.stringify(dampingWithoutRevision(damping)) ===
    JSON.stringify(dampingWithoutRevision(definition));
  const applied = result?.damping;
  const current =
    applied &&
    result &&
    isCurrentDampingApplication(applied, modalCase, result.revision);
  const showFrequency = (omega: number) =>
    format(unit === "Hz" ? omega / factor : omega);

  function updatePoint(index: 0 | 1, patch: Partial<PointInput>) {
    const next: [PointInput, PointInput] = [...points];
    next[index] = { ...next[index], ...patch };
    setPoints(next);
    setActionError("");
  }
  function setFrequencyUnit(target: FrequencyUnit) {
    const convert = (point: PointInput, index: 0 | 1) => {
      const original =
        damping?.kind === "rayleigh" ? damping.points[index].omega : undefined;
      const omega = frequencyToOmega(point.frequency, unit, original);
      const next = target === "Hz" ? omega / factor : omega;
      return Number.isFinite(next)
        ? { ...point, frequency: String(next) }
        : point;
    };
    setPoints([convert(points[0], 0), convert(points[1], 1)]);
    setUnit(target);
    setActionError("");
  }

  return (
    <details className="modal-damping" open={!!damping || undefined}>
      <summary>Amortecimento modal</summary>
      <div className="modal-analysis-fields">
        <label>
          Definição de amortecimento
          <select
            value={kind}
            onChange={(event) => {
              const value = event.target.value;
              setKind(
                value === "direct" || value === "rayleigh" ? value : "none",
              );
              setActionError("");
            }}
          >
            <option value="none">Sem definição</option>
            <option value="direct">Por modo</option>
            <option value="rayleigh">Rayleigh</option>
          </select>
        </label>
        {kind === "rayleigh" && (
          <label>
            Unidade de frequência
            <select
              value={unit}
              onChange={(event) =>
                setFrequencyUnit(event.target.value === "Hz" ? "Hz" : "rad/s")
              }
            >
              <option>rad/s</option>
              <option>Hz</option>
            </select>
          </label>
        )}
      </div>
      {damping && (
        <p title={damping.revision}>
          Definição salva · {dampingName[damping.kind]} · revisão{" "}
          {damping.revision.slice(0, 8)}
        </p>
      )}
      {kind === "direct" && (
        <div className="modal-analysis-fields">
          {Array.from({ length: modalCase.modes }, (_, index) => (
            <label key={index}>
              ζ do modo {index + 1} (%)
              <input
                inputMode="decimal"
                value={ratios[index] ?? ""}
                onChange={(event) => {
                  const next = [...ratios];
                  next[index] = event.target.value;
                  setRatios(next);
                  setActionError("");
                }}
              />
            </label>
          ))}
        </div>
      )}
      {kind === "rayleigh" && (
        <>
          <p>
            C = αM + βK. K é a rigidez elástica do mesmo caso modal, montada com
            os vínculos, as molas e as propriedades do modelo.
          </p>
          <div className="modal-damping-points">
            {([0, 1] as const).map((index) => (
              <fieldset className="modal-analysis-fields" key={index}>
                <legend>Ponto {index + 1}</legend>
                <label>
                  Frequência do ponto {index + 1} ({unit})
                  <input
                    inputMode="decimal"
                    value={points[index].frequency}
                    onChange={(event) =>
                      updatePoint(index, { frequency: event.target.value })
                    }
                  />
                </label>
                <label>
                  ζ do ponto {index + 1} (%)
                  <input
                    inputMode="decimal"
                    value={points[index].percent}
                    onChange={(event) =>
                      updatePoint(index, { percent: event.target.value })
                    }
                  />
                </label>
              </fieldset>
            ))}
          </div>
        </>
      )}
      {inputError && (
        <p className="launch-error" role="alert">
          {inputError}
        </p>
      )}
      {calibration && usage && (
        <section aria-label="Calibração de Rayleigh">
          <p>
            α = {format(calibration.alpha)} s⁻¹ · β = {format(calibration.beta)}{" "}
            s
          </p>
          <p>
            Intervalo calibrado de {showFrequency(calibration.interval[0])} a{" "}
            {showFrequency(calibration.interval[1])} {unit}.
          </p>
          {usage.error && (
            <p role="alert" className="launch-error">
              {usage.error}
            </p>
          )}
          {usage.finite && (
            <RayleighCurve
              calibration={calibration}
              interval={usage.interval}
              unit={unit}
            />
          )}
        </section>
      )}
      {definition && result && (
        <table className="modal-results-table">
          <caption>Amortecimento nos modos calculados</caption>
          <thead>
            <tr>
              <th>Modo</th>
              <th>Frequência ({unit})</th>
              <th>ζ (%)</th>
              {calibration && <th>Intervalo</th>}
            </tr>
          </thead>
          <tbody>
            {result.modes.map(({ number, omega }) => {
              const ratio =
                definition.kind === "direct"
                  ? definition.ratios[number - 1]
                  : rayleighRatio(calibration!, omega);
              return (
                <tr key={number}>
                  <td>{number}</td>
                  <td>{showFrequency(omega)}</td>
                  <td>{percent(ratio)}</td>
                  {calibration && (
                    <td>
                      {omega < calibration.interval[0] ||
                      omega > calibration.interval[1]
                        ? "Extrapolado"
                        : "Calibrado"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {applied && (
        <p role="status" title={applied.definition.revision}>
          {current
            ? "Amortecimento aplicado"
            : "Amortecimento aplicado desatualizado"}{" "}
          · {dampingName[applied.definition.kind]} · revisão{" "}
          {applied.definition.revision.slice(0, 8)} · base modal{" "}
          {applied.modalRevision}
        </p>
      )}
      <div className="modal-actions">
        <button
          disabled={unchanged || !!inputError || !!usage?.error}
          onClick={() =>
            setActionError(
              onSave({
                ...modalCase,
                damping: definition
                  ? { ...definition, revision: uid() }
                  : undefined,
              }) ?? "",
            )
          }
        >
          Salvar amortecimento
        </button>
        <button
          disabled={
            !definition || !result || !unchanged || !!usage?.error || !!current
          }
          onClick={() => setActionError(onApply(modalCase) ?? "")}
        >
          Aplicar aos modos calculados
        </button>
      </div>
      {actionError && (
        <p className="launch-error" role="alert">
          {actionError}
        </p>
      )}
    </details>
  );
}
