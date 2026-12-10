import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  nextName,
  modalModeLimit,
  uid,
  type ModalCase,
  type Project,
} from "../domain/model";
import type { Coordinate } from "../domain/geometry";
import {
  modalParticipation,
  repeatedModeGroups,
} from "../solver/modalParticipation";
import ModalShape from "./ModalShape";
import { exportOofemModal, type ModalInput } from "../solver/oofem";
import type { ModalResult } from "../solver/modalResult";
import { desktop } from "../solver/desktop";
import ModalDampingPanel from "./ModalDampingPanel";

const format = new Intl.NumberFormat("pt-BR", {
  maximumSignificantDigits: 8,
  useGrouping: false,
});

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
  const [playing, setPlaying] = useState(false);
  const [axis, setAxis] = useState<Coordinate>("x");
  const [coverageText, setCoverageText] = useState("95");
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

  const participation = useMemo(() => {
    if (!shown) return null;
    try {
      return { directions: modalParticipation(shown) };
    } catch (reason) {
      return {
        error: reason instanceof Error ? reason.message : String(reason),
      };
    }
  }, [shown]);
  const direction =
    participation?.directions?.find((item) => item.axis === axis) ??
    participation?.directions?.[0];
  const coverageTarget = Number(coverageText);
  const validTarget =
    coverageText !== "" && coverageTarget >= 0 && coverageTarget <= 100;
  const covered = direction?.coverage != null ? 100 * direction.coverage : null;
  const deficit =
    validTarget && covered !== null
      ? Math.max(0, coverageTarget - covered)
      : null;
  const groups = shown ? repeatedModeGroups(shown) : [];
  const percent = (ratio: number | null | undefined) =>
    ratio == null ? "—" : `${format.format(100 * ratio)}%`;
  function selectMode(number: number) {
    setSelectedMode(number);
    setPlaying(true);
  }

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
              setPlaying(false);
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
          {participation?.error && <p role="alert">{participation.error}</p>}
          {direction && (
            <>
              <div className="modal-view-controls">
                <label>
                  Direção de excitação{" "}
                  <select
                    value={direction.axis}
                    onChange={(event) =>
                      setAxis(event.target.value as Coordinate)
                    }
                  >
                    {participation?.directions?.map(({ axis }) => (
                      <option key={axis} value={axis}>
                        {axis.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Cobertura desejada (%){" "}
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    value={coverageText}
                    onChange={(event) => setCoverageText(event.target.value)}
                  />
                </label>
              </div>
              {covered === null ? (
                <p>
                  Massa ativa nula em {direction.axis.toUpperCase()}. A
                  cobertura é indefinida.
                </p>
              ) : (
                <p>
                  Cobertura em {direction.axis.toUpperCase()} ·{" "}
                  {format.format(covered)}% da massa ativa
                </p>
              )}
              {!validTarget && (
                <p role="alert">Informe uma cobertura de 0 a 100%.</p>
              )}
              {deficit !== null && deficit > 1e-8 && (
                <p role="alert" className="launch-error">
                  Cobertura insuficiente. Faltam {format.format(deficit)} pontos
                  percentuais para {format.format(coverageTarget)}%.
                </p>
              )}
              {covered !== null && covered > 100 + 1e-5 && (
                <p role="alert">
                  A soma excede 100%. Confira a ortogonalidade das formas
                  retornadas, em especial nos modos repetidos.
                </p>
              )}
              <details>
                <summary>
                  Massa ativa {format.format(direction.denominator)} kg ·
                  referência {format.format(direction.reference)} kg
                </summary>
                <p>
                  Os percentuais usam rᵀMr nos graus livres. Os vínculos
                  transferem a influência para os nós dependentes. A referência
                  usa translação uniforme em todos os nós.
                </p>
                <p>
                  Parcela quadrática fora da influência ativa{" "}
                  {format.format(direction.restricted)} kg · termo cruzado{" "}
                  {format.format(direction.interaction)} kg. As duas parcelas
                  somadas à massa ativa recompõem a referência.
                </p>
              </details>
            </>
          )}
          {!!groups.length && (
            <p>
              Modos repetidos ou quase repetidos:{" "}
              {groups.map((group) => group.join(" e ")).join(", ")}. A
              participação individual pode variar com a base modal. Para modos
              repetidos ortogonais em massa, compare a soma do grupo.
            </p>
          )}
          <div className="modal-table-scroll">
            <table className="modal-results-table">
              <thead>
                <tr>
                  <th>Modo</th>
                  <th>λ (s⁻²)</th>
                  <th>ω (rad/s)</th>
                  <th>f (Hz)</th>
                  <th>T (s)</th>
                  {direction && (
                    <>
                      <th>mᵢ (kg)</th>
                      <th>Γ</th>
                      <th>Massa efetiva (kg)</th>
                      <th>Individual</th>
                      <th>Acumulado</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.modes.map((m, index) => {
                  const row = direction?.rows[index];
                  return (
                    <tr
                      key={m.number}
                      onClick={() => selectMode(m.number)}
                      className="modal-mode-row"
                    >
                      <td>
                        <button aria-pressed={m.number === mode.number}>
                          Modo {m.number}
                        </button>
                      </td>
                      {[m.eigenvalue, m.omega, m.frequency, m.period].map(
                        (v, i) => (
                          <td key={i}>{format.format(v)}</td>
                        ),
                      )}
                      {row && (
                        <>
                          <td>{format.format(row.generalizedMass)}</td>
                          <td>{format.format(row.factor)}</td>
                          <td>{format.format(row.effective)}</td>
                          <td>{percent(row.ratio)}</td>
                          <td>{percent(row.accumulated)}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ModalShape
            result={shown}
            mode={mode}
            playing={playing}
            setPlaying={setPlaying}
          />
          <p>
            Geometria inicial tracejada. A forma é relativa, com sinal
            arbitrário. Normalização pelo maior componente de (u/L, θ), com L ={" "}
            {format.format(shown.length)} m. O período da animação é gráfico.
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
