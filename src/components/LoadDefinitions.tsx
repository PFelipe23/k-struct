import CombinationFamilyEditor from "./CombinationFamilyEditor";
import {
  parseCoefficient as parseFactor,
  sameFormula,
  type FamilyProfile,
} from "../domain/combinationFamilies";
import WindStrips from "./WindStrips";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  defaultSelfWeight,
  nextName,
  uid,
  type Project,
  type ResultEnvelope,
  type ResultCombination,
  type ResponseSpectrum,
} from "../domain/model";
import { parseSpectrumTable, querySpectrum } from "../domain/responseSpectrum";
import { selfWeightSummary } from "../domain/selfWeight";

export type LoadDefinitionsPage =
  | "patterns"
  | "cases"
  | "combinations"
  | "envelopes"
  | "spectra";
type Definitions = Pick<
  Project,
  | "loadPatterns"
  | "analysisCases"
  | "resultCombinations"
  | "resultEnvelopes"
  | "combinationProfile"
  | "responseSpectra"
>;
type DefinitionSelection = {
  patternId: string;
  caseId: string;
  combinationId: string;
  envelopeId: string;
};
type DraftFactor = { sourceId: string; factor: string };
type DraftDefinition = {
  id: string;
  name: string;
  factors: DraftFactor[];
  generation?: ResultCombination["generation"];
};
const draftCombination = ({
  id,
  name,
  factors,
  generation,
}: ResultCombination): DraftDefinition => ({
  id,
  name,
  ...(generation && { generation }),
  factors: factors.map(({ caseId, factor }) => ({
    sourceId: caseId,
    factor: String(factor),
  })),
});
const formatSI = (value: number) =>
  value.toLocaleString("pt-BR", {
    useGrouping: false,
    maximumFractionDigits: 4,
  });

export default function LoadDefinitions({
  project,
  initialPage,
  initialPatternId,
  initialCaseId,
  initialCombinationId,
  initialEnvelopeId,
  onApply,
  onClose,
}: {
  project: Project;
  initialPage: LoadDefinitionsPage;
  initialPatternId: string;
  initialCaseId: string;
  initialCombinationId: string;
  initialEnvelopeId: string;
  onApply: (
    definitions: Definitions,
    selection: DefinitionSelection,
  ) => string | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(initialPage);
  const [patterns, setPatterns] = useState(project.loadPatterns);
  const [cases, setCases] = useState<DraftDefinition[]>(() =>
    project.analysisCases.map(({ id, name, factors }) => ({
      id,
      name,
      factors: factors.map(({ patternId, factor }) => ({
        sourceId: patternId,
        factor: String(factor),
      })),
    })),
  );
  const [combinations, setCombinations] = useState<DraftDefinition[]>(() =>
    project.resultCombinations.map(draftCombination),
  );
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [profile, setProfile] = useState<FamilyProfile | undefined>(
    project.combinationProfile,
  );
  const [envelopes, setEnvelopes] = useState(project.resultEnvelopes);
  const [spectra, setSpectra] = useState(project.responseSpectra);
  const [spectrumId, setSpectrumId] = useState(project.responseSpectra[0]?.id ?? "");
  const [spectrumText, setSpectrumText] = useState("");
  const [spectrumPreview, setSpectrumPreview] = useState<ReturnType<typeof parseSpectrumTable> | null>(null);
  const [spectrumDelimiter, setSpectrumDelimiter] = useState<"auto" | "," | ";" | "\t">("auto");
  const [spectrumDecimal, setSpectrumDecimal] = useState<"auto" | "." | ",">("auto");
  const [spectrumHeader, setSpectrumHeader] = useState<"auto" | "header" | "no-header">("auto");
  const [spectrumQuery, setSpectrumQuery] = useState("1");
  const [spectrumImportError, setSpectrumImportError] = useState("");
  const [patternId, setPatternId] = useState(initialPatternId);
  const [caseId, setCaseId] = useState(initialCaseId);
  const [combinationId, setCombinationId] = useState(initialCombinationId);
  const [envelopeId, setEnvelopeId] = useState(initialEnvelopeId);
  const [error, setError] = useState("");
  const pattern = patterns.find((item) => item.id === patternId)!;
  const analysisCases: Project["analysisCases"] = cases.map((item) => ({
    ...item,
    name: item.name.trim(),
    type: "linear-static",
    factors: item.factors.map(({ sourceId, factor }) => ({
      patternId: sourceId,
      factor: parseFactor(factor),
    })),
  }));
  const selfWeight = selfWeightSummary(
    { ...project, loadPatterns: patterns, analysisCases },
    pattern,
  );
  const selfWeightTotal = {
    x:
      selfWeight.members.reduce((sum, load) => sum + load.totalX, 0) +
      selfWeight.panels.reduce((sum, load) => sum + load.total.x, 0),
    y:
      selfWeight.members.reduce((sum, load) => sum + load.totalY, 0) +
      selfWeight.panels.reduce((sum, load) => sum + load.total.y, 0),
    z:
      selfWeight.members.reduce((sum, load) => sum + load.totalZ, 0) +
      selfWeight.panels.reduce((sum, load) => sum + load.total.z, 0) +
      selfWeight.slabs.reduce((sum, load) => sum + load.totalZ, 0),
  };
  const envelope = envelopes.find((item) => item.id === envelopeId);
  const spectrum = spectra.find((item) => item.id === spectrumId);
  const editingCase = page === "cases";
  const definitions = editingCase ? cases : combinations;
  const setDefinitions = editingCase ? setCases : setCombinations;
  const definitionId = editingCase ? caseId : combinationId;
  const setDefinitionId = editingCase ? setCaseId : setCombinationId;
  const definition = definitions.find((item) => item.id === definitionId);
  const definitionLabel = editingCase ? "Caso" : "Combinação";
  const sources = editingCase ? patterns : cases;
  const sourceLabel = editingCase ? "Padrão" : "Caso";
  const availableSource = sources.find((source) =>
    definition?.factors.every((f) => f.sourceId !== source.id),
  );
  const updateSpectrum = (changes: Partial<ResponseSpectrum>) => {
    setSpectra((current) => current.map((item) => item.id === spectrumId ? { ...item, ...changes } : item));
    setSpectrumImportError("");
  };
  const addSpectrum = () => {
    if (spectra.length >= 100) return;
    const item: ResponseSpectrum = {
      id: uid(), name: nextName("Espectro ", spectra), source: "",
      ordinateKind: "pseudo-acceleration", ordinateUnit: "g",
      dampingRatio: 0.05, scaleFactor: 1, gravity: 9.80665,
      points: [{ period: 0, ordinate: 0 }, { period: 1, ordinate: 1 }],
    };
    setSpectra((current) => [...current, item]); setSpectrumId(item.id);
    setPage("spectra"); setError("");
  };

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const addPattern = () => {
    const id = uid();
    setPatterns([
      ...patterns,
      {
        id,
        name: nextName("Padrão ", patterns),
        nodal: [],
        uniform: [],
        pressure: [],
        selfWeight: defaultSelfWeight(),
      },
    ]);
    setPatternId(id);
    setError("");
  };
  const removePattern = () => {
    const references = cases.filter((item) =>
      item.factors.some((f) => f.sourceId === patternId),
    );
    if (references.length) {
      setError(
        `O padrão está em uso nos casos ${references.map((item) => item.name).join(", ")}. Ajuste os fatores desses casos antes de excluir o padrão.`,
      );
      return;
    }
    const next = patterns.filter((item) => item.id !== patternId);
    setPatterns(next);
    setPatternId(next[0].id);
    setError("");
  };
  const addDefinition = () => {
    const id = uid();
    setDefinitions([
      ...definitions,
      {
        id,
        name: nextName(`${definitionLabel} `, definitions),
        factors: [{ sourceId: editingCase ? patternId : caseId, factor: "1" }],
      },
    ]);
    setDefinitionId(id);
    setError("");
  };
  const removeDefinition = () => {
    if (editingCase) {
      const references = combinations.filter((item) =>
        item.factors.some((f) => f.sourceId === definitionId),
      );
      if (references.length) {
        setError(
          `O caso está em uso nas combinações ${references.map((item) => item.name).join(", ")}. Ajuste as parcelas antes de excluir o caso.`,
        );
        return;
      }
    } else {
      const references = envelopes.filter((item) =>
        item.combinationIds.includes(definitionId),
      );
      if (references.length) {
        setError(
          `A combinação está em uso nos envelopes ${references.map((item) => item.name).join(", ")}. Ajuste os envelopes antes de excluir a combinação.`,
        );
        return;
      }
    }
    if (editingCase && profile)
      setProfile({
        ...profile,
        actions: profile.actions.filter((a) => a.caseId !== definitionId),
      });
    const next = definitions.filter((item) => item.id !== definitionId);
    setDefinitions(next);
    setDefinitionId(next[0]?.id ?? "");
    setError("");
  };
  const updateDefinition = (
    values: Partial<Pick<DraftDefinition, "name" | "factors">>,
  ) => {
    setDefinitions(
      definitions.map((item) =>
        item.id === definitionId ? { ...item, ...values } : item,
      ),
    );
    setError("");
  };
  const updateFactor = (index: number, next: DraftFactor) => {
    if (!definition) return;
    updateDefinition({
      factors: definition.factors.map((f, i) => (i === index ? next : f)),
    });
  };
  const addEnvelope = () => {
    const id = uid();
    setEnvelopes([
      ...envelopes,
      { id, name: nextName("Envelope ", envelopes), combinationIds: [] },
    ]);
    setEnvelopeId(id);
    setError("");
  };
  const removeEnvelope = () => {
    const remaining = envelopes.filter((item) => item.id !== envelopeId);
    setEnvelopes(remaining);
    setEnvelopeId(remaining[0]?.id ?? "");
    setError("");
  };
  const updateEnvelope = (
    changes: Partial<Pick<ResultEnvelope, "name" | "combinationIds">>,
  ) => {
    setEnvelopes(
      envelopes.map((item) =>
        item.id === envelopeId ? { ...item, ...changes } : item,
      ),
    );
    setError("");
  };
  const resultCombinations: Project["resultCombinations"] = combinations.map(
    (item) => ({
      ...item,
      name: item.name.trim(),
      type: "linear",
      factors: item.factors.map(({ sourceId, factor }) => ({
        caseId: sourceId,
        factor: parseFactor(factor),
      })),
    }),
  );
  const apply = (event: FormEvent) => {
    event.preventDefault();
    if (page === "spectra") {
      if (spectra.some((item) => !item.name.trim() || !item.source.trim())) {
        setError("Informe o nome e a origem de cada espectro."); return;
      }
      const problem = onApply({
        loadPatterns: patterns, analysisCases, resultCombinations,
        resultEnvelopes: envelopes, combinationProfile: profile,
        responseSpectra: spectra.map((item) => ({ ...item, name: item.name.trim(), source: item.source.trim() })),
      }, { patternId, caseId, combinationId: "", envelopeId: "" });
      if (problem) setError(problem); else onClose();
      return;
    }
    const loadPatterns = patterns.map((item) => ({
      ...item,
      name: item.name.trim(),
    }));
    const resultEnvelopes = envelopes.map((item) => ({
      ...item,
      name: item.name.trim(),
    }));
    if (
      [
        ...loadPatterns,
        ...analysisCases,
        ...resultCombinations,
        ...resultEnvelopes,
      ].some((item) => !item.name)
    ) {
      setError(
        "Informe um nome para cada padrão, caso, combinação e envelope.",
      );
      return;
    }
    for (const [items, label] of [
      [analysisCases, "no caso"],
      [resultCombinations, "na combinação"],
    ] as const) {
      const invalid = items.find((item) =>
        item.factors.some((f) => !Number.isFinite(f.factor)),
      );
      if (invalid) {
        setError(`Informe fatores numéricos finitos ${label} ${invalid.name}.`);
        return;
      }
    }
    const emptyEnvelope = resultEnvelopes.find(
      (item) => !item.combinationIds.length,
    );
    if (emptyEnvelope) {
      setError(
        `Selecione pelo menos uma combinação para o envelope ${emptyEnvelope.name}.`,
      );
      return;
    }
    const problem = onApply(
      {
        loadPatterns,
        analysisCases,
        resultCombinations,
        resultEnvelopes,
        combinationProfile: profile,
        responseSpectra: spectra,
      },
      {
        patternId,
        caseId,
        combinationId: page === "combinations" ? combinationId : "",
        envelopeId: page === "envelopes" ? envelopeId : "",
      },
    );
    if (problem) setError(problem);
    else onClose();
  };

  return (
    <dialog
      ref={dialog}
      className={`modal launch-modal load-editor${generatorOpen ? " family-modal" : ""}`}
      aria-labelledby="load-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (generatorOpen) setGeneratorOpen(false);
        else onClose();
      }}
    >
      <h2 id="load-editor-title">
        {generatorOpen
          ? "Gerar famílias ELU/ELS"
          : "Padrões, casos, combinações e envelopes"}
      </h2>
      {generatorOpen && (
        <CombinationFamilyEditor
          model={{ loadPatterns: patterns, analysisCases, resultCombinations }}
          initialProfile={profile}
          onCancel={() => setGeneratorOpen(false)}
          onAccept={(next, accepted, firstId) => {
            setCombinations(accepted.map(draftCombination));
            setProfile(next);
            setCombinationId(firstId ?? combinationId);
            setGeneratorOpen(false);
            setError("");
          }}
        />
      )}
      <form hidden={generatorOpen} onSubmit={apply}>
        <div className="guide-tabs" aria-label="Definições de carga">
          {(
            [
              ["patterns", "Padrões de carga"],
              ["cases", "Casos estáticos"],
              ["combinations", "Combinações lineares"],
              ["envelopes", "Envelopes"],
              ["spectra", "Espectros"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={page === key}
              onClick={() => {
                setPage(key);
                setError("");
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {page === "spectra" ? (
          <div className="load-definition-fields">
            <div className="definition-picker">
              <label>
                Espectro para editar
                <select aria-label="Espectro para editar" value={spectrumId} onChange={(event) => setSpectrumId(event.target.value)}>
                  {spectra.map((item) => <option key={item.id} value={item.id}>{item.name || "Espectro sem nome"}</option>)}
                </select>
              </label>
              <button type="button" onClick={addSpectrum} disabled={spectra.length >= 100}><Plus size={14} />Novo espectro</button>
              <button type="button" disabled={!spectrum} onClick={() => {
                const next = spectra.filter((item) => item.id !== spectrumId);
                setSpectra(next); setSpectrumId(next[0]?.id ?? ""); setError("");
              }}><Trash2 size={14} />Excluir espectro</button>
            </div>
            {!spectrum ? <p>Nenhum espectro cadastrado. Crie um para guardar um registro de resposta espectral.</p> : <>
              <div className="load-definition-fields">
                <label>Nome<input aria-label="Nome do espectro" maxLength={120} value={spectrum.name} onChange={(event) => updateSpectrum({ name: event.target.value })} /></label>
                <label>Origem / referência<input aria-label="Origem do espectro" maxLength={120} value={spectrum.source} onChange={(event) => updateSpectrum({ source: event.target.value })} placeholder="Norma, estudo ou arquivo de origem" /></label>
                <label>Ordenada<select aria-label="Unidade da ordenada" value={spectrum.ordinateUnit} onChange={(event) => updateSpectrum({ ordinateUnit: event.target.value as ResponseSpectrum["ordinateUnit"] })}><option value="g">Aceleração (g)</option><option value="m/s²">Aceleração (m/s²)</option></select></label>
                <label>Amortecimento (%)<input aria-label="Amortecimento do espectro" type="number" min="0.01" max="99.99" step="any" value={spectrum.dampingRatio * 100} onChange={(event) => updateSpectrum({ dampingRatio: Number(event.target.value) / 100 })} /></label>
                <label>Fator de escala<input aria-label="Fator de escala do espectro" type="number" min="0.000001" step="any" value={spectrum.scaleFactor} onChange={(event) => updateSpectrum({ scaleFactor: Number(event.target.value) })} /></label>
                <label>Gravidade (m/s²)<input aria-label="Gravidade do espectro" type="number" min="0.000001" step="any" value={spectrum.gravity} onChange={(event) => updateSpectrum({ gravity: Number(event.target.value) })} /></label>
              </div>
              <fieldset className="case-factors">
                <legend>Importar pontos de CSV ou TSV</legend>
                <p>Uma linha por ponto: período em segundos e aceleração na unidade selecionada. A prévia valida todos os dados antes de aplicar.</p>
                <label>Tabela colada<textarea aria-label="Tabela CSV ou TSV do espectro" rows={5} value={spectrumText} onChange={(event) => { setSpectrumText(event.target.value); setSpectrumPreview(null); setSpectrumImportError(""); }} placeholder={'Período;Aceleração\n0;0\n0,5;0,8\n1;0,45'} /></label>
                <div className="load-definition-fields">
                  <label>Separador<select aria-label="Separador da importação" value={spectrumDelimiter} onChange={(event) => setSpectrumDelimiter(event.target.value as typeof spectrumDelimiter)}><option value="auto">Detectar</option><option value=";">Ponto e vírgula</option><option value=",">Vírgula</option><option value="\t">Tabulação (TSV)</option></select></label>
                  <label>Decimal<select aria-label="Separador decimal da importação" value={spectrumDecimal} onChange={(event) => setSpectrumDecimal(event.target.value as typeof spectrumDecimal)}><option value="auto">Detectar</option><option value=",">Vírgula</option><option value=".">Ponto</option></select></label>
                  <label>Cabeçalho<select aria-label="Cabeçalho da importação" value={spectrumHeader} onChange={(event) => setSpectrumHeader(event.target.value as typeof spectrumHeader)}><option value="auto">Detectar</option><option value="header">Primeira linha é cabeçalho</option><option value="no-header">Sem cabeçalho</option></select></label>
                </div>
                <div className="modal-actions">
                  <button type="button" onClick={() => { try { setSpectrumPreview(parseSpectrumTable(spectrumText, { delimiter: spectrumDelimiter, decimal: spectrumDecimal, header: spectrumHeader === "auto" ? "auto" : spectrumHeader === "header" })); setSpectrumImportError(""); } catch (cause) { setSpectrumPreview(null); setSpectrumImportError(cause instanceof Error ? cause.message : String(cause)); } }}>Validar prévia</button>
                  {spectrumPreview && <button type="button" className="primary" onClick={() => { updateSpectrum({ points: spectrumPreview.points }); setSpectrumImportError(`${spectrumPreview.points.length} pontos validados; separador ${spectrumPreview.delimiter === "\t" ? "tabulação" : spectrumPreview.delimiter} e decimal ${spectrumPreview.decimal === "," ? "vírgula" : "ponto"}.`); setSpectrumPreview(null); }}>Aplicar prévia</button>}
                </div>
                {spectrumPreview && <p role="status">Prévia válida: {spectrumPreview.points.length} pontos, de {spectrumPreview.points[0].period} s a {spectrumPreview.points.at(-1)?.period} s.</p>}
                {spectrumImportError && <p role={spectrumPreview ? "status" : "alert"}>{spectrumImportError}</p>}
              </fieldset>
              <fieldset className="case-factors">
                <legend>Pontos cadastrados ({spectrum.points.length})</legend>
                <div className="definition-picker"><span>Período (s) · Aceleração ({spectrum.ordinateUnit})</span><button type="button" disabled={spectrum.points.length >= 10000} onClick={() => updateSpectrum({ points: [...spectrum.points, { period: (spectrum.points.at(-1)?.period ?? 0) + 0.1, ordinate: 0 }] })}><Plus size={14} />Adicionar ponto</button></div>
                {spectrum.points.map((point, index) => <div className="definition-picker" key={`${spectrum.id}-${index}`}>
                  <label>Período (s)<input aria-label={`Período do ponto ${index + 1}`} type="number" min="0" step="any" value={point.period} onChange={(event) => { const points = [...spectrum.points]; points[index] = { ...point, period: Number(event.target.value) }; points.sort((a, b) => a.period - b.period); updateSpectrum({ points }); }} /></label>
                  <label>Aceleração ({spectrum.ordinateUnit})<input aria-label={`Aceleração do ponto ${index + 1}`} type="number" min="0" step="any" value={point.ordinate} onChange={(event) => { const points = [...spectrum.points]; points[index] = { ...point, ordinate: Number(event.target.value) }; updateSpectrum({ points }); }} /></label>
                  <button type="button" aria-label={`Remover ponto ${index + 1}`} disabled={spectrum.points.length <= 2} onClick={() => updateSpectrum({ points: spectrum.points.filter((_, i) => i !== index) })}>Remover</button>
                </div>)}
              </fieldset>
              <fieldset className="case-factors">
                <legend>Consultar ordenada</legend>
                <label>Período (s)<input aria-label="Período para consulta" type="number" min="0" step="any" value={spectrumQuery} onChange={(event) => setSpectrumQuery(event.target.value)} /></label>
                {(() => { const result = querySpectrum(spectrum, Number(spectrumQuery)); const display = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 6 }); return result.status === "out-of-range" ? <p role="status">Sem extrapolação: o período consultado deve ficar entre {result.minimum} s e {result.maximum} s.</p> : <p role="status">Interpolação linear: original {display(result.ordinate)} {spectrum.ordinateUnit} · escalada {display(result.scaledOrdinate)} {spectrum.ordinateUnit} = {display(result.acceleration)} m/s².</p>; })()}
                <svg role="img" aria-label={`Gráfico do espectro ${spectrum.name}`} viewBox="0 0 320 110" width="100%" height="150" preserveAspectRatio="none">
                  <line x1="12" y1="92" x2="308" y2="92" stroke="currentColor" opacity="0.5" />
                  <line x1="12" y1="8" x2="12" y2="92" stroke="currentColor" opacity="0.5" />
                  <polyline fill="none" stroke="currentColor" strokeWidth="2" points={(() => {
                    const minT = spectrum.points[0]?.period ?? 0;
                    const maxT = spectrum.points.at(-1)?.period ?? 1;
                    const maxS = Math.max(...spectrum.points.map((point) => point.ordinate), 1e-12);
                    return spectrum.points.map((point) => `${12 + (point.period - minT) / (maxT - minT) * 296},${88 - point.ordinate / maxS * 76}`).join(" ");
                  })()} />
                  <text x="12" y="106" fontSize="9">T (s)</text><text x="15" y="13" fontSize="9">Sa ({spectrum.ordinateUnit})</text>
                </svg>
              </fieldset>
            </>}
          </div>
        ) : page === "patterns" ? (
          <div className="load-definition-fields">
            <div className="definition-picker">
              <label>
                Padrão para editar
                <select
                  value={patternId}
                  onChange={(event) => {
                    setPatternId(event.target.value);
                    setError("");
                  }}
                >
                  {patterns.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name || "Padrão sem nome"}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={addPattern}
                disabled={patterns.length >= 100}
              >
                <Plus size={14} />
                Novo padrão
              </button>
              <button
                type="button"
                onClick={removePattern}
                disabled={patterns.length <= 1}
              >
                <Trash2 size={14} />
                Excluir padrão
              </button>
            </div>
            <label>
              Nome do padrão
              <input
                value={pattern.name}
                maxLength={120}
                onChange={(event) => {
                  setPatterns(
                    patterns.map((item) =>
                      item.id === patternId
                        ? { ...item, name: event.target.value }
                        : item,
                    ),
                  );
                  setError("");
                }}
              />
            </label>
            <p>
              {pattern.nodal.length} cargas nodais ·{" "}
              {pattern.points?.length ?? 0} concentradas em barras ·{" "}
              {pattern.uniform.length} uniformes ·{" "}
              {pattern.distributed?.length ?? 0} por trecho ·{" "}
              {pattern.thermal?.length ?? 0} ações térmicas ·{" "}
              {pattern.prescribed?.length ?? 0} movimentos prescritos
              {!!pattern.tributaryLoads?.length &&
                ` · ${pattern.tributaryLoads.length} em painéis de carga`}
              {project.slabs.length > 0 &&
                ` · ${pattern.pressure.length} pressões em laje`}
              {project.surfacePanels?.length
                ? ` · ${pattern.panelActions?.length ?? 0} ações em painéis espaciais. Edite as ações em Modelo → Painel espacial.`
                : ". Atribua as cargas pelo painel de propriedades."}
            </p>
            {!project.slabs.length && (
              <WindStrips
                project={project}
                strips={pattern.wind ?? []}
                onChange={(wind) =>
                  setPatterns(
                    patterns.map((item) =>
                      item.id === patternId ? { ...item, wind } : item,
                    ),
                  )
                }
              />
            )}
            <fieldset className="case-factors">
              <legend>Peso próprio automático</legend>
              <label>
                <input
                  type="checkbox"
                  aria-label="Ativar peso próprio no padrão"
                  checked={pattern.selfWeight.enabled}
                  onChange={(event) =>
                    setPatterns(
                      patterns.map((item) =>
                        item.id === patternId
                          ? {
                              ...item,
                              selfWeight: {
                                ...item.selfWeight,
                                enabled: event.target.checked,
                              },
                            }
                          : item,
                      ),
                    )
                  }
                />
                Considerar peso próprio neste padrão
              </label>
              {pattern.selfWeight.enabled && (
                <>
                  <label>
                    Direção global
                    <select
                      aria-label="Direção do peso próprio"
                      value={pattern.selfWeight.direction}
                      onChange={(event) =>
                        setPatterns(
                          patterns.map((item) =>
                            item.id === patternId
                              ? {
                                  ...item,
                                  selfWeight: {
                                    ...item.selfWeight,
                                    direction: event.target
                                      .value as typeof item.selfWeight.direction,
                                  },
                                }
                              : item,
                          ),
                        )
                      }
                    >
                      {(["-Z", "+Z", "-Y", "+Y", "-X", "+X"] as const).map(
                        (direction) => (
                          <option key={direction} value={direction}>
                            {direction}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <label>
                    Gravidade (m/s²)
                    <input
                      aria-label="Gravidade do peso próprio"
                      type="number"
                      min="0"
                      step="any"
                      value={pattern.selfWeight.gravity}
                      onChange={(event) =>
                        setPatterns(
                          patterns.map((item) =>
                            item.id === patternId
                              ? {
                                  ...item,
                                  selfWeight: {
                                    ...item.selfWeight,
                                    gravity: Number(event.target.value),
                                  },
                                }
                              : item,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    Multiplicador
                    <input
                      aria-label="Multiplicador do peso próprio"
                      type="number"
                      min="0"
                      step="any"
                      value={pattern.selfWeight.multiplier}
                      onChange={(event) =>
                        setPatterns(
                          patterns.map((item) =>
                            item.id === patternId
                              ? {
                                  ...item,
                                  selfWeight: {
                                    ...item.selfWeight,
                                    multiplier: Number(event.target.value),
                                  },
                                }
                              : item,
                          ),
                        )
                      }
                    />
                  </label>
                  <p>
                    Intensidades calculadas a partir da massa específica e da
                    geometria bruta. Para barras, q em N/m; para painéis, p em
                    N/m².
                  </p>
                  {selfWeight.members.length > 0 && (
                    <ul aria-label="Contribuições de peso próprio das barras">
                      {selfWeight.members.map((load) => (
                        <li key={load.memberId}>
                          {load.memberName}: ({formatSI(load.qx)},{" "}
                          {formatSI(load.qy)}, {formatSI(load.qz)}) N/m; total (
                          {formatSI(load.totalX)}, {formatSI(load.totalY)},{" "}
                          {formatSI(load.totalZ)}) N
                        </li>
                      ))}
                    </ul>
                  )}
                  {selfWeight.panels.map((load) => (
                    <p key={load.id}>
                      {load.name} · peso em XYZ ({formatSI(load.total.x)},{" "}
                      {formatSI(load.total.y)}, {formatSI(load.total.z)}) N
                    </p>
                  ))}
                  {selfWeight.slabs.map((load) => (
                    <p key={load.slabId}>
                      {load.slabName}: pZ = {formatSI(load.pz)} N/m²; total ={" "}
                      {formatSI(load.totalZ)} N
                    </p>
                  ))}
                  <strong>
                    Total do padrão (barras e painéis): (
                    {formatSI(selfWeightTotal.x)}, {formatSI(selfWeightTotal.y)}
                    , {formatSI(selfWeightTotal.z)}) N
                  </strong>
                  {selfWeight.warnings.map((warning) => (
                    <p key={warning} role="status" className="solver-error">
                      {warning}
                    </p>
                  ))}
                  <p>
                    Confira cargas manuais coincidentes e não ative o peso
                    próprio em mais de um padrão usado pelo mesmo caso.
                  </p>
                </>
              )}
            </fieldset>
          </div>
        ) : page === "envelopes" ? (
          <div className="load-definition-fields">
            <div className="definition-picker">
              {envelope && (
                <label>
                  Envelope para editar
                  <select
                    value={envelopeId}
                    onChange={(event) => {
                      setEnvelopeId(event.target.value);
                      setError("");
                    }}
                  >
                    {envelopes.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name || "Envelope sem nome"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                onClick={addEnvelope}
                disabled={!combinations.length || envelopes.length >= 100}
              >
                <Plus size={14} /> Novo envelope
              </button>
              {envelope && (
                <button type="button" onClick={removeEnvelope}>
                  <Trash2 size={14} /> Excluir envelope
                </button>
              )}
            </div>
            {envelope ? (
              <>
                <label>
                  Nome do envelope
                  <input
                    value={envelope.name}
                    maxLength={120}
                    onChange={(event) =>
                      updateEnvelope({ name: event.target.value })
                    }
                  />
                </label>
                <fieldset className="case-factors envelope-sources">
                  <legend>Combinações no envelope</legend>
                  {combinations.map((item) => (
                    <label key={item.id}>
                      <input
                        type="checkbox"
                        checked={envelope.combinationIds.includes(item.id)}
                        onChange={(event) =>
                          updateEnvelope({
                            combinationIds: event.target.checked
                              ? [...envelope.combinationIds, item.id]
                              : envelope.combinationIds.filter(
                                  (id) => id !== item.id,
                                ),
                          })
                        }
                      />
                      {item.name || "Combinação sem nome"}
                    </label>
                  ))}
                </fieldset>
              </>
            ) : (
              !combinations.length && (
                <p>Cadastre uma combinação linear para definir o envelope.</p>
              )
            )}
          </div>
        ) : (
          <div className="load-definition-fields">
            <div className="definition-picker">
              {definition && (
                <label>
                  {definitionLabel} para editar
                  <select
                    value={definitionId}
                    onChange={(event) => {
                      setDefinitionId(event.target.value);
                      setError("");
                    }}
                  >
                    {definitions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name || `${definitionLabel} sem nome`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button
                type="button"
                onClick={addDefinition}
                disabled={definitions.length >= 100}
              >
                <Plus size={14} />
                {editingCase ? "Novo caso" : "Nova combinação"}
              </button>
              {definition && (
                <button
                  type="button"
                  onClick={removeDefinition}
                  disabled={editingCase && cases.length <= 1}
                >
                  <Trash2 size={14} />
                  {editingCase ? "Excluir caso" : "Excluir combinação"}
                </button>
              )}
            </div>
            {!editingCase &&
              (project.slabs.length ? (
                <p className="help">
                  Para lajes isoladas, os resultados são consultados por caso
                  estático. O gerador de famílias está disponível para pórticos
                  planos e espaciais.
                </p>
              ) : (
                <button type="button" onClick={() => setGeneratorOpen(true)}>
                  Gerar famílias ELU/ELS
                </button>
              ))}
            {definition ? (
              <>
                {definition.generation && (
                  <p className="help">
                    Família {definition.generation.kind} · Origem da proposta:{" "}
                    {definition.generation.source}.
                    {!sameFormula(
                      {
                        ...resultCombinations.find(
                          (c) => c.id === definition.id,
                        )!,
                        name: definition.generation.suggested.name,
                      },
                      definition.generation.suggested,
                    ) && " Os fatores desta linha foram editados pelo usuário."}
                  </p>
                )}
                <label>
                  {editingCase ? "Nome do caso" : "Nome da combinação"}
                  <input
                    value={definition.name}
                    maxLength={120}
                    onChange={(event) =>
                      updateDefinition({ name: event.target.value })
                    }
                  />
                </label>
                <fieldset className="case-factors">
                  <legend>
                    {editingCase
                      ? "Padrões e fatores do caso"
                      : "Casos e fatores da combinação"}
                  </legend>
                  <p>
                    {editingCase
                      ? "O caso estático aplica cada padrão multiplicado pelo fator informado."
                      : "A combinação soma os resultados dos casos estáticos, ponderados pelos fatores abaixo."}
                  </p>
                  {definition.factors.map((item, index) => (
                    <div className="guide-row" key={index}>
                      <label>
                        {sourceLabel}
                        <select
                          aria-label={`${sourceLabel} da parcela ${index + 1}`}
                          value={item.sourceId}
                          onChange={(event) =>
                            updateFactor(index, {
                              ...item,
                              sourceId: event.target.value,
                            })
                          }
                        >
                          {sources
                            .filter(
                              (source) =>
                                editingCase ||
                                source.id === item.sourceId ||
                                definition.factors.every(
                                  (f) => f.sourceId !== source.id,
                                ),
                            )
                            .map((source) => (
                              <option key={source.id} value={source.id}>
                                {source.name || `${sourceLabel} sem nome`}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Fator
                        <input
                          aria-label={`Fator da parcela ${index + 1}`}
                          inputMode="decimal"
                          value={item.factor}
                          onChange={(event) =>
                            updateFactor(index, {
                              ...item,
                              factor: event.target.value,
                            })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        aria-label={`Remover parcela ${index + 1}`}
                        disabled={definition.factors.length <= 1}
                        onClick={() =>
                          updateDefinition({
                            factors: definition.factors.filter(
                              (_, i) => i !== index,
                            ),
                          })
                        }
                      >
                        Remover
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    disabled={!availableSource}
                    onClick={() => {
                      if (availableSource)
                        updateDefinition({
                          factors: [
                            ...definition.factors,
                            { sourceId: availableSource.id, factor: "1" },
                          ],
                        });
                    }}
                  >
                    <Plus size={14} />
                    Adicionar parcela
                  </button>
                </fieldset>
              </>
            ) : (
              <p>
                Crie uma combinação para somar os resultados de casos estáticos.
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="launch-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="primary">
            Aplicar definições
          </button>
        </div>
      </form>
    </dialog>
  );
}
