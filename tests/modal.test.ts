import { describe, expect, it } from "vitest";
import {
  beamExample,
  parseProject,
  serializeProject,
  sameAnalysisModel,
} from "../src/domain/model";
import { sectionProperties } from "../src/domain/sections";
import { exportOofem, exportOofemModal } from "../src/solver/oofem";
import { parseModalOutput } from "../src/solver/modalResult";
import { oscillator, shearFrame } from "./fixtures/modal";

import { runDeckWithLog } from "./fixtures/solve-oofem";

function solve(p: ReturnType<typeof oscillator>) {
  const input = exportOofemModal(p, "MODAL");
  const { output, stdout: log } = runDeckWithLog(
    input.deck,
    process.env.OOFEM_BIN!,
  );
  return { result: parseModalOutput(output, log, input, 7), output, log };
}

it("persiste casos e fontes e conserva a entrada estática", () => {
  const p = beamExample();
  const original = exportOofem(p, "EL").deck;
  const snapshot = structuredClone(p);
  const fixture = oscillator();
  p.massSources = [{ ...fixture.massSources![0], nodalMasses: [] }];
  p.modalCases = fixture.modalCases;
  expect(exportOofem(p, "EL").deck).toBe(original);
  expect(sameAnalysisModel(p, snapshot)).toBe(true);
  expect(parseProject(serializeProject(p))).toEqual(p);
  const { modalCases, ...v33 } = p;
  expect(
    parseProject(JSON.stringify({ ...v33, schemaVersion: 33 })).modalCases,
  ).toBeUndefined();
  p.massSources = [];
  expect(() => parseProject(JSON.stringify(p))).toThrow(
    /Fonte de massa do caso modal inexistente/,
  );
  expect(modalCases).toHaveLength(1);
});

it("distingue falta de massa, massa singular e movimento de corpo rígido", () => {
  expect(() => exportOofemModal(oscillator(0), "MODAL")).toThrow(
    /Massa modal nula/,
  );
  const singular = oscillator();
  singular.nodes[0].restraints.uz = false;
  singular.nodes[0].springs!.uz = 40_000;
  expect(() => exportOofemModal(singular, "MODAL")).toThrow(
    /Matriz de massa singular/,
  );
  delete singular.nodes[0].springs!.uz;
  expect(() => exportOofemModal(singular, "MODAL")).toThrow(
    /movimento de corpo rígido/,
  );
});

describe.skipIf(!process.env.OOFEM_BIN)("autopares reais do OOFEM 3.0", () => {
  it("confere frequência, período, massa quadruplicada e quantidade efetiva", () => {
    const p = oscillator();
    p.modalCases![0].modes = 3;
    const { result, log, output } = solve(p);
    const [mode] = result.modes;
    expect(result.input.modalCase.modes).toBe(3);
    expect(result.input.roots).toBe(1);
    expect(result.revision).toBe(7);
    expect(mode.eigenvalue).toBeCloseTo(40, 7);
    expect(mode.frequency).toBeCloseTo(1.00658424, 7);
    expect(mode.period).toBeCloseTo(0.99345883, 7);
    expect(mode.physical.M1.ux).toBe(1);
    expect(
      solve(oscillator(4000)).result.modes[0].frequency / mode.frequency,
    ).toBeCloseTo(0.5, 7);
    expect(() =>
      parseModalOutput(
        output,
        log.replace("Convergence reached for RTOL", "Convergence not reached"),
        result.input,
        7,
      ),
    ).toThrow(/convergência/);
    expect(() =>
      parseModalOutput(
        output.replaceAll("4.00000000e+01", "-4.00000000e+01"),
        log,
        result.input,
        7,
      ),
    ).toThrow(/negativo significativo/);
  });

  it("aplica massa anisotrópica em XYZ e retorna a forma global do apoio inclinado", () => {
    const p = oscillator();
    p.nodes[0].supportFrame = {
      kind: "planar",
      angle: (Math.atan2(0.8, 0.6) * 180) / Math.PI,
    };
    p.massSources![0].nodalMasses[0].massZ = 2000;
    const [mode] = solve(p).result.modes;
    expect(mode.eigenvalue).toBeCloseTo(
      40_000 / (1000 * 0.6 ** 2 + 2000 * 0.8 ** 2),
      6,
    );
    expect(mode.physical.M1.ux).toBeCloseTo(0.75, 7);
    expect(mode.physical.M1.uz).toBe(1);
    p.massSources![0].nodalMasses[0].massX = 0;
    expect(solve(p).result.modes[0].eigenvalue).toBeCloseTo(31.25, 6);
  });

  it("confere as duas direções e o resíduo do pórtico ideal de cisalhamento", () => {
    const { result } = solve(shearFrame());
    const expected = [20 * (3 - Math.sqrt(5)), 20 * (3 + Math.sqrt(5))];
    for (const [i, mode] of result.modes.entries()) {
      expect(Math.abs(mode.eigenvalue / expected[i] - 1)).toBeLessThan(5e-4);
      const a = mode.physical.P1.ux,
        b = mode.physical.P2.ux;
      const residual = Math.hypot(
        40 * (2 * a - b) - mode.eigenvalue * a,
        40 * (b - a) - mode.eigenvalue * b,
      );
      expect(residual / (mode.eigenvalue * Math.hypot(a, b))).toBeLessThan(
        5e-4,
      );
    }
    expect(result.input.mass.beams.map((beam) => beam.mass)).toEqual([
      0.30000000000000004, 0.30000000000000004,
    ]);
  });

  it("preserva os dois eixos de flexão no Beam3d com massa consistente", () => {
    const p = beamExample();
    p.mode = "spatial";
    p.nodes[0].restraints.uy = p.nodes[0].restraints.rx = true;
    p.nodes[1].restraints.uy = true;
    const section = p.sections[0];
    if (section.shape !== "rectangle") throw new Error("Seção inválida.");
    section.width = 0.18;
    section.height = 0.2;
    const { A, Iy, Iz } = sectionProperties(section);
    const { E, density } = p.materials[0];
    p.massSources = [
      {
        ...oscillator().massSources![0],
        includeMemberDensity: true,
        nodalMasses: [],
      },
    ];
    p.modalCases = [{ ...oscillator().modalCases![0], modes: 2 }];
    const { result } = solve(p);
    for (const [i, inertia] of [Iy, Iz].sort((a, b) => a - b).entries()) {
      const exact = (Math.PI ** 4 * E * inertia) / (density * A * 6 ** 4);
      expect(Math.abs(result.modes[i].eigenvalue / exact - 1)).toBeLessThan(
        5e-4,
      );
    }
  });

  it("converte peso uniforme à mesma massa de linha, sem aplicar a força estática", () => {
    const p = beamExample();
    p.massSources = [
      {
        ...oscillator().massSources![0],
        includeMemberDensity: true,
        nodalMasses: [],
      },
    ];
    p.modalCases = oscillator().modalCases;
    const material = solve(p).result.modes[0].eigenvalue;
    const source = p.massSources[0],
      pattern = p.loadPatterns[0];
    source.includeMemberDensity = false;
    source.patternFactors = [{ patternId: pattern.id, factor: 1 }];
    pattern.uniform[0].qz =
      -p.materials[0].density *
      sectionProperties(p.sections[0]).A *
      source.gravity;
    const { result } = solve(p);
    expect(result.modes[0].eigenvalue).toBeCloseTo(material, 6);
    expect(result.input.deck).not.toMatch(/EdgeLoad|NodalLoad/);
  });

  it("mantém modos próximos associados aos próprios graus de liberdade", () => {
    const { result } = solve(oscillator(1000, [40_000, 40_000.04]));
    expect(result.modes.map((mode) => mode.eigenvalue)).toEqual([40, 40.00004]);
    expect(Math.abs(result.modes[0].physical.M1.ux)).toBeCloseTo(1, 6);
    expect(Math.abs(result.modes[1].physical.M2.ux)).toBeCloseTo(1, 6);
  });
});
