import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  nextName,
  modalModeLimit,
  uid,
  type ModalCase,
  type Project,
} from "../domain/model";
import { planeCoordinates, type PlaneKind } from "../domain/geometry";
import { exportOofemModal, type ModalInput } from "../solver/oofem";
import type { ModalResult, Mode } from "../solver/modalResult";
import { desktop } from "../solver/desktop";
import ModalDampingPanel from "./ModalDampingPanel";

const format = new Intl.NumberFormat("pt-BR", {
  maximumSignificantDigits: 8,
  useGrouping: false,
});

function ModeShape({ result, mode }: { result: ModalResult; mode: Mode }) {
  const [plane, setPlane] = useState<PlaneKind>("XZ");
  const { input } = result;
  const [u, v] = planeCoordinates[plane];
  const magnification = 0.18 * result.length;
  const points = new Map(
    input.nodes.map((node) => {
      const shape = mode.shape[node.number];
      const point = {
        u: node[u],
        v: node[v],
        du: node[u] + magnification * shape[`u${u}`],
        dv: node[v] + magnification * shape[`u${v}`],
      };
      return [node.number, point];
    }),
  );
  let minU = input.nodes[0][u],
    maxU = minU,
    minV = input.nodes[0][v],
    maxV = minV;
  for (const { u, v, du, dv } of points.values()) {
    minU = Math.min(minU, u, du);
    maxU = Math.max(maxU, u, du);
    minV = Math.min(minV, v, dv);
    maxV = Math.max(maxV, v, dv);
  }
  const h = (maxU - minU) / 460,
    w = (maxV - minV) / 190;
  const scale = 1 / Math.max(h, w, result.length / 500);
  const x = (value: number) => 250 + (value - (minU + maxU) / 2) * scale;
  const y = (value: number) => 115 - (value - (minV + maxV) / 2) * scale;
  return (
    <div>
      {input.project.mode === "spatial" && (
        <label>
          Plano de projeção{" "}
          <select
            value={plane}
            onChange={(e) => setPlane(e.target.value as PlaneKind)}
          >
            {(["XY", "XZ", "YZ"] as const).map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      <svg
        className="modal-shape"
        role="img"
        aria-label={`Forma modal ${mode.number} no plano ${plane}`}
        viewBox="0 0 500 230"
      >
        <g className="modal-shape-reference">
          {input.elements.map(({ number, start, end }) => {
            const a = points.get(start)!,
              b = points.get(end)!;
            return (
              <line
                key={number}
                x1={x(a.u)}
                y1={y(a.v)}
                x2={x(b.u)}
                y2={y(b.v)}
              />
            );
          })}
        </g>
        <g className="modal-shape-displacement">
          {input.elements.map(({ number, start, end }) => {
            const a = points.get(start)!,
              b = points.get(end)!;
            return (
              <line
                key={number}
                x1={x(a.du)}
                y1={y(a.dv)}
                x2={x(b.du)}
                y2={y(b.dv)}
              />
            );
          })}
          {input.nodes
            .filter((n) => n.objectId)
            .map(({ number }) => {
              const p = points.get(number)!;
              return (
                <g key={number}>
                  <line
                    className="modal-shape-reference"
                    x1={x(p.u)}
                    y1={y(p.v)}
                    x2={x(p.du)}
                    y2={y(p.dv)}
                  />
                  <circle cx={x(p.du)} cy={y(p.dv)} r="3" />
                </g>
              );
            })}
        </g>
      </svg>
    </div>
  );
}

export default function ModalAnalysisDialog({
  project,
  result,
  message,
  running,
  readyToCancel,
  onSave,
  onApplyDamping,
  onRemove,
  onRun,
  onCancel,
  onClose,
}: {
  project: Project;
  result: ModalResult | null;
  message: string;
  running: boolean;
  readyToCancel: boolean;
  onSave: (draft: ModalCase) => string | null;
  onApplyDamping: (modalCase: ModalCase) => string | null;
  onRemove: (id: string) => string | null;
  onRun: (input: ModalInput) => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const cases = project.modalCases ?? [];
  const sources = project.massSources ?? [];
  const newCase = (): ModalCase => ({
    id: uid(),
    name: nextName("Modal ", cases),
    massSourceId: sources[0]?.id ?? "",
    modes: 3,
  });
  const [draft, setDraft] = useState<ModalCase>(
    () =>
      cases.find((item) => item.id === result?.input.caseId) ??
      cases[0] ??
      newCase(),
  );
  const [selectedMode, setSelectedMode] = useState(1);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const saved = cases.find((item) => item.id === draft.id);
  const unchanged = JSON.stringify(saved) === JSON.stringify(draft);
  const valid =
    !!draft.name.trim() &&
    Number.isInteger(draft.modes) &&
    draft.modes >= 1 &&
    draft.modes <= modalModeLimit &&
    sources.some(({ id }) => id === draft.massSourceId);
  const preview = useMemo(() => {
    if (!valid) return null;
    try {
      return {
        input: exportOofemModal(
          {
            ...project,
            modalCases: [
              ...(project.modalCases ?? []).filter((c) => c.id !== draft.id),
              draft,
            ],
          },
          draft.id,
        ),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [draft, project, valid]);
  const shown = unchanged && result?.input.caseId === draft.id ? result : null;
  const mode =
    shown?.modes.find((m) => m.number === selectedMode) ?? shown?.modes[0];

  function change(patch: Partial<ModalCase>) {
    setDraft((current) => ({ ...current, ...patch }));
    setError("");
  }

  return (
    <dialog
      ref={ref}
      className="modal modal-analysis"
      aria-labelledby="modal-analysis-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="dialog-header">
        <h2 id="modal-analysis-title">Análise modal</h2>
        <button
          className="icon-button"
          aria-label="Fechar análise modal"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="modal-analysis-fields">
        <label>
          Caso cadastrado
          <select
            value={saved?.id ?? ""}
            onChange={(event) => {
              setDraft(
                cases.find(({ id }) => id === event.target.value) ?? newCase(),
              );
              setError("");
            }}
          >
            <option value="">Novo caso</option>
            {cases.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Nome do caso modal
          <input
            value={draft.name}
            maxLength={120}
            onChange={(event) => change({ name: event.target.value })}
          />
        </label>
        <label>
          Fonte de massa
          <select
            value={draft.massSourceId}
            onChange={(event) => change({ massSourceId: event.target.value })}
          >
            <option value="">Escolha uma fonte</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Modos solicitados
          <input
            type="number"
            min={1}
            max={modalModeLimit}
            step={1}
            value={draft.modes || ""}
            onChange={(e) => change({ modes: Number(e.target.value) })}
          />
        </label>
      </div>
      {!sources.length && (
        <p>
          Cadastre uma fonte em <strong>Análise → Fontes de massa</strong>.
        </p>
      )}
      {preview?.error && (
        <p role="alert" className="launch-error">
          {preview.error}
        </p>
      )}
      {preview?.input && (
        <details className="modal-mass-details">
          <summary>
            Matriz de massa · {format.format(preview.input.mass.total.x)} kg em
            X · {format.format(preview.input.mass.total.z)} kg em Z
            {project.mode === "spatial" &&
              ` · ${format.format(preview.input.mass.total.y)} kg em Y`}
          </summary>
          <p>
            Massa consistente de barras e massa translacional concentrada nos
            eixos globais.
          </p>
          <ul>
            {preview.input.mass.beams
              .filter(({ mass }) => mass > 0)
              .map(({ memberId, mass, density }) => (
                <li key={memberId}>
                  Barra {memberId} · {format.format(mass)} kg ·{" "}
                  {format.format(density)} kg/m³
                </li>
              ))}
            {[...preview.input.mass.nodalMass].map(([id, m]) => (
              <li key={id}>
                Nó {id} · X {format.format(m.x)} · Y {format.format(m.y)} · Z{" "}
                {format.format(m.z)} kg
              </li>
            ))}
          </ul>
        </details>
      )}
      {preview?.input?.mass.warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
      {!desktop() && <p>Execute o caso no KStruct desktop com OOFEM.</p>}
      <div className="modal-actions">
        {saved && (
          <button
            onClick={() => {
              const failure = onRemove(draft.id);
              if (failure) setError(failure);
              else setDraft(newCase());
            }}
          >
            Excluir caso modal
          </button>
        )}
        <button
          disabled={!valid || unchanged}
          onClick={() => setError(onSave(draft) ?? "")}
        >
          Salvar caso modal
        </button>
        {readyToCancel && (
          <button onClick={onCancel}>Cancelar análise modal</button>
        )}
        <button
          className="primary"
          disabled={!unchanged || !preview?.input || !desktop() || running}
          onClick={() => {
            if (preview?.input) {
              setSelectedMode(1);
              onRun(preview.input);
            }
          }}
        >
          Calcular modos
        </button>
      </div>
      {error && (
        <p role="alert" className="launch-error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {saved && unchanged && (
        <ModalDampingPanel
          key={saved.id}
          modalCase={saved}
          result={shown}
          onSave={(next) => {
            const failure = onSave(next);
            if (!failure) setDraft(next);
            return failure;
          }}
          onApply={onApplyDamping}
        />
      )}
      {shown && mode && (
        <section aria-label="Resultados modais">
          <h3>{shown.input.modalCase.name}</h3>
          <p>
            Fonte {shown.input.sourceName} ({shown.input.modalCase.massSourceId}
            ) · revisão {shown.revision} · {shown.modes.length} de{" "}
            {shown.input.modalCase.modes} modos · {shown.solver}
          </p>
          <table className="modal-results-table">
            <thead>
              <tr>
                <th>Modo</th>
                <th>λ (s⁻²)</th>
                <th>ω (rad/s)</th>
                <th>f (Hz)</th>
                <th>T (s)</th>
              </tr>
            </thead>
            <tbody>
              {shown.modes.map((m) => (
                <tr key={m.number}>
                  <td>
                    <button
                      aria-pressed={m.number === mode.number}
                      onClick={() => setSelectedMode(m.number)}
                    >
                      Modo {m.number}
                    </button>
                  </td>
                  {[m.eigenvalue, m.omega, m.frequency, m.period].map(
                    (v, i) => (
                      <td key={i}>{format.format(v)}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <ModeShape result={shown} mode={mode} />
          <p>
            Geometria inicial tracejada. A forma é relativa, com sinal
            arbitrário. Normalização pelo maior componente de (u/L, θ), com L ={" "}
            {format.format(shown.length)} m.
          </p>
          <details>
            <summary>Componentes normalizadas por nó físico</summary>
            <table className="modal-results-table">
              <thead>
                <tr>
                  <th>Nó</th>
                  <th>UX</th>
                  <th>UY</th>
                  <th>UZ</th>
                  <th>RX</th>
                  <th>RY</th>
                  <th>RZ</th>
                </tr>
              </thead>
              <tbody>
                {shown.input.project.nodes.map((node) => {
                  const q = mode.physical[node.id];
                  return (
                    <tr key={node.id}>
                      <td>
                        {node.name} ({node.id})
                      </td>
                      {[q.ux, q.uy, q.uz, q.rx, q.ry, q.rz].map((value, i) => (
                        <td key={i}>{format.format(value)}</td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        </section>
      )}
    </dialog>
  );
}
