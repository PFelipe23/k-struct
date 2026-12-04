import type { ModalCase, ModalDamping } from "../domain/model";
import type { ModalResult } from "./modalResult";

type RayleighDefinition = Extract<ModalDamping, { kind: "rayleigh" }>;
type ModalFrequency = Pick<ModalResult["modes"][number], "number" | "omega">;
export type RayleighCalibration = {
  alpha: number;
  beta: number;
  interval: [number, number];
};

export function calibrateRayleigh({
  points,
}: RayleighDefinition): RayleighCalibration {
  const [low, high] = [...points].sort((a, b) => a.omega - b.omega);
  if ([low, high].some(({ omega }) => !Number.isFinite(omega) || omega <= 0))
    throw new Error(
      "As duas frequências de Rayleigh devem ser finitas e maiores que zero.",
    );
  if ([low, high].some(({ ratio }) => !Number.isFinite(ratio) || ratio < 0))
    throw new Error(
      "Os dois percentuais de amortecimento devem ser finitos e não negativos.",
    );

  const r = low.omega / high.omega;
  if (1 - r <= 1e-10)
    throw new Error(
      "As frequências de Rayleigh são coincidentes ou próximas demais.",
    );
  const span = (1 - r) * (1 + r);
  const alpha = low.omega * ((low.ratio - r * high.ratio) / span) * 2;
  const beta = ((high.ratio - r * low.ratio) / span / high.omega) * 2;
  if (!Number.isFinite(alpha) || !Number.isFinite(beta))
    throw new Error("Os coeficientes de Rayleigh excedem a precisão numérica.");
  return { alpha, beta, interval: [low.omega, high.omega] };
}

export function rayleighRatio(
  { alpha, beta }: RayleighCalibration,
  omega: number,
) {
  const mass = alpha / 2 / omega;
  const stiffness = (beta / 2) * omega;
  const ratio = mass + stiffness;
  return ratio < 0 &&
    -ratio <=
      16 * Number.EPSILON * Math.max(Math.abs(mass), Math.abs(stiffness))
    ? 0
    : ratio;
}

export function rayleighUsage(
  calibration: RayleighCalibration,
  modes: readonly ModalFrequency[],
) {
  const [low, high] = calibration.interval;
  const interval = [
    Math.min(low, ...modes.map(({ omega }) => omega)),
    Math.max(high, ...modes.map(({ omega }) => omega)),
  ] as const;
  // 2ωζ = α + βω². Conferir as extremidades basta para garantir o sinal no intervalo.
  const ratios = interval.map((omega) => rayleighRatio(calibration, omega));
  const finite = ratios.every((ratio) => Number.isFinite(ratio * 100));
  const error = !finite
    ? "O amortecimento no intervalo de uso excede a precisão numérica."
    : ratios.some((ratio) => ratio < 0)
      ? "A curva gera amortecimento negativo no intervalo de uso. Ajuste os pontos para abranger os modos calculados."
      : null;
  return { interval, finite, error };
}

export function missingDampingModes(
  ratios: readonly (number | null)[],
  requested: number,
) {
  return Array.from({ length: requested }, (_, i) => i + 1).filter(
    (number) => ratios[number - 1] == null,
  );
}

export type ModalDampingApplication = ReturnType<typeof applyModalDamping>;

export function applyModalDamping(result: ModalResult, modalCase: ModalCase) {
  if (result.input.caseId !== modalCase.id)
    throw new Error("Os modos calculados pertencem a outro caso modal.");
  const { damping } = modalCase;
  if (!damping) throw new Error("Salve uma definição de amortecimento.");
  const calibration =
    damping.kind === "rayleigh" ? calibrateRayleigh(damping) : null;
  if (calibration) {
    const { error } = rayleighUsage(calibration, result.modes);
    if (error) throw new Error(error);
  }
  if (damping.kind === "direct") {
    const missing = missingDampingModes(damping.ratios, modalCase.modes);
    if (missing.length)
      throw new Error(
        `Informe ζ para os modos solicitados: ${missing.join(", ")}.`,
      );
  }
  return {
    caseId: modalCase.id,
    modalRevision: result.revision,
    definition: structuredClone(damping),
    calibration,
    modes: result.modes.map(({ number, omega }) => ({
      number,
      omega,
      ratio:
        damping.kind === "direct"
          ? damping.ratios[number - 1]
          : rayleighRatio(calibration!, omega),
    })),
  };
}

export function isCurrentDampingApplication(
  application: ModalDampingApplication,
  modalCase: ModalCase,
  modalRevision: number,
) {
  return (
    application.caseId === modalCase.id &&
    application.modalRevision === modalRevision &&
    application.definition.revision === modalCase.damping?.revision
  );
}
