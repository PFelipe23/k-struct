import { useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  nextName,
  uid,
  type Project,
  type ResponseSpectrum,
  type SpectrumCase,
} from "../domain/model";
import type { ModalResult } from "../solver/modalResult";
import type { SpectrumResult } from "../solver/spectrumResponse";
import { displacementColumns, reactionColumns } from "../solver/nodalResults";
import { desktop, exportFile } from "../solver/desktop";
import {
  formatUnitValue as format,
  unitLabel,
  type UnitQuantity,
} from "../units";
import {
  encodeCsv,
  forceColumns,
  forceQuantity,
  formatResultQuantity,
  getForceLabel,
  sectionSide,
} from "./resultFormatting";
import { useUnits } from "./Units";

const resultKindLabel = "Máximos espectrais estimados por componente";
const dampingLabel = {
  spectrum: "Do espectro",
  modal: "Definição aplicada ao caso modal",
};

function SpectrumCurve({ spectrum }: { spectrum: ResponseSpectrum }) {
  const conversion = spectrum.ordinateUnit === "g" ? spectrum.gravity : 1;
  const points = spectrum.points.map(({ period, ordinate }) => ({
    period,
    acceleration: ordinate * spectrum.scaleFactor * conversion,
  }));
  const minimum = points[0].period;
  const maximum = points[points.length - 1].period;
  const peak = Math.max(...points.map(({ acceleration }) => acceleration));
  const path = Number.isFinite(peak)
    ? points
        .map(
          ({ period, acceleration }, i) =>
            `${i ? "L" : "M"}${(93 + 460 * ((period - minimum) / (maximum - minimum))).toFixed(3)},${(137 - 108 * (acceleration / (peak || 1))).toFixed(3)}`,
        )
        .join("")
    : "";
  return (
    <section aria-label="Espectro selecionado">
      <p>
        {spectrum.name} · {spectrum.source} · ζ ={" "}
        {format(spectrum.dampingRatio * 100)}% · escala{" "}
        {format(spectrum.scaleFactor)}
      </p>
      {path ? (
        <svg
          className="rayleigh-curve"
          viewBox="0 0 610 180"
          role="img"
          aria-label="Curva de pseudoaceleração espectral escalada em função do período"
        >
          <path className="rayleigh-axis" d="M93 29V137H553" />
          <path className="rayleigh-line" d={path} />
          <text x="7" y="18">
            Sa (m/s²)
          </text>
          <text x="87" y="34" textAnchor="end">
            {format(peak)}
          </text>
          <text x="87" y="141" textAnchor="end">
            0
          </text>
          <text x="93" y="155">
            {format(minimum)}
          </text>
          <text x="553" y="155" textAnchor="end">
            {format(maximum)}
          </text>
          <text x="323" y="174" textAnchor="middle">
            Período (s)
          </text>
        </svg>
      ) : (
        <p role="alert" className="launch-error">
          A escala do espectro produz pseudoacelerações fora do intervalo
          numérico.
        </p>
      )}
    </section>
  );
}

function spectrumCsv(result: SpectrumResult, project: Project) {
  const {
    spectralCase,
    spectrum,
    modalCaseName,
    modalRevision,
    dampingRevision,
  } = result;
  const metadata: (string | number)[] = [
    "resposta_espectral",
    spectralCase.name,
    spectralCase.method,
    spectralCase.direction.toUpperCase(),
    spectrum.name,
    spectrum.source,
    modalCaseName,
    modalRevision,
    dampingLabel[spectralCase.damping],
    dampingRevision ?? "",
    result.coverage * 100,
  ];
  const rows: (string | number)[][] = [
    [
      "tipo_resultado",
      "caso_espectral",
      "metodo",
      "direcao_global",
      "espectro",
      "origem_espectro",
      "caso_modal",
      "revisao_modal",
      "origem_amortecimento",
      "revisao_amortecimento",
      "cobertura_massa_pct",
      "grandeza",
      "objeto_id",
      "estacao_x_l",
      "lado",
      "componente",
      "valor",
      "unidade",
    ],
  ];
  for (const mode of result.modes) {
    rows.push([
      ...metadata,
      "amortecimento_modal",
      mode.number,
      "",
      "",
      "ζ",
      mode.damping * 100,
      "%",
    ]);
    rows.push([
      ...metadata,
      "pseudoaceleracao_modal",
      mode.number,
      "",
      "",
      "Sa",
      mode.acceleration,
      "m/s²",
    ]);
  }
  for (const { nodeId, displacement, reaction } of result.nodalMagnitudes) {
    for (const key of displacementColumns[project.mode])
      rows.push([
        ...metadata,
        "deslocamento",
        nodeId,
        "",
        "",
        key.toUpperCase(),
        displacement[key],
        key.startsWith("r") ? "rad" : "m",
      ]);
    if (reaction)
      for (const key of reactionColumns[project.mode])
        rows.push([
          ...metadata,
          "reacao",
          nodeId,
          "",
          "",
          key.toUpperCase(),
          reaction[key],
          key.startsWith("m") ? "N·m" : "N",
        ]);
  }
  for (const { memberId, stations } of result.memberMagnitudes)
    for (const station of stations)
      for (const key of forceColumns[project.mode])
        rows.push([
          ...metadata,
          "esforco",
          memberId,
          station.t,
          sectionSide(station.side),
          key.toUpperCase(),
          station[key],
          key.startsWith("m") ? "N·m" : "N",
        ]);
  rows[0].push("natureza");
  for (const row of rows.slice(1))
    row.push(
      "Estimativas por componente, sem simultaneidade entre máximos ou direções",
    );
  return encodeCsv(rows);
}

function SpectrumResults({
  result,
  project,
}: {
  result: SpectrumResult;
  project: Project;
}) {
  const { units } = useUnits();
  const [view, setView] = useState<"displacements" | "reactions" | "members">(
    "displacements",
  );
  const [member, setMember] = useState(
    result.memberMagnitudes[0]?.memberId ?? "",
  );
  const [exportError, setExportError] = useState("");
  const { spectralCase } = result;
  const objectNames = new Map(
    [...project.nodes, ...project.members].map(({ id, name }) => [id, name]),
  );
  const members = result.memberMagnitudes.find(
    ({ memberId }) => memberId === member,
  );
  const displayed = (value: number, quantity: UnitQuantity) =>
    formatResultQuantity(value, quantity, units);
  const displacementKeys = displacementColumns[project.mode];
  const reactionKeys = reactionColumns[project.mode];
  const forceKeys = forceColumns[project.mode];
  return (
    <section aria-label="Resultados espectrais">
      <h3>{resultKindLabel}</h3>
      <p>
        {spectralCase.method} · excitação {spectralCase.direction.toUpperCase()}{" "}
        · {result.spectrum.name} · amortecimento{" "}
        {dampingLabel[spectralCase.damping].toLowerCase()}
      </p>
      <p>
        Resultados de uma direção. Os máximos de componentes diferentes podem
        ocorrer em instantes distintos. O dimensionamento usa conjuntos de
        esforços simultâneos.
      </p>
      <p>
        Massa ativa em {spectralCase.direction.toUpperCase()} ·{" "}
        {format(result.activeMass)} kg · cobertura dos modos usados{" "}
        {format(result.coverage * 100)}%.
      </p>
      {result.warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
      <div className="modal-table-scroll">
        <table className="modal-results-table">
          <caption>Modos empregados</caption>
          <thead>
            <tr>
              <th>Modo</th>
              <th>T (s)</th>
              <th>Sa (m/s²)</th>
              <th>ζ (%)</th>
              <th>Massa ativa (%)</th>
            </tr>
          </thead>
          <tbody>
            {result.modes.map((mode) => (
              <tr key={mode.number}>
                <td>{mode.number}</td>
                <td>{format(mode.period)}</td>
                <td>{format(mode.acceleration)}</td>
                <td>{format(mode.damping * 100)}</td>
                <td>{format(mode.selectedMassRatio * 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="modal-analysis-fields">
        <label>
          Grandeza espectral
          <select
            value={view}
            onChange={(e) => {
              const next = e.target.value;
              if (
                next === "displacements" ||
                next === "reactions" ||
                next === "members"
              )
                setView(next);
            }}
          >
            <option value="displacements">Deslocamentos</option>
            <option value="reactions">Reações</option>
            <option value="members" disabled={!result.memberMagnitudes.length}>
              Esforços de barra
            </option>
          </select>
        </label>
        {view === "members" && (
          <label>
            Barra
            <select value={member} onChange={(e) => setMember(e.target.value)}>
              {result.memberMagnitudes.map(({ memberId }) => (
                <option key={memberId} value={memberId}>
                  {objectNames.get(memberId)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="modal-table-scroll">
        {view === "displacements" && (
          <table className="modal-results-table">
            <caption>Deslocamentos máximos globais</caption>
            <thead>
              <tr>
                <th>Nó</th>
                {displacementKeys.map((key) => (
                  <th key={key}>
                    {key.toUpperCase()} (
                    {key.startsWith("r") ? "rad" : units.displacement})
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.nodalMagnitudes.map(({ nodeId, displacement }) => (
                <tr key={nodeId}>
                  <td>
                    {objectNames.get(nodeId)} ({nodeId})
                  </td>
                  {displacementKeys.map((key) => (
                    <td key={key}>
                      {key.startsWith("r")
                        ? format(displacement[key])
                        : displayed(displacement[key], "displacement")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {view === "reactions" && (
          <table className="modal-results-table">
            <caption>Reações máximas globais</caption>
            <thead>
              <tr>
                <th>Apoio</th>
                {reactionKeys.map((key) => (
                  <th key={key}>
                    {key.toUpperCase()} (
                    {unitLabel(key.startsWith("m") ? "moment" : "force", units)}
                    )
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.nodalMagnitudes.flatMap(({ nodeId, reaction }) =>
                reaction
                  ? [
                      <tr key={nodeId}>
                        <td>
                          {objectNames.get(nodeId)} ({nodeId})
                        </td>
                        {reactionKeys.map((key) => (
                          <td key={key}>
                            {displayed(
                              reaction[key],
                              key.startsWith("m") ? "moment" : "force",
                            )}
                          </td>
                        ))}
                      </tr>,
                    ]
                  : [],
              )}
            </tbody>
          </table>
        )}
        {view === "members" && members && (
          <table className="modal-results-table">
            <caption>Esforços máximos nos eixos locais da barra</caption>
            <thead>
              <tr>
                <th>x/L</th>
                <th>Lado</th>
                {forceKeys.map((key) => {
                  const { symbol, unit } = getForceLabel(key, units);
                  return (
                    <th key={key}>
                      {symbol} ({unit})
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {members.stations.map((station) => (
                <tr key={`${station.t}:${station.side ?? ""}`}>
                  <td>{format(station.t)}</td>
                  <td>{sectionSide(station.side)}</td>
                  {forceKeys.map((key) => (
                    <td key={key}>
                      {displayed(station[key], forceQuantity(key))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <button
        onClick={async () => {
          try {
            await exportFile(
              "kstruct-resposta-espectral.csv",
              spectrumCsv(result, project),
              "text/csv",
            );
            setExportError("");
          } catch (error) {
            setExportError(
              error instanceof Error ? error.message : String(error),
            );
          }
        }}
      >
        Exportar resposta espectral (CSV em SI)
      </button>
      {exportError && (
        <p role="alert" className="launch-error">
          {exportError}
        </p>
      )}
    </section>
  );
}

export default function SpectrumAnalysisDialog({
  project,
  modal,
  result,
  running,
  canCancel,
  message,
  onSave,
  onRemove,
  onSolveModal,
  onRun,
  onCancel,
  onClose,
}: {
  project: Project;
  modal: ModalResult | null;
  result: SpectrumResult | null;
  running: boolean;
  canCancel: boolean;
  message: string;
  onSave: (draft: SpectrumCase) => string | null;
  onRemove: (id: string) => string | null;
  onSolveModal: (id: string) => string | null;
  onRun: (draft: SpectrumCase) => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  const cases = project.spectrumCases ?? [];
  const modalCases = project.modalCases ?? [];
  const fresh = (): SpectrumCase => ({
    id: uid(),
    name: nextName("Espectral ", cases),
    modalCaseId: modal?.input.caseId ?? modalCases[0]?.id ?? "",
    spectrumId: project.responseSpectra[0]?.id ?? "",
    direction: "x",
    method: "SRSS",
    damping: "spectrum",
    modes: [],
  });
  const [draft, setDraft] = useState(
    () =>
      cases.find(({ id }) => id === result?.spectralCase.id) ??
      cases[0] ??
      fresh(),
  );
  const [error, setError] = useState("");
  const saved = cases.find(({ id }) => id === draft.id);
  const unchanged = JSON.stringify(saved) === JSON.stringify(draft);
  const spectrum = project.responseSpectra.find(
    ({ id }) => id === draft.spectrumId,
  );
  const modalCase = modalCases.find(({ id }) => id === draft.modalCaseId);
  const base = modal?.input.caseId === draft.modalCaseId ? modal : null;
  const modes = base?.modes.map(({ number }) => number) ?? [];
  const valid = !!draft.name.trim() && !!spectrum && !!modalCase;
  const shown =
    unchanged && result?.spectralCase.id === draft.id ? result : null;
  function change(patch: Partial<SpectrumCase>) {
    setDraft({ ...draft, ...patch });
    setError("");
  }

  return (
    <dialog
      ref={dialog}
      className="modal modal-analysis"
      aria-labelledby="spectrum-analysis-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header className="dialog-header">
        <h2 id="spectrum-analysis-title">Resposta espectral</h2>
        <button
          className="icon-button"
          aria-label="Fechar resposta espectral"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="modal-analysis-fields">
        <label>
          Caso espectral cadastrado
          <select
            value={saved?.id ?? ""}
            onChange={(e) => {
              setDraft(
                cases.find(({ id }) => id === e.target.value) ?? fresh(),
              );
              setError("");
            }}
          >
            <option value="">Novo caso</option>
            {cases.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Nome do caso espectral
          <input
            value={draft.name}
            maxLength={120}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        <label>
          Caso modal
          <select
            value={draft.modalCaseId}
            onChange={(e) => change({ modalCaseId: e.target.value, modes: [] })}
          >
            <option value="">Selecione o caso modal</option>
            {modalCases.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Espectro
          <select
            value={draft.spectrumId}
            onChange={(e) => change({ spectrumId: e.target.value })}
          >
            <option value="">Selecione o espectro</option>
            {project.responseSpectra.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Direção de excitação
          <select
            value={draft.direction}
            onChange={(e) =>
              change({ direction: e.target.value as SpectrumCase["direction"] })
            }
          >
            {(project.mode === "planar" ? ["x", "z"] : ["x", "y", "z"]).map(
              (axis) => (
                <option key={axis} value={axis}>
                  {axis.toUpperCase()}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          Combinação modal
          <select
            value={draft.method}
            onChange={(e) =>
              change({ method: e.target.value === "CQC" ? "CQC" : "SRSS" })
            }
          >
            <option>SRSS</option>
            <option>CQC</option>
          </select>
        </label>
        <label>
          Amortecimento
          <select
            value={draft.damping}
            onChange={(e) =>
              change({
                damping: e.target.value === "modal" ? "modal" : "spectrum",
              })
            }
          >
            <option value="spectrum">{dampingLabel.spectrum}</option>
            <option value="modal">{dampingLabel.modal}</option>
          </select>
        </label>
      </div>
      {!modalCases.length && (
        <p>Cadastre um caso em Análise → Análise modal.</p>
      )}
      {!project.responseSpectra.length && (
        <p>Cadastre um espectro em Análise → Cargas e casos → Espectros.</p>
      )}
      {!desktop() && (
        <p>Execute a resposta espectral no KStruct desktop com OOFEM.</p>
      )}
      {base && (
        <fieldset className="spectrum-modes">
          <legend>Modos empregados</legend>
          <button
            type="button"
            disabled={!draft.modes.length}
            onClick={() => change({ modes: [] })}
          >
            Usar todos os modos calculados
          </button>
          {modes.map((number) => {
            const included =
              !draft.modes.length || draft.modes.includes(number);
            const selected = draft.modes.length ? draft.modes : modes;
            return (
              <label key={number}>
                <input
                  type="checkbox"
                  checked={included}
                  disabled={included && selected.length === 1}
                  onChange={(e) =>
                    change({
                      modes: e.target.checked
                        ? [...selected, number].sort((a, b) => a - b)
                        : selected.filter((n) => n !== number),
                    })
                  }
                />
                Modo {number}
              </label>
            );
          })}
        </fieldset>
      )}
      {spectrum && <SpectrumCurve spectrum={spectrum} />}
      <div className="modal-actions">
        {saved && (
          <button
            disabled={running}
            onClick={() => {
              const failure = onRemove(saved.id);
              if (failure) setError(failure);
              else {
                setDraft(fresh());
                setError("");
              }
            }}
          >
            Excluir caso espectral
          </button>
        )}
        <button
          disabled={running || !valid || unchanged}
          onClick={() => setError(onSave(draft) ?? "")}
        >
          Salvar caso espectral
        </button>
        {!base && (
          <button
            disabled={running || !modalCase || !desktop()}
            onClick={() => setError(onSolveModal(draft.modalCaseId) ?? "")}
          >
            Calcular modos do caso
          </button>
        )}
        {canCancel && (
          <button onClick={onCancel}>Cancelar execução espectral</button>
        )}
        <button
          className="primary"
          disabled={running || !unchanged || !valid || !base || !desktop()}
          onClick={() => {
            setError("");
            onRun(draft);
          }}
        >
          Calcular resposta espectral
        </button>
      </div>
      {error && (
        <p role="alert" className="launch-error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {shown && (
        <SpectrumResults
          key={shown.spectralCase.id}
          result={shown}
          project={project}
        />
      )}
    </dialog>
  );
}
