import { scale } from "../domain/geometry";
import type {
  ModalCase,
  ResponseSpectrum,
  SpectrumCase,
} from "../domain/model";
import { querySpectrum } from "../domain/responseSpectrum";
import { memberForceComponents, type MemberForces } from "./combinations";
import { isCurrentDampingApplication } from "./modalDamping";
import {
  modalMassSamples,
  modalMotion,
  modalParticipation,
  repeatedModeGroups,
} from "./modalParticipation";
import type { ModalResult, Mode } from "./modalResult";
import { reactionComponents } from "./nodalResults";
import {
  exportOofemModeRecovery,
  type AnalysisResult,
  type Displacement,
  type Reaction,
  type Station,
} from "./oofem";
import { supportDofs } from "../domain/supports";

type Oscillation = { omega: number; damping: number };

// Der Kiureghian's CQC coefficient for viscously damped modes.
// Order the pair to keep the frequency ratio in (0, 1].
export function cqcCorrelation(a: Oscillation, b: Oscillation): number {
  if (
    [a, b].some(
      ({ omega, damping }) =>
        !Number.isFinite(omega) || omega <= 0 || !(damping > 0 && damping < 1),
    )
  )
    throw new Error("A CQC requer frequências positivas e 0 < ζ < 1.");
  const [fast, slow] = a.omega >= b.omega ? [a, b] : [b, a];
  const r = slow.omega / fast.omega;
  const x = fast.damping,
    y = slow.damping;
  if (r === 1) {
    const ratio = Math.min(x, y) / Math.max(x, y);
    return (2 * Math.sqrt(ratio)) / (1 + ratio);
  }
  const detuning = (1 - r) * (1 + r);
  const numerator = 8 * Math.sqrt(x) * Math.sqrt(y) * (x + r * y) * r ** 1.5;
  const denominator =
    detuning ** 2 + 4 * x * y * r * (1 + r * r) + 4 * (x * x + y * y) * r * r;
  return Math.min(1, numerator / denominator);
}

export function spectrumWeights(
  method: SpectrumCase["method"],
  modes: readonly Oscillation[],
) {
  return modes
    .flatMap((a, i) =>
      modes.slice(i + 1).map((b, j) => ({
        i,
        j: i + j + 1,
        value: method === "CQC" ? cqcCorrelation(a, b) : 0,
      })),
    )
    .filter(({ value }) => value !== 0);
}

export function spectralMaximum(
  values: readonly number[],
  weights: ReturnType<typeof spectrumWeights>,
) {
  const magnitude = Math.max(0, ...values.map(Math.abs));
  if (!Number.isFinite(magnitude))
    throw new Error("Resposta espectral não finita.");
  if (magnitude === 0) return 0;
  const terms = values.map((value) => value / magnitude);
  let variance = terms.reduce((sum, value) => sum + value * value, 0);
  for (const { i, j, value } of weights)
    variance += 2 * value * terms[i] * terms[j];
  if (variance < -64 * Number.EPSILON * terms.length ** 2)
    throw new Error("A correlação modal produziu variância negativa.");
  const maximum = magnitude * Math.sqrt(Math.max(0, variance));
  if (!Number.isFinite(maximum))
    throw new Error("Resposta espectral fora do intervalo numérico.");
  return maximum;
}

type ModeReading = Oscillation & {
  number: number;
  period: number;
  factor: number;
  acceleration: number;
  selectedMassRatio: number;
};

export function prepareSpectrumResponse(
  result: ModalResult,
  currentModalCase: ModalCase,
  spectrum: ResponseSpectrum,
  spectralCase: SpectrumCase,
) {
  if (
    result.input.caseId !== spectralCase.modalCaseId ||
    currentModalCase.id !== spectralCase.modalCaseId
  )
    throw new Error("Calcule os modos do caso modal selecionado.");
  if (spectrum.id !== spectralCase.spectrumId)
    throw new Error(
      "O espectro selecionado não corresponde ao caso espectral.",
    );
  const { direction, method } = spectralCase;
  const mass = modalMassSamples(result.input);
  const participation = modalParticipation(result, mass).find(
    ({ axis }) => axis === direction,
  );
  if (!participation?.denominator)
    throw new Error(
      `A direção ${direction.toUpperCase()} tem massa ativa nula ou indisponível.`,
    );
  const requested = spectralCase.modes.length
    ? spectralCase.modes
    : result.modes.map(({ number }) => number);
  const unavailable = requested.filter(
    (number) => !result.modes.some((mode) => mode.number === number),
  );
  if (unavailable.length)
    throw new Error(`Os modos ${unavailable.join(", ")} não foram calculados.`);
  const applied = result.damping;
  if (
    spectralCase.damping === "modal" &&
    (!applied ||
      !isCurrentDampingApplication(applied, currentModalCase, result.revision))
  )
    throw new Error(
      "Aplique a definição atual de amortecimento ao caso modal antes de usá-la.",
    );

  const selected = new Set(requested);
  let coverage = 0;
  const modes = result.modes
    .filter(({ number }) => selected.has(number))
    .map((mode): ModeReading => {
      const { number, omega, period, eigenvalue } = mode;
      if (!(omega > 0) || !(eigenvalue > 0) || !Number.isFinite(period))
        throw new Error(
          `O modo ${number} é rígido ou tem frequência inválida.`,
        );
      const sample = querySpectrum(spectrum, period);
      if (sample.status !== "ok")
        throw new Error(
          `O período do modo ${number} está fora do intervalo de ${sample.minimum} a ${sample.maximum} s do espectro.`,
        );
      if (!Number.isFinite(sample.acceleration))
        throw new Error(
          `A pseudoaceleração escalada do modo ${number} excede o intervalo numérico.`,
        );
      const damping =
        spectralCase.damping === "modal"
          ? (applied?.modes.find((row) => row.number === number)?.ratio ?? NaN)
          : spectrum.dampingRatio;
      if (
        !(damping > 0 && damping < 1) ||
        Math.abs(damping - spectrum.dampingRatio) > 1e-8
      )
        throw new Error(
          `Amortecimento do modo ${number} incompatível com ζ = ${spectrum.dampingRatio * 100}% do espectro. Selecione um espectro compatível ou o amortecimento do espectro.`,
        );
      const { factor, ratio } = participation.rows.find(
        (row) => row.number === number,
      )!;
      coverage += ratio!;
      return {
        number,
        period,
        omega,
        damping,
        factor,
        acceleration: sample.acceleration,
        selectedMassRatio: ratio!,
      };
    });
  if (!modes.length) throw new Error("Selecione ao menos um modo calculado.");
  const groups = repeatedModeGroups(result).filter((group) =>
    group.some((n) => selected.has(n)),
  );
  const warnings = groups.flatMap((group) => {
    const numbers = group.join(", ");
    const partial = group.some((n) => !selected.has(n));
    return [
      ...(partial
        ? [
            `A seleção inclui apenas parte dos modos de frequência coincidente ou próxima (${numbers}).`,
          ]
        : []),
      ...(method === "SRSS"
        ? [
            `A SRSS considera os modos ${numbers} descorrelacionados, mesmo com frequências coincidentes ou próximas.`,
          ]
        : []),
    ];
  });
  return {
    spectralCase: structuredClone(spectralCase),
    modalCaseName: currentModalCase.name,
    modalRevision: result.revision,
    dampingRevision:
      spectralCase.damping === "modal"
        ? applied?.definition.revision
        : undefined,
    spectrum: { id: spectrum.id, name: spectrum.name, source: spectrum.source },
    modes,
    coverage,
    activeMass: participation.denominator,
    warnings,
    weights: spectrumWeights(method, modes),
    recover(number: number) {
      const mode = result.modes.find((row) => row.number === number)!;
      const motion = modalMotion(result, mode);
      const forces = mass
        .apply(motion)
        .map(({ translation, rotation }, index) => ({
          node: result.input.nodes[index].number,
          force: scale(translation, mode.eigenvalue),
          moment: scale(rotation, mode.eigenvalue),
        }));
      return exportOofemModeRecovery(result.input, forces);
    },
    checkRecovered(number: number, recovered: AnalysisResult) {
      const mode: Mode = result.modes.find((row) => row.number === number)!;
      for (const [id, shape] of Object.entries(mode.physical))
        for (const dof of supportDofs) {
          const recoveredValue =
            recovered.displacements[id]?.[dof] *
            (dof.startsWith("r") ? result.length : 1);
          if (
            !Number.isFinite(recoveredValue) ||
            Math.abs(recoveredValue - shape[dof]) > 5e-4
          )
            throw new Error(
              `A recuperação elástica do modo ${number} divergiu da forma modal em ${id}, ${dof.toUpperCase()}.`,
            );
        }
    },
  };
}

export type SpectrumPlan = ReturnType<typeof prepareSpectrumResponse>;
type ModalRecovery = Pick<
  AnalysisResult,
  "displacements" | "reactions" | "members"
>;

export interface SpectrumResult {
  kind: "response-spectrum";
  spectralCase: SpectrumCase;
  modalCaseName: string;
  modalRevision: number;
  dampingRevision?: string;
  spectrum: SpectrumPlan["spectrum"];
  modes: readonly ModeReading[];
  coverage: number;
  activeMass: number;
  warnings: readonly string[];
  nodalMagnitudes: {
    nodeId: string;
    displacement: Displacement;
    reaction?: Omit<Reaction, "nodeId">;
  }[];
  memberMagnitudes: {
    memberId: string;
    stations: (Pick<Station, "t" | "side"> & MemberForces)[];
  }[];
}

export function finishSpectrumResponse(
  plan: SpectrumPlan,
  recovery: ReadonlyMap<number, ModalRecovery>,
): SpectrumResult {
  const terms = plan.modes.map((mode) => {
    const response = recovery.get(mode.number);
    if (!response)
      throw new Error(`Recuperação ausente para o modo ${mode.number}.`);
    return {
      response,
      scale: (mode.factor * mode.acceleration) / mode.omega ** 2,
      reactions: new Map(
        response.reactions.map(({ nodeId, ...values }) => [nodeId, values]),
      ),
    };
  });
  const first = terms[0];
  function componentMagnitudes<K extends string>(
    keys: readonly K[],
    values: (term: (typeof terms)[number]) => Record<K, number> | undefined,
  ) {
    const vectors = terms.map((term) => ({ ...term, values: values(term) }));
    return Object.fromEntries(
      keys.map((key) => [
        key,
        spectralMaximum(
          vectors.map(({ scale, values }) => scale * (values?.[key] ?? NaN)),
          plan.weights,
        ),
      ]),
    ) as Record<K, number>;
  }
  const nodalMagnitudes = Object.keys(first.response.displacements).map(
    (nodeId) => ({
      nodeId,
      displacement: componentMagnitudes(
        supportDofs,
        ({ response }) => response.displacements[nodeId],
      ),
      ...(first.reactions.has(nodeId)
        ? {
            reaction: componentMagnitudes(reactionComponents, ({ reactions }) =>
              reactions.get(nodeId),
            ),
          }
        : {}),
    }),
  );
  const memberMagnitudes = Object.entries(first.response.members).map(
    ([memberId, stations]) => ({
      memberId,
      stations: stations.map(({ t, side }, i) => ({
        t,
        side,
        ...componentMagnitudes(memberForceComponents, ({ response }) => {
          const station = response.members[memberId]?.[i];
          return station?.t === t && station.side === side
            ? station
            : undefined;
        }),
      })),
    }),
  );
  const {
    spectralCase,
    modalCaseName,
    modalRevision,
    dampingRevision,
    spectrum,
    modes,
    coverage,
    activeMass,
    warnings,
  } = plan;
  return {
    kind: "response-spectrum",
    spectralCase,
    modalCaseName,
    modalRevision,
    dampingRevision,
    spectrum,
    modes,
    coverage,
    activeMass,
    warnings,
    nodalMagnitudes,
    memberMagnitudes,
  };
}
