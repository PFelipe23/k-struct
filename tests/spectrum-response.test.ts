import { describe, expect, it } from "vitest";
import {
  parseProject,
  serializeProject,
  type Project,
  type ResponseSpectrum,
  type SpectrumCase,
} from "../src/domain/model";
import { parseModalOutput } from "../src/solver/modalResult";
import { applyModalDamping } from "../src/solver/modalDamping";
import { exportOofemModal, parseOofemOutput } from "../src/solver/oofem";
import {
  cqcCorrelation,
  finishSpectrumResponse,
  prepareSpectrumResponse,
  spectralMaximum,
  spectrumWeights,
} from "../src/solver/spectrumResponse";
import { oscillator, shearFrame } from "./fixtures/modal";
import { runDeckWithLog } from "./fixtures/solve-oofem";

const spectrum: ResponseSpectrum = {
  id: "S",
  name: "Patamar de referência",
  source: "Referência analítica",
  ordinateKind: "pseudo-acceleration",
  ordinateUnit: "m/s²",
  dampingRatio: 0.05,
  scaleFactor: 1,
  gravity: 9.80665,
  points: [
    { period: 0, ordinate: 2 },
    { period: 10, ordinate: 2 },
  ],
};
const spectralCase: SpectrumCase = {
  id: "RS",
  name: "Resposta em X",
  modalCaseId: "MODAL",
  spectrumId: spectrum.id,
  direction: "x",
  damping: "spectrum",
  method: "CQC",
  modes: [],
};

function impulseCorrelation(
  a: { omega: number; damping: number },
  b: typeof a,
) {
  // Integrate independently the product of two causal oscillator impulse responses.
  const integral = (p: typeof a, q: typeof a) => {
    const decay = p.omega * p.damping + q.omega * q.damping;
    const x = p.omega * Math.sqrt(1 - p.damping ** 2);
    const y = q.omega * Math.sqrt(1 - q.damping ** 2);
    return (
      (decay / (decay ** 2 + (x - y) ** 2) -
        decay / (decay ** 2 + (x + y) ** 2)) /
      (2 * x * y)
    );
  };
  return integral(a, b) / Math.sqrt(integral(a, a) * integral(b, b));
}

describe("combinação espectral", () => {
  it("combina 3 e 4 por SRSS e preserva o sinal dos termos cruzados na CQC", () => {
    const a = { omega: 5, damping: 0.05 };
    for (const b of [
      { omega: 5.1, damping: 0.05 },
      { omega: 20, damping: 0.08 },
    ]) {
      const reference = impulseCorrelation(a, b);
      expect(cqcCorrelation(a, b)).toBeCloseTo(reference, 13);
      expect(cqcCorrelation(b, a)).toBeCloseTo(reference, 13);
      expect(spectralMaximum([3, 4], spectrumWeights("SRSS", [a, b]))).toBe(5);
      const cqc = spectrumWeights("CQC", [a, b]);
      expect(spectralMaximum([3, 4], cqc)).toBeCloseTo(
        Math.sqrt(25 + 24 * reference),
        13,
      );
      expect(spectralMaximum([3, -4], cqc)).toBeCloseTo(
        Math.sqrt(25 - 24 * reference),
        13,
      );
    }
    expect(cqcCorrelation(a, a)).toBe(1);
    expect(spectralMaximum([3, -3], spectrumWeights("CQC", [a, a]))).toBe(0);
    expect(() => cqcCorrelation(a, { ...a, damping: 0 })).toThrow("0 < ζ < 1");
  });

  it("migra as variantes v33 de massa e de espectro e reabre um caso v36", () => {
    const project = oscillator();
    const {
      modalCases: _modalCases,
      massSources,
      responseSpectra: _spectra,
      ...base
    } = project;
    for (const legacy of [{ massSources }, { responseSpectra: [spectrum] }]) {
      const parsed = parseProject(
        JSON.stringify({ ...base, ...legacy, schemaVersion: 33 }),
      );
      expect(parsed.schemaVersion).toBe(36);
      expect(parsed.massSources).toEqual(legacy.massSources);
      expect(parsed.responseSpectra).toEqual(legacy.responseSpectra ?? []);
    }
    project.responseSpectra = [spectrum];
    project.spectrumCases = [spectralCase];
    expect(parseProject(serializeProject(project)).spectrumCases).toEqual([
      spectralCase,
    ]);
  });
});

const executable = process.env.OOFEM_BIN;
function eigen(project: Project) {
  const input = exportOofemModal(project, "MODAL");
  const { output, stdout } = runDeckWithLog(input.deck, executable!);
  return parseModalOutput(output, stdout, input, 42);
}
function solve(plan: ReturnType<typeof prepareSpectrumResponse>) {
  const responses = new Map(
    plan.modes.map(({ number }) => {
      const input = plan.recover(number);
      const raw = runDeckWithLog(input.deck, executable!).output;
      const recovered = parseOofemOutput(raw, input);
      plan.checkRecovered(number, recovered);
      return [number, recovered] as const;
    }),
  );
  return finishSpectrumResponse(plan, responses);
}

it.skipIf(!executable)(
  "recupera 50 mm e cortante elástico de 2 kN para um GDL pelos dois métodos",
  () => {
    const project = oscillator();
    const modal = eigen(project);
    for (const method of ["SRSS", "CQC"] as const) {
      const result = solve(
        prepareSpectrumResponse(modal, project.modalCases![0], spectrum, {
          ...spectralCase,
          method,
        }),
      );
      expect(result.kind).toBe("response-spectrum");
      expect(result.coverage).toBeCloseTo(1, 13);
      expect(result.nodalMagnitudes[0].displacement.ux).toBeCloseTo(0.05, 10);
      expect(result.nodalMagnitudes[0].reaction?.fx).toBeCloseTo(2000, 6);
    }
    expect(() =>
      prepareSpectrumResponse(
        modal,
        project.modalCases![0],
        {
          ...spectrum,
          points: [
            { period: 0, ordinate: 2 },
            { period: 0.1, ordinate: 2 },
          ],
        },
        spectralCase,
      ),
    ).toThrow("fora do intervalo");
    expect(() =>
      prepareSpectrumResponse(modal, project.modalCases![0], spectrum, {
        ...spectralCase,
        modes: [2],
      }),
    ).toThrow("não foram calculados");
    expect(() =>
      prepareSpectrumResponse(modal, project.modalCases![0], spectrum, {
        ...spectralCase,
        damping: "modal",
      }),
    ).toThrow("Aplique a definição atual");
    for (const ratio of [0.05, 0.08]) {
      const configured = {
        ...project.modalCases![0],
        damping: { kind: "direct" as const, revision: "REV", ratios: [ratio] },
      };
      modal.damping = applyModalDamping(modal, configured);
      const prepare = () =>
        prepareSpectrumResponse(modal, configured, spectrum, {
          ...spectralCase,
          damping: "modal",
        });
      if (ratio === 0.05) expect(prepare().dampingRevision).toBe("REV");
      else expect(prepare).toThrow("incompatível");
    }
  },
);

it.skipIf(!executable)(
  "recupera esforços de barra e é invariante a escala e sinal da forma modal",
  () => {
    const project = shearFrame();
    const modal = eigen(project);
    const plan = prepareSpectrumResponse(
      modal,
      project.modalCases![0],
      spectrum,
      spectralCase,
    );
    const baseline = solve(plan);
    expect(baseline.coverage).toBeGreaterThan(0.999);
    expect(baseline.memberMagnitudes[0].stations[0].v).toBeGreaterThan(1000);
    const ideal = [1, -1].map((sign) => {
      const lambda = 20 * (3 + sign * Math.sqrt(5));
      const u2 = 2 - lambda / 40;
      const gamma = (1 + u2) / (1 + u2 ** 2);
      return {
        omega: Math.sqrt(lambda),
        damping: 0.05,
        shear: (40000 * gamma * 2) / lambda,
      };
    });
    const [a, b] = ideal;
    const referenceShear = Math.sqrt(
      a.shear ** 2 +
        b.shear ** 2 +
        2 * impulseCorrelation(a, b) * a.shear * b.shear,
    );
    expect(
      baseline.memberMagnitudes[0].stations[0].v / referenceShear,
    ).toBeCloseTo(1, 3);
    expect(
      baseline.memberMagnitudes[0].stations[0].m / (referenceShear * 1.5),
    ).toBeCloseTo(1, 3);
    const scaled = structuredClone(modal);
    for (const [i, mode] of scaled.modes.entries()) {
      for (const q of Object.values(mode.shape))
        for (const component of Object.keys(q) as (keyof typeof q)[])
          q[component] *= i === 0 ? -2 : 3;
    }
    const again = solve(
      prepareSpectrumResponse(
        scaled,
        project.modalCases![0],
        spectrum,
        spectralCase,
      ),
    );
    expect(again.coverage).toBeCloseTo(baseline.coverage, 12);
    expect(again.nodalMagnitudes[2].displacement.ux).toBeCloseTo(
      baseline.nodalMagnitudes[2].displacement.ux,
      7,
    );
    expect(
      again.memberMagnitudes[0].stations[0].m /
        baseline.memberMagnitudes[0].stations[0].m,
    ).toBeCloseTo(1, 6);
  },
);
