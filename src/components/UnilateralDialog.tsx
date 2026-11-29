import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { coordinates } from "../domain/geometry";
import { uid, type Project, type UnilateralLink } from "../domain/model";
import {
  unilateralAxes,
  unilateralModelError,
  unilateralStateLabel,
} from "../domain/unilateral";
import { desktop, exportFile } from "../solver/desktop";
import type { UnilateralResult } from "../solver/unilateral";
import {
  formatQuantity,
  formatUnitInput,
  formatUnitValue,
  parseUnitInput,
  parseUnitNumber,
  unitLabel,
} from "../units";
import { useUnits } from "./Units";

export function UnilateralDialog({
  project,
  edit,
  result,
  selected,
  onStep,
  onPreview,
  onClose,
  onRun,
  onCancel,
  running,
  cancelling,
  progress,
  error,
}: {
  project: Project;
  edit: (change: (p: Project) => void) => string | null;
  result: UnilateralResult | null;
  selected: number;
  onStep: (step: number) => void;
  onPreview: () => void;
  onClose: () => void;
  onRun: () => void;
  onCancel: () => void;
  running: boolean;
  cancelling: boolean;
  progress: string;
  error: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const { units } = useUnits();
  const links = project.unilateralLinks ?? [];
  const defaultLink: UnilateralLink = {
    id: "",
    name: "",
    kind: "stop",
    nodeId: project.nodes[0]?.id ?? "",
    frame: "global",
    axis: "+X",
    stiffness: 1e6,
    gap: 0,
  };
  const [link, setLink] = useState(links[0] ?? defaultLink);
  const [gap, setGap] = useState(() =>
    formatUnitInput(link.gap, "displacement", units),
  );
  const [stiffness, setStiffness] = useState(() =>
    formatUnitInput(link.stiffness, "translationStiffness", units),
  );
  const [message, setMessage] = useState("");
  const [caseId, setCaseId] = useState(
    project.unilateralPath?.caseId ?? project.analysisCases[0].id,
  );
  const [targets, setTargets] = useState(() =>
    (project.unilateralPath?.targets ?? [1]).map(formatUnitValue).join("\n"),
  );
  const [subdivisions, setSubdivisions] = useState(
    project.unilateralPath?.subdivisions ?? 1,
  );
  const scopeError = unilateralModelError(project);
  const savedLink = links.find(({ id }) => id === link.id);
  const parsedGap = parseUnitInput(gap, "displacement", units);
  const parsedStiffness = parseUnitInput(
    stiffness,
    "translationStiffness",
    units,
  );
  const linkChanged = savedLink
    ? Object.entries({
        ...link,
        gap: parsedGap,
        stiffness: parsedStiffness,
      }).some(([field, value]) => Reflect.get(savedLink, field) !== value)
    : Boolean(link.name.trim());

  const pick = (id: string) => {
    const item = links.find((entry) => entry.id === id) ?? defaultLink;
    setLink(item);
    setGap(formatUnitInput(item.gap, "displacement", units));
    setStiffness(
      formatUnitInput(item.stiffness, "translationStiffness", units),
    );
    setMessage("");
  };

  const saveLink = () => {
    const g = parsedGap;
    const k = parsedStiffness;
    if (g === null || g < 0 || k === null || k <= 0 || !link.name.trim()) {
      setMessage("Informe nome, folga não negativa e rigidez positiva.");
      return;
    }
    const saved = {
      ...link,
      id: link.id || uid(),
      name: link.name.trim(),
      gap: g,
      stiffness: k,
    };
    const problem = edit((draft) => {
      draft.unilateralLinks = link.id
        ? links.map((item) => (item.id === link.id ? saved : item))
        : [...links, saved];
    });
    if (!problem) setLink(saved);
    setMessage(problem ?? "");
  };

  const changeKind = (kind: UnilateralLink["kind"]) => {
    const common = {
      id: link.id,
      name: link.name,
      nodeId: link.nodeId,
      stiffness: link.stiffness,
      gap: link.gap,
    };
    setLink(
      kind === "stop"
        ? { ...common, kind, frame: "global", axis: "+X" }
        : {
            ...common,
            kind,
            anchorId:
              project.nodes.find(({ id }) => id !== link.nodeId)?.id ?? "",
          },
    );
  };

  const values = targets
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseUnitNumber);
  const pathChanged =
    caseId !== project.unilateralPath?.caseId ||
    subdivisions !== project.unilateralPath?.subdivisions ||
    JSON.stringify(values) !== JSON.stringify(project.unilateralPath?.targets);
  const savePath = () => {
    if (
      !values.length ||
      values.length > 12 ||
      values.some((value) => value === null)
    ) {
      setMessage("Informe de 1 a 12 multiplicadores finitos, um por linha.");
      return;
    }
    setMessage(
      edit((draft) => {
        draft.unilateralPath = {
          caseId,
          subdivisions,
          targets: values as number[],
        };
      }) ?? "",
    );
  };
  const step = result?.steps.find((item) => item.number === selected);
  const nodeLabels = new Map(project.nodes.map(({ id, name }) => [id, name]));
  const vector = (force: { x: number; y: number; z: number }) =>
    coordinates
      .filter((a) => project.mode === "spatial" || a !== "y")
      .map(
        (a) => `${a.toUpperCase()} ${formatQuantity(force[a], "force", units)}`,
      )
      .join(" · ") + ` ${units.force}`;
  const nodes = project.nodes.map(({ id, name }) => (
    <option value={id} key={id}>
      {name}
    </option>
  ));
  return (
    <dialog
      ref={dialog}
      className="modal launch-modal unilateral-dialog"
      aria-labelledby="unilateral-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!running) onClose();
      }}
    >
      <button
        type="button"
        className="modal-close"
        aria-label="Fechar vínculos unilaterais"
        onClick={onClose}
        disabled={running}
      >
        <X />
      </button>
      <h2 id="unilateral-title">Vínculos unilaterais</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          saveLink();
        }}
      >
        <fieldset
          disabled={running || !project.nodes.length}
          className="unilateral-fields"
        >
          <legend>Apoios e ligações</legend>
          <label>
            Vínculo
            <select
              value={link.id}
              onChange={(event) => pick(event.target.value)}
            >
              <option value="">Novo vínculo</option>
              {links.map(({ id, name }) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Nome do vínculo
            <input
              value={link.name}
              maxLength={120}
              required
              onChange={(event) =>
                setLink({ ...link, name: event.target.value })
              }
            />
          </label>
          <label>
            Tipo
            <select
              value={link.kind}
              onChange={(event) =>
                changeKind(event.target.value as UnilateralLink["kind"])
              }
            >
              <option value="stop">Batente ao solo</option>
              <option value="tie">Tirante entre dois nós</option>
            </select>
          </label>
          <label>
            {link.kind === "stop" ? "Nó do apoio" : "Nó j do tirante"}
            <select
              value={link.nodeId}
              onChange={(event) =>
                setLink({ ...link, nodeId: event.target.value })
              }
            >
              {nodes}
            </select>
          </label>
          {link.kind === "stop" ? (
            <>
              <label>
                Referencial
                <select
                  value={link.frame}
                  onChange={(event) =>
                    setLink({
                      ...link,
                      frame: event.target.value as "local" | "global",
                    })
                  }
                >
                  <option value="global">Global</option>
                  <option value="local">Local do apoio</option>
                </select>
              </label>
              <label>
                Normal do apoio
                <select
                  value={link.axis}
                  onChange={(event) =>
                    setLink({
                      ...link,
                      axis: event.target.value as typeof link.axis,
                    })
                  }
                >
                  {unilateralAxes
                    .filter(
                      (axis) =>
                        project.mode === "spatial" || !axis.endsWith("Y"),
                    )
                    .map((axis) => (
                      <option key={axis}>{axis}</option>
                    ))}
                </select>
              </label>
            </>
          ) : (
            <label>
              Nó i do tirante
              <select
                value={link.anchorId}
                onChange={(event) =>
                  setLink({ ...link, anchorId: event.target.value })
                }
              >
                {nodes}
              </select>
            </label>
          )}
          <label>
            Folga inicial ({units.displacement})
            <input
              inputMode="decimal"
              value={gap}
              onChange={(event) => setGap(event.target.value)}
              required
            />
          </label>
          <label>
            Rigidez ativa ({unitLabel("translationStiffness", units)})
            <input
              inputMode="decimal"
              value={stiffness}
              onChange={(event) => setStiffness(event.target.value)}
              required
            />
          </label>
          <div className="unilateral-actions">
            {link.id && (
              <button
                type="button"
                onClick={() => {
                  const problem = edit((draft) => {
                    draft.unilateralLinks = links.filter(
                      ({ id }) => id !== link.id,
                    );
                  });
                  if (!problem) pick("");
                  setMessage(problem ?? "");
                }}
              >
                Excluir vínculo
              </button>
            )}
            <button type="submit">Aplicar vínculo</button>
          </div>
        </fieldset>
        <p>
          {link.kind === "stop"
            ? "O batente fecha quando o nó ultrapassa a folga no sentido oposto à normal."
            : "O tirante traciona quando o deslocamento de j em relação a i, ao longo do eixo inicial de i para j, ultrapassa a folga."}
        </p>
      </form>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          savePath();
        }}
      >
        <fieldset disabled={running} className="unilateral-fields">
          <legend>Trajetória de carga</legend>
          <label>
            Caso de referência
            <select
              value={caseId}
              onChange={(event) => setCaseId(event.target.value)}
            >
              {project.analysisCases.map(({ id, name }) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Incrementos por trecho
            <input
              type="number"
              min={1}
              max={10}
              value={Number.isNaN(subdivisions) ? "" : subdivisions}
              required
              onChange={(event) => setSubdivisions(event.target.valueAsNumber)}
            />
          </label>
          <label>
            Multiplicadores deste caso, um por linha
            <textarea
              value={targets}
              rows={3}
              required
              onChange={(event) => setTargets(event.target.value)}
            />
          </label>
          <div className="unilateral-actions">
            <button type="submit" disabled={!pathChanged}>
              Aplicar trajetória
            </button>
          </div>
        </fieldset>
      </form>
      {message && (
        <p role="alert" className="solver-error">
          {message}
        </p>
      )}
      {scopeError && <p className="solver-error">{scopeError}</p>}
      {!desktop() && (
        <p>Execute o KStruct desktop para calcular a trajetória no OOFEM.</p>
      )}
      <div className="modal-actions">
        {running ? (
          <button
            key="cancel"
            type="button"
            onClick={onCancel}
            disabled={cancelling}
          >
            Cancelar trajetória
          </button>
        ) : (
          <button
            key="run"
            type="button"
            onClick={onRun}
            disabled={
              !links.length ||
              linkChanged ||
              pathChanged ||
              Boolean(scopeError) ||
              !desktop()
            }
          >
            Calcular trajetória
          </button>
        )}
      </div>
      {running && <p role="status">{progress}</p>}
      {error && (
        <p role="alert" className="solver-error">
          {error}
        </p>
      )}
      {result?.stop && (
        <p role="alert" className="solver-error">
          Passo {result.stop.number} · fator{" "}
          {formatUnitValue(result.stop.factor)} · iteração{" "}
          {result.stop.iteration}. {result.stop.reason}{" "}
          {result.steps.length
            ? `O último passo convergido foi o ${result.steps.at(-1)!.number}.`
            : "Nenhum passo convergiu."}
        </p>
      )}
      {step && (
        <>
          <h3>Passos convergidos</h3>
          <label>
            Passo exibido{" "}
            <select
              value={selected}
              onChange={(event) => onStep(Number(event.target.value))}
            >
              {result?.steps.map((s) => (
                <option key={s.number} value={s.number}>
                  {s.number} · fator {formatUnitValue(s.factor)}
                </option>
              ))}
            </select>
          </label>
          <p>
            {step.iterations} {step.iterations === 1 ? "iteração" : "iterações"}{" "}
            · resíduo de força {step.residual.toExponential(2)} N
          </p>
          <div className="unilateral-table">
            <table aria-label="Estado dos vínculos">
              <thead>
                <tr>
                  <th>Vínculo</th>
                  <th>Estado</th>
                  <th>Deslocamento relativo ({units.displacement})</th>
                  <th>Folga restante ({units.displacement})</th>
                  <th>Força ({units.force})</th>
                  <th>Ação no nó j ou apoiado</th>
                </tr>
              </thead>
              <tbody>
                {step.links.map((state) => {
                  const item = links.find(({ id }) => id === state.id)!;
                  return (
                    <tr key={state.id}>
                      <th>{item.name}</th>
                      <td>{unilateralStateLabel(item.kind, state.active)}</td>
                      <td>
                        {formatQuantity(state.relative, "displacement", units)}
                      </td>
                      <td>
                        {formatQuantity(state.gap, "displacement", units)}
                      </td>
                      <td>{formatQuantity(state.force, "force", units)}</td>
                      <td>{vector(state.action)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details>
            <summary>Reações dos vínculos bilaterais</summary>
            <div className="unilateral-table">
              <table aria-label="Reações bilaterais">
                <thead>
                  <tr>
                    <th>Nó</th>
                    <th>Força global</th>
                    <th>Momento global ({units.moment})</th>
                  </tr>
                </thead>
                <tbody>
                  {step.bilateralReactions.map((r) => (
                    <tr key={r.nodeId}>
                      <th>{nodeLabels.get(r.nodeId)}</th>
                      <td>{vector({ x: r.fx, y: r.fy, z: r.fz })}</td>
                      <td>
                        {coordinates
                          .map(
                            (a) =>
                              `${a.toUpperCase()} ${formatQuantity(r[`m${a}`], "moment", units)}`,
                          )
                          .join(" · ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <div className="modal-actions">
            <button
              type="button"
              onClick={() => {
                void exportFile(
                  "trajetoria-unilateral.json",
                  JSON.stringify(
                    {
                      units: "N-m-kg-s",
                      projectId: project.id,
                      path: project.unilateralPath,
                      linkDefinitions: links,
                      ...result,
                    },
                    null,
                    2,
                  ),
                  "application/json",
                ).catch((e) => setMessage(String(e)));
              }}
            >
              Exportar trajetória
            </button>
            <button type="button" onClick={onPreview}>
              Ver passo no modelo
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
