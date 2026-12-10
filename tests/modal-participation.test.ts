import { describe, expect, it } from "vitest";
import { beamExample } from "../src/domain/model";
import { origin } from "../src/domain/geometry";
import { sectionProperties } from "../src/domain/sections";
import {
  modalMassSamples,
  modalParticipation,
  repeatedModeGroups,
} from "../src/solver/modalParticipation";
import { parseModalOutput } from "../src/solver/modalResult";
import { exportOofemModal, type Displacement } from "../src/solver/oofem";
import { oscillator, shearFrame } from "./fixtures/modal";
import { runDeckWithLog } from "./fixtures/solve-oofem";

function solve(project: ReturnType<typeof oscillator>) {
  const input = exportOofemModal(project, "MODAL");
  const { output, stdout } = runDeckWithLog(input.deck, process.env.OOFEM_BIN!);
  return parseModalOutput(output, stdout, input, 0);
}

it("integra translação rígida e inércia polar de Beam3d na mesma malha do solver", () => {
  const p = beamExample();
  p.mode = "spatial";
  p.nodes[0].restraints.uy = p.nodes[0].restraints.rx = true;
  p.nodes[1].restraints.uy = true;
  p.massSources = [
    {
      ...oscillator().massSources![0],
      nodalMasses: [],
      includeMemberDensity: true,
    },
  ];
  p.modalCases = oscillator().modalCases;
  const input = exportOofemModal(p, "MODAL");
  const sample = modalMassSamples(input);
  const { A, Iy, Iz } = sectionProperties(p.sections[0]);
  const rho = p.materials[0].density;
  const energy = (values: Float64Array) =>
    values.reduce((sum, value) => sum + value * value, 0);
  for (const axis of ["x", "y", "z"] as const) {
    const translation = { ...origin, [axis]: 1 };
    expect(
      energy(
        sample(input.nodes.map(() => ({ translation, rotation: origin }))),
      ),
    ).toBeCloseTo(rho * A * 6, 8);
  }
  const torsion = input.nodes.map(({ objectId }) => ({
    translation: origin,
    rotation: { x: objectId === p.nodes[0].id ? 1 : 0, y: 0, z: 0 },
  }));
  expect(energy(sample(torsion))).toBeCloseTo(
    (rho * (Iy + Iz) * (6 / input.elements.length)) / 3,
    8,
  );
});

describe.skipIf(!process.env.OOFEM_BIN)(
  "participação com as formas do OOFEM 3.0",
  () => {
    it("mobiliza toda a massa ativa do oscilador e identifica a direção sem massa", () => {
      const [x, z] = modalParticipation(solve(oscillator()));
      expect(x.denominator).toBe(1000);
      expect(x.rows[0]).toMatchObject({
        generalizedMass: 1000,
        factor: 1,
        effective: 1000,
        ratio: 1,
        accumulated: 1,
      });
      expect(z.coverage).toBeNull();
    });

    it("inclui o apoio inclinado na influência e mostra a parcela vinculada e seu termo cruzado", () => {
      const p = oscillator();
      p.nodes[0].supportFrame = {
        kind: "planar",
        angle: (Math.atan2(0.8, 0.6) * 180) / Math.PI,
      };
      p.massSources![0].nodalMasses[0].massZ = 2000;
      const [x] = modalParticipation(solve(p));
      expect(x.denominator).toBeCloseTo(590.4, 8);
      expect(x.restricted).toBeCloseTo(870.4, 8);
      expect(x.interaction).toBeCloseTo(-460.8, 8);
      expect(x.denominator + x.restricted + x.interaction).toBeCloseTo(
        x.reference,
        8,
      );
      expect(x.coverage).toBeCloseTo(1, 8);
    });

    it("confere o pórtico de dois pavimentos, a inversão de sinal e a cobertura incompleta", () => {
      const p = shearFrame();
      const result = solve(p);
      const [x] = modalParticipation(result);
      expect(x.denominator).toBeGreaterThan(2000);
      expect(x.denominator).toBeLessThan(x.reference);
      const expected = [0.5 + 1 / Math.sqrt(5), 0.5 - 1 / Math.sqrt(5)];
      for (const [index, row] of x.rows.entries()) {
        expect(Math.abs(row.ratio! - expected[index])).toBeLessThan(5e-4);
      }
      expect(Math.abs(x.coverage! - 1)).toBeLessThan(5e-4);
      const first = result.modes[0];
      const flipped = Object.fromEntries(
        Object.entries(first.shape).map(([node, motion]) => [
          node,
          Object.fromEntries(
            Object.entries(motion).map(([axis, value]) => [axis, -value]),
          ) as unknown as Displacement,
        ]),
      );
      const [negated] = modalParticipation({
        ...result,
        modes: [{ ...first, shape: flipped }],
      });
      expect(negated.rows[0].factor).toBeCloseTo(-x.rows[0].factor, 10);
      expect(negated.rows[0].effective).toBeCloseTo(x.rows[0].effective, 10);
      p.modalCases![0].modes = 1;
      const [limited] = modalParticipation(solve(p));
      expect(limited.coverage!).toBeLessThan(0.95);
      expect(Math.abs(limited.coverage! - expected[0])).toBeLessThan(5e-4);
    });

    it("reproduz a ortogonalidade em massa das formas com braço rígido excêntrico", () => {
      const p = beamExample();
      p.nodes[0].restraints.ry = true;
      p.nodes[1].restraints.uz = false;
      p.members[0].offsets = {
        i: { eccentricity: origin, rigidLength: 0 },
        j: { eccentricity: { x: 0.04, y: 0, z: 0.02 }, rigidLength: 0 },
      };
      p.massSources = [
        {
          ...oscillator().massSources![0],
          includeMemberDensity: true,
          nodalMasses: [],
        },
      ];
      p.modalCases = [{ ...oscillator().modalCases![0], modes: 3 }];
      const result = solve(p);
      expect(result.input.nodes.some((n) => n.master)).toBe(true);
      const sample = modalMassSamples(result.input);
      const vectors = result.modes.map((mode) =>
        sample(
          result.input.nodes.map(({ number }) => {
            const q = mode.shape[number];
            return {
              translation: { x: q.ux, y: q.uy, z: q.uz },
              rotation: {
                x: q.rx / result.length,
                y: q.ry / result.length,
                z: q.rz / result.length,
              },
            };
          }),
        ),
      );
      const dot = (a: Float64Array, b: Float64Array) =>
        a.reduce((sum, value, i) => sum + value * b[i], 0);
      for (const [i, a] of vectors.entries())
        for (const b of vectors.slice(i + 1))
          expect(
            Math.abs(dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b))),
          ).toBeLessThan(1e-6);
    });

    it("reconhece o grupo de modos repetidos e preserva a massa conjunta", () => {
      const result = solve(oscillator(1000, [40_000, 40_000]));
      const [x] = modalParticipation(result);
      expect(repeatedModeGroups(result)).toEqual([[1, 2]]);
      expect(x.coverage).toBeCloseTo(1, 7);
    });
  },
);
