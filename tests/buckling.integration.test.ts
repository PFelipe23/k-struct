import { describe, expect, it } from "vitest";
import { exportBuckling, parseBuckling } from "../src/solver/buckling";
import { eulerColumn } from "./fixtures/buckling";
import { runDeckWithLog } from "./fixtures/solve-oofem";

const executable = process.env.OOFEM_BIN;
const euler = (Math.PI ** 2 * 200e9 * 8e-6) / 3 ** 2;

it("diagnostica a rotação rígida da coluna sem trava transversal no topo", () => {
  const project = eulerColumn();
  project.nodes[1].restraints.ux = false;
  expect(() => exportBuckling(project, "EL", 3)).toThrow(
    /apoios insuficientes/i,
  );
});

describe.skipIf(!executable)("KS-62 · flambagem no OOFEM 3.0", () => {
  const raw = (project: ReturnType<typeof eulerColumn>, count = 3) => {
    const input = exportBuckling(project, "EL", count);
    return { input, ...runDeckWithLog(input.deck, executable!) };
  };
  const solve = (p: ReturnType<typeof eulerColumn>, count = 3) => {
    const { input, output, log } = raw(p, count);
    return parseBuckling(output, log, input);
  };

  it("converge para Euler em três malhas e recupera o meio-seno até o sinal", () => {
    const errors: number[] = [];
    for (const segments of [2, 8, 16]) {
      const result = solve(eulerColumn(-100_000, segments));
      const first = result.modes[0];
      expect(first.interpretation).toBe("positive");
      expect(result.force.z).toBe(-100_000);
      expect(result.axial).toHaveLength(segments);
      expect(result.axial.every(({ n }) => n === -100_000)).toBe(true);
      errors.push(Math.abs(first.factor * 100_000 - euler) / euler);
      const stations = first.shape!.coluna;
      expect(stations).toHaveLength(4 * segments + 1);
      const sign = Math.sign(stations[2 * segments].ux);
      for (const { ux, t } of stations)
        expect(Math.abs(sign * ux - Math.sin(Math.PI * t))).toBeLessThan(
          segments === 2 ? 0.015 : 0.001,
        );
    }
    expect(errors[1]).toBeLessThan(errors[0]);
    expect(errors[2]).toBeLessThan(errors[1]);
    expect(errors[2]).toBeLessThan(3e-6);
  });

  it("preserva a carga crítica ao dobrar a referência e identifica fatores negativos", () => {
    const a = solve(eulerColumn(-100_000)).modes[0].factor;
    const b = solve(eulerColumn(-200_000)).modes[0].factor;
    expect(2 * b).toBeCloseTo(a, 6);
    const tension = solve(eulerColumn(100_000));
    expect(tension.hasCompression).toBe(false);
    expect(tension.modes[0].interpretation).toBe("reverse");
    expect(tension.modes[0].factor).toBeCloseTo(-a, 6);
  });

  it("descarta autovalores indefinidos de um caso sem esforço normal", () => {
    const project = eulerColumn(0);
    project.loadPatterns[0].uniform = [
      { memberId: "coluna", qx: 1000, qy: 0, qz: 0 },
    ];
    const result = solve(project);
    expect(result.hasCompression).toBe(false);
    expect(result.modes).toEqual([]);
    expect(result.force.x).toBeCloseTo(3000, 3);
  });

  it("acompanha o eixo de menor inércia ao girar a seção no espaço", () => {
    const project = eulerColumn();
    project.mode = "spatial";
    Object.assign(project.nodes[0].restraints, { uy: true, rz: true });
    project.nodes[1].restraints.uy = true;
    const first = solve(project).modes[0];
    project.members[0].roll = 90;
    const turned = solve(project).modes[0];
    expect(first.factor * 100_000).toBeCloseTo(euler, -3);
    expect(turned.factor).toBeCloseTo(first.factor, 5);
    const a = first.shape!.coluna.find(({ t }) => t === 0.5)!;
    const b = turned.shape!.coluna.find(({ t }) => t === 0.5)!;
    expect(Math.abs(a.ux * b.ux + a.uy * b.uy)).toBeLessThan(1e-5);
    expect(Math.hypot(b.ux, b.uy)).toBeCloseTo(1, 7);
  });

  it("exige a confirmação de convergência do motor e uma saída completa", () => {
    const { input, output, log } = raw(eulerColumn());
    expect(() =>
      parseBuckling(output, "Convergence not reached", input),
    ).toThrow(/convergência/);
    expect(() =>
      parseBuckling(output.replace(/Finishing analysis on:/, ""), log, input),
    ).toThrow(/incompleta/);
  });

  it("considera a rigidez de mola nodal no estado de referência e nos modos", () => {
    const project = eulerColumn();
    const pinned = solve(project).modes[0].factor;
    project.nodes[0].springs = { ry: 1e6 };
    const withSpring = solve(project);
    expect(withSpring.modes[0].interpretation).toBe("positive");
    expect(withSpring.modes[0].factor).toBeGreaterThan(pinned);
    expect(withSpring.force.z).toBe(-100_000);
  });
});
