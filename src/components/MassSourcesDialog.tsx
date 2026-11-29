import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { emptyMassSource, massSourceInventory } from "../domain/massSources";
import type { MassSource, Project } from "../domain/model";

const number = (value: number) => String(value);
const fmt = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 3 });

export default function MassSourcesDialog({
  project,
  onApply,
  onClose,
}: {
  project: Project;
  onApply: (sources: MassSource[]) => string | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [sources, setSources] = useState<MassSource[]>(() => structuredClone(project.massSources ?? []));
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const source = sources[selected];
  const inventory = source ? massSourceInventory(project, source) : null;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    const close = () => onClose();
    dialog.addEventListener("close", close);
    return () => dialog.removeEventListener("close", close);
  }, [onClose]);

  function update(change: (draft: MassSource) => void) {
    setSources((current) => current.map((item, index) => {
      if (index !== selected) return item;
      const draft = structuredClone(item);
      change(draft);
      return draft;
    }));
  }
  function add() {
    const next = emptyMassSource({ ...project, massSources: sources });
    setSources((current) => [...current, next]);
    setSelected(sources.length);
  }
  function apply() {
    const error = onApply(sources);
    setError(error);
    if (!error) ref.current?.close();
  }

  return <dialog ref={ref} className="mass-source-dialog" aria-labelledby="mass-source-title">
    <header className="dialog-header"><div><h2 id="mass-source-title">Fontes de massa</h2><p>Composição auditável para futuras análises dinâmicas. A análise estática atual não é alterada.</p></div><button onClick={() => ref.current?.close()} aria-label="Fechar">×</button></header>
    <div className="mass-source-content">
      <section className="mass-source-list" aria-label="Fontes cadastradas">
        <button className="secondary" onClick={add}><Plus size={16}/> Nova fonte</button>
        {sources.map((item, index) => <button key={item.id} className={selected === index ? "selected" : ""} onClick={() => setSelected(index)}>{item.name}</button>)}
        {source && <button onClick={() => { setSources((current) => current.filter((_, index) => index !== selected)); setSelected(0); }}>Excluir fonte selecionada</button>}
      </section>
      {source && inventory ? <section className="mass-source-editor">
        <label>Nome da fonte<input value={source.name} onChange={(event) => update((draft) => { draft.name = event.target.value; })}/></label>
        <div className="mass-source-grid">
          <label>Gravidade (m/s²)<input type="number" min="0.000001" step="any" value={number(source.gravity)} onChange={(event) => update((draft) => { draft.gravity = Number(event.target.value); })}/></label>
          <label>Eixo<select value={source.gravityAxis} onChange={(event) => update((draft) => { draft.gravityAxis = event.target.value as MassSource["gravityAxis"]; })}><option>X</option><option>Y</option><option>Z</option></select></label>
          <label>Sentido<select value={source.gravityDirection} onChange={(event) => update((draft) => { draft.gravityDirection = event.target.value as MassSource["gravityDirection"]; })}><option value="-">Negativo</option><option value="+">Positivo</option></select></label>
        </div>
        <fieldset><legend>Incluir massa calculada por densidade</legend>
          <label><input type="checkbox" checked={source.includeMemberDensity} onChange={(event) => update((draft) => { draft.includeMemberDensity = event.target.checked; })}/> Barras</label>
          <label><input type="checkbox" checked={source.includeSlabDensity} onChange={(event) => update((draft) => { draft.includeSlabDensity = event.target.checked; })}/> Lajes</label>
          <label><input type="checkbox" checked={source.includeSurfaceDensity} onChange={(event) => update((draft) => { draft.includeSurfaceDensity = event.target.checked; })}/> Painéis de superfície</label>
        </fieldset>
        <div className="mass-source-subhead"><h3>Fatores dos padrões de carga</h3><button className="secondary" onClick={() => update((draft) => draft.patternFactors.push({ patternId: project.loadPatterns[0]?.id ?? "", factor: 1 }))}><Plus size={15}/> Adicionar</button></div>
        {source.patternFactors.map((factor, index) => <div className="mass-source-row mass-source-pattern" key={`${factor.patternId}-${index}`}>
          <select value={factor.patternId} onChange={(event) => update((draft) => { draft.patternFactors[index].patternId = event.target.value; })}>{project.loadPatterns.map((pattern) => <option key={pattern.id} value={pattern.id}>{pattern.name}</option>)}</select>
          <label>Fator<input type="number" step="any" value={number(factor.factor)} onChange={(event) => update((draft) => { draft.patternFactors[index].factor = Number(event.target.value); })}/></label>
          <button aria-label="Remover fator" onClick={() => update((draft) => { draft.patternFactors.splice(index, 1); })}><Trash2 size={16}/></button>
        </div>)}
        <div className="mass-source-subhead"><h3>Massas nodais (kg)</h3><button className="secondary" onClick={() => {
          const node = project.nodes.find((item) => !source.nodalMasses.some((mass) => mass.nodeId === item.id));
          if (node) update((draft) => draft.nodalMasses.push({ nodeId: node.id, massX: 0, massY: 0, massZ: 0 }));
        }}><Plus size={15}/> Adicionar nó</button></div>
        {source.nodalMasses.map((mass, index) => <div className="mass-source-row mass-source-nodal" key={`${mass.nodeId}-${index}`}>
          <select aria-label="Nó" value={mass.nodeId} onChange={(event) => update((draft) => { draft.nodalMasses[index].nodeId = event.target.value; })}>{project.nodes.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}</select>
          {(["massX", "massY", "massZ"] as const).map((axis) => <label key={axis}>{axis.slice(-1)}<input aria-label={`Massa ${axis.slice(-1)}`} type="number" min="0" step="any" value={number(mass[axis])} onChange={(event) => update((draft) => { draft.nodalMasses[index][axis] = Number(event.target.value); })}/></label>)}
          <button aria-label="Remover massa nodal" onClick={() => update((draft) => { draft.nodalMasses.splice(index, 1); })}><Trash2 size={16}/></button>
        </div>)}
        <section className="mass-source-report"><h3>Resumo por pavimento</h3><p>Total: X {fmt(inventory.total.x)} · Y {fmt(inventory.total.y)} · Z {fmt(inventory.total.z)} kg</p>
          <p>Barras são distribuídas pelo comprimento em cada faixa entre pavimentos. Lajes pertencem ao nível associado. Painéis de superfície e cargas de área pertencem ao nível mais próximo de seu centroide; painéis verticais não são repartidos entre pavimentos.</p>
          <table><thead><tr><th>Pavimento</th><th>X (kg)</th><th>Y (kg)</th><th>Z (kg)</th></tr></thead><tbody>{inventory.levels.map((level) => <tr key={level.id}><td>{level.name}</td><td>{fmt(level.mass.x)}</td><td>{fmt(level.mass.y)}</td><td>{fmt(level.mass.z)}</td></tr>)}</tbody></table>
          <h3>Inventário por origem e objeto</h3>
          <table><thead><tr><th>Objeto / origem</th><th>Pavimento</th><th>X (kg)</th><th>Y (kg)</th><th>Z (kg)</th></tr></thead><tbody>{inventory.entries.map((entry, index) => <tr key={`${entry.id}/${entry.levelId}/${index}`}><td>{entry.objectName} ({entry.objectId}) · {entry.origin}<br/>{entry.name} · massa {entry.distribution}</td><td>{inventory.levels.find((level) => level.id === entry.levelId)?.name ?? entry.levelId}</td><td>{fmt(entry.mass.x)}</td><td>{fmt(entry.mass.y)}</td><td>{fmt(entry.mass.z)}</td></tr>)}</tbody></table>
          {inventory.warnings.length > 0 && <ul>{inventory.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        </section>
      </section> : <div className="mass-source-empty">Crie uma fonte para ver o inventário de massa e o resumo por pavimento.</div>}
    </div>
    {error && <p role="alert">{error}</p>}
    <footer className="dialog-actions"><button className="secondary" onClick={() => ref.current?.close()}>Cancelar</button><button className="primary" onClick={apply}>Salvar fontes</button></footer>
  </dialog>;
}
