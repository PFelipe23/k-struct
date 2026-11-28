import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { coordinates, scale, type Point3 } from "../domain/geometry";
import type { Project } from "../domain/model";
import {
  bucklingModelError,
  maximumBucklingModes,
  type BucklingResult,
} from "../solver/buckling";
import { formatQuantity, formatUnitValue } from "../units";
import { useUnits } from "./Units";

const interpretations = {
  positive: "Na direção de referência",
  reverse: "Com o sentido da referência invertido",
  rigid: "Fator nulo · verifique mecanismos",
  regularized: "Sem forma de flexão válida",
};

export function BucklingDialog({
  project,
  initialCase,
  result,
  message,
  running,
  canCancel,
  onCancel,
  onRun,
  onShowMode,
  onClose,
}: {
  project: Project;
  initialCase: string;
  result: BucklingResult | null;
  message: string;
  running: boolean;
  canCancel: boolean;
  onCancel: () => void;
  onRun: (caseId: string, count: number) => void;
  onShowMode: (number: number) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const [caseId, setCaseId] = useState(result?.caseId ?? initialCase);
  const [count, setCount] = useState(result?.modes.length || 3);
  const [memberId, setMemberId] = useState(project.members[0]?.id ?? "");
  const { units } = useUnits();
  const reference = project.analysisCases.find(({ id }) => id === caseId);
  const visible = result?.caseId === caseId ? result : null;
  const problem = bucklingModelError(project);
  const vector = (v: Point3, quantity: "force" | "moment") =>
    coordinates
      .map((a) => `${a.toUpperCase()} ${formatQuantity(v[a], quantity, units)}`)
      .join(" · ") + ` ${units[quantity]}`;
  const critical =
    visible?.modes.reduce<number | null>(
      (least, mode) =>
        mode.interpretation === "positive" &&
        (least === null || mode.factor < least)
          ? mode.factor
          : least,
      null,
    ) ?? null;
  return (
    <dialog
      ref={dialog}
      className="modal launch-modal buckling-dialog"
      aria-labelledby="buckling-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!running) onClose();
      }}
    >
      <button
        type="button"
        className="modal-close"
        aria-label="Fechar flambagem"
        onClick={onClose}
        disabled={running}
      >
        <X />
      </button>
      <h2 id="buckling-title">Flambagem linear</h2>
      <p>
        O OOFEM calcula os fatores que multiplicam todo o carregamento de
        referência na configuração elástica inicial.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onRun(caseId, count);
        }}
      >
        <fieldset className="buckling-controls" disabled={running}>
          <label>
            Caso de referência
            <select
              value={caseId}
              onChange={(event) => setCaseId(event.target.value)}
            >
              {project.analysisCases.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Modos a extrair
            <input
              type="number"
              min={1}
              max={maximumBucklingModes}
              required
              value={Number.isNaN(count) ? "" : count}
              onChange={(event) => setCount(event.target.valueAsNumber)}
            />
          </label>
        </fieldset>
        {reference && (
          <p>
            Padrões ativos ·{" "}
            {reference.factors
              .filter(({ factor }) => factor !== 0)
              .map(
                ({ patternId, factor }) =>
                  `${project.loadPatterns.find(({ id }) => id === patternId)?.name} × ${formatUnitValue(factor)}`,
              )
              .join(" · ") || "Nenhum"}
          </p>
        )}
        <div className="modal-actions">
          {running ? (
            <button
              key="cancel"
              type="button"
              disabled={!canCancel}
              onClick={onCancel}
            >
              Cancelar flambagem
            </button>
          ) : (
            <button
              key="run"
              type="submit"
              disabled={Boolean(problem) || !reference}
            >
              Calcular flambagem
            </button>
          )}
        </div>
      </form>
      {problem && <p className="solver-error">{problem}</p>}
      {running && (
        <p role="status">Calculando o estado de referência e os autovalores…</p>
      )}
      {message && (
        <p className="solver-error" role="alert">
          {message}
        </p>
      )}
      {visible && (
        <>
          <h3>Carregamento de referência</h3>
          <p>
            Força global resultante · {vector(visible.force, "force")}
            <br />
            Momento global em torno de {project.nodes[0]?.name} ·{" "}
            {vector(visible.moment, "moment")}
          </p>
          <details>
            <summary>Esforço axial inicial por trecho</summary>
            <label>
              Barra{" "}
              <select
                value={memberId}
                onChange={(event) => setMemberId(event.target.value)}
              >
                {project.members.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <div className="buckling-table">
              <table aria-label="Esforço axial inicial">
                <thead>
                  <tr>
                    <th>Início x/L</th>
                    <th>Fim x/L</th>
                    <th>N médio ({units.force})</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.axial
                    .filter((row) => row.memberId === memberId)
                    .map(({ t0, t1, n }) => (
                      <tr key={t0}>
                        <td>{formatUnitValue(t0)}</td>
                        <td>{formatUnitValue(t1)}</td>
                        <td>{formatQuantity(n, "force", units)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
          <h3>Fatores de flambagem</h3>
          {!visible.hasCompression && (
            <p role="status">
              Sem compressão relevante na direção de referência.
            </p>
          )}
          {visible.hasCompression && critical === null && (
            <p role="status">
              Nenhum fator positivo com forma de flexão válida entre os modos
              extraídos.
            </p>
          )}
          {critical !== null && (
            <p>
              Menor fator positivo extraído · {formatUnitValue(critical)}
              <br />A carga crítica corresponde a esse fator aplicado a cada
              padrão ativo.
            </p>
          )}
          {visible.modes.length > 0 && (
            <div className="buckling-table">
              <table aria-label="Modos de flambagem">
                <thead>
                  <tr>
                    <th>Modo</th>
                    <th>Fator</th>
                    <th>Interpretação</th>
                    <th>Força crítica resultante</th>
                    <th>Momento crítico resultante</th>
                    <th>Forma</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.modes.map((mode) => (
                    <tr key={mode.number}>
                      <th scope="row">{mode.number}</th>
                      <td>{formatUnitValue(mode.factor)}</td>
                      <td>{interpretations[mode.interpretation]}</td>
                      <td>
                        {mode.shape
                          ? vector(scale(visible.force, mode.factor), "force")
                          : "—"}
                      </td>
                      <td>
                        {mode.shape
                          ? vector(scale(visible.moment, mode.factor), "moment")
                          : "—"}
                      </td>
                      <td>
                        {mode.shape && (
                          <button
                            type="button"
                            onClick={() => onShowMode(mode.number)}
                          >
                            Ver modo {mode.number}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p>
            Amplitude gráfica normalizada. O método supõe elasticidade e
            vínculos fixos, com estabilidade na configuração sem carga.
            Verifique a influência da malha e da orientação da seção.
          </p>
        </>
      )}
    </dialog>
  );
}
