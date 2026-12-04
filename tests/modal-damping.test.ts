import { describe, expect, it } from "vitest";
import {
  parseProject,
  sameAnalysisModel,
  sameUndampedProject,
  serializeProject,
  type ModalCase,
  type ModalDamping,
} from "../src/domain/model";
import {
  applyModalDamping,
  calibrateRayleigh,
  isCurrentDampingApplication,
  rayleighRatio,
  rayleighUsage,
} from "../src/solver/modalDamping";
import { parseModalOutput } from "../src/solver/modalResult";
import { exportOofemModal } from "../src/solver/oofem";
import { oscillator } from "./fixtures/modal";
import { runDeck, runDeckWithLog } from "./fixtures/solve-oofem";

const rayleigh: Extract<ModalDamping, { kind: "rayleigh" }> = {
  kind: "rayleigh",
  revision: "amortecimento-de-referencia",
  points: [
    { omega: 4, ratio: 0.05 },
    { omega: 16, ratio: 0.05 },
  ],
};

describe("amortecimento no caso modal", () => {
  it("calibra em rad/s e Hz e mantém a solução ao inverter os pontos", () => {
    const radians = calibrateRayleigh(rayleigh);
    expect(radians.alpha).toBeCloseTo(0.32, 13);
    expect(radians.beta).toBeCloseTo(0.005, 13);
    expect(radians.interval).toEqual([4, 16]);
    expect(rayleighRatio(radians, 8)).toBeCloseTo(0.04, 13);
    const omega = (hz: number) => hz * 2 * Math.PI;
    const reentered = calibrateRayleigh({
      ...rayleigh,
      points: [
        { omega: omega(2.5464790894703255), ratio: 0.05 },
        { omega: omega(0.6366197723675814), ratio: 0.05 },
      ],
    });
    expect(reentered.alpha).toBeCloseTo(radians.alpha, 13);
    expect(reentered.beta).toBeCloseTo(radians.beta, 13);
  });

  it("diagnostica frequências inválidas, calibração singular e extrapolação negativa", () => {
    for (const omega of [0, -2, Infinity, NaN])
      expect(() =>
        calibrateRayleigh({
          ...rayleigh,
          points: [{ omega, ratio: 0.05 }, rayleigh.points[1]],
        }),
      ).toThrow("maiores que zero");
    for (const omega of [16, 16 - 1e-11])
      expect(() =>
        calibrateRayleigh({
          ...rayleigh,
          points: [{ omega, ratio: 0.05 }, rayleigh.points[1]],
        }),
      ).toThrow("coincidentes");
    expect(() =>
      calibrateRayleigh({
        ...rayleigh,
        points: [{ omega: 4, ratio: -0.05 }, rayleigh.points[1]],
      }),
    ).toThrow("não negativos");
    const calibration = calibrateRayleigh({
      ...rayleigh,
      points: [{ omega: 4, ratio: 0 }, rayleigh.points[1]],
    });
    expect(calibration.alpha).toBeLessThan(0);
    expect(rayleighUsage(calibration, []).error).toBeNull();
    expect(
      rayleighUsage(calibration, [{ number: 1, omega: 2 }]).error,
    ).toContain("negativo");
    expect(
      rayleighUsage(calibration, [{ number: 1, omega: 32 }]).error,
    ).toBeNull();
  });

  it("migra v34, conserva a configuração e mantém inalterados os dois problemas não amortecidos", () => {
    const original = oscillator();
    const old = parseProject(
      JSON.stringify({ ...original, schemaVersion: 34 }),
    );
    expect(old).toEqual(original);
    const edited = structuredClone(old);
    edited.modalCases![0].damping = rayleigh;
    expect(parseProject(serializeProject(edited))).toEqual(edited);
    expect(sameAnalysisModel(old, edited)).toBe(true);
    expect(sameUndampedProject(old, edited)).toBe(true);
    expect(exportOofemModal(original, "MODAL").deck).toBe(
      exportOofemModal(edited, "MODAL").deck,
    );
    edited.modalCases![0].modes += 1;
    expect(sameUndampedProject(old, edited)).toBe(false);
  });
});

const executable = process.env.OOFEM_BIN;

function positivePeaks(output: string, dt: number) {
  const displacements = [
    ...output.matchAll(
      /Output for time \S+, solution step number (\d+)[\s\S]*?^Node\s+1\s+\(\s*1\):\s+dof\s+1\s+d\s+(\S+)/gm,
    ),
  ].map(([, step, displacement]) => ({
    t: Number(step) * dt,
    u: Number(displacement),
  }));
  expect(displacements).toHaveLength(900);
  expect(displacements.every(({ u }) => Number.isFinite(u))).toBe(true);
  return displacements.filter(
    ({ u }, i) =>
      i > 0 &&
      i < displacements.length - 1 &&
      u > 0 &&
      u > displacements[i - 1].u &&
      u > displacements[i + 1].u,
  );
}

function freeDecayDeck(
  eigenDeck: string,
  alpha: number,
  beta: number,
  dt: number,
) {
  return eigenDeck
    .replace(
      /^EigenValueDynamic .*$/m,
      `NonLinearDynamic nsteps 900 deltat ${dt} eta ${alpha} delta ${beta}`,
    )
    .replace(/\bnic 0\b/, "nic 1")
    .replace(
      /^ConstantFunction /m,
      "InitialCondition 1 f 0.01 dfdt 0 d2fdt2 -0.64 dofs 1 1 set 2\nConstantFunction ",
    );
}

it.skipIf(!executable)(
  "confere os picos de decaimento livre no OOFEM 3.0 com Rayleigh, ζ por modo e zero",
  () => {
    const project = oscillator(1000, [64000]);
    const modalCase = project.modalCases![0];
    const input = exportOofemModal(project, modalCase.id);
    const { output, stdout } = runDeckWithLog(input.deck, executable!);
    const result = parseModalOutput(output, stdout, input, 12);
    expect(result.modes[0].omega).toBeCloseTo(8, 10);
    for (const [damping, expected] of [
      [rayleigh, 0.04],
      [{ kind: "direct", revision: "manual", ratios: [0.12] }, 0.12],
      [{ kind: "direct", revision: "zero", ratios: [0] }, 0],
    ] satisfies [ModalDamping, number][]) {
      const configured: ModalCase = { ...modalCase, damping };
      const applied = applyModalDamping(result, configured);
      const [mode] = applied.modes;
      expect(mode.ratio).toBeCloseTo(expected, 12);
      expect(applied.definition).toEqual(damping);
      expect(isCurrentDampingApplication(applied, configured, 12)).toBe(true);
      expect(isCurrentDampingApplication(applied, configured, 13)).toBe(false);
      expect(
        isCurrentDampingApplication(
          applied,
          { ...configured, damping: { ...damping, revision: "outra" } },
          12,
        ),
      ).toBe(false);
      // Em um GDL, C/M = 2ζω; eta e delta são os coeficientes de M e K no OOFEM.
      const alpha = applied.calibration?.alpha ?? 2 * mode.omega * mode.ratio;
      const beta = applied.calibration?.beta ?? 0;
      const dt = 0.002;
      const history = runDeck(
        freeDecayDeck(input.deck, alpha, beta, dt),
        executable!,
      );
      const peaks = positivePeaks(history, dt);
      expect(peaks).toHaveLength(2);
      const [a, b] = peaks;
      const dampedScale = Math.sqrt(1 - expected ** 2);
      const period = (2 * Math.PI) / (8 * dampedScale);
      const decrement = (2 * Math.PI * expected) / dampedScale;
      expect(Math.abs(b.t - a.t - period)).toBeLessThan(dt);
      expect(Math.abs(Math.log(a.u / b.u) - decrement)).toBeLessThan(2e-4);
      expect(Math.abs(a.u - 0.01 * Math.exp(-decrement))).toBeLessThan(7e-6);
    }
    expect(() =>
      applyModalDamping(result, {
        ...modalCase,
        modes: 2,
        damping: { kind: "direct", revision: "incompleto", ratios: [0] },
      }),
    ).toThrow("modos solicitados: 2");
  },
);
