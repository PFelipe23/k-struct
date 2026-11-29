import { describe, expect, it } from "vitest";
import {
  axlePositions,
  buildMovingRoute,
  routePrecision,
  validateMovingOptions,
} from "../src/domain/movingLoads";
import {
  influenceAt,
  movingInput,
  solveMovingLoads,
} from "../src/solver/movingLoads";
import { movingBeam, movingOptions } from "./fixtures/moving";
import { runDeck } from "./fixtures/solve-oofem";

it("corre a rota em sentidos opostos e aplica um eixo uma vez no nó compartilhado", () => {
  const project = movingBeam(true),
    options = movingOptions(true);
  const route = validateMovingOptions(project, options);
  expect(route.length).toBe(10);
  expect(axlePositions(route, options.axles, 0, "before")).toHaveLength(0);
  expect(axlePositions(route, options.axles, 0)).toHaveLength(1);
  expect(axlePositions(route, options.axles, 10, "after")).toMatchObject([
    { number: 2, s: 8, memberId: "V2", t: 0.4 },
  ]);
  expect(axlePositions(route, options.axles, 12, "after")).toHaveLength(0);
  const atJoint = axlePositions(route, [options.axles[0]], 5);
  expect(atJoint).toMatchObject([{ nodeId: "C", s: 5 }]);
  const deck = movingInput(project, options, atJoint).deck;
  expect(deck.match(/^NodalLoad /gm)).toHaveLength(1);
  expect(deck).toMatch(/^NodalLoad .* -60000 /m);
  expect(() => buildMovingRoute(project, [...options.route].reverse())).toThrow(
    /nó consecutivo/,
  );
  expect(() =>
    buildMovingRoute(project, [...options.route, options.route[0]]),
  ).toThrow(/uma vez/);
});

const exe = process.env.OOFEM_BIN;
describe.skipIf(!exe)("KS-67 · cargas móveis no OOFEM 3.0", () => {
  const execute: Parameters<typeof solveMovingLoads>[2] = async ({ deck }) =>
    runDeck(deck, exe!);
  it("reproduz a reação de 1 a 0, o momento triangular e os dois limites de cortante", async () => {
    const project = movingBeam();
    const r = await solveMovingLoads(
      project,
      movingOptions(false, {
        kind: "reaction",
        nodeId: project.nodes[0].id,
        component: "fz",
      }),
      execute,
    );
    expect(r.line.map(({ value }) => value)).toEqual([1, 0.75, 0.5, 0.25, 0]);
    const m = await solveMovingLoads(project, movingOptions(), execute);
    expect(m.line.map(({ value }) => value)).toEqual([0, 1.25, 2.5, 1.25, 0]);
    expect(m.maximum).toMatchObject({
      position: 5,
      side: "exact",
      estimate: 210000,
      value: 210000,
    });
    expect(m.maximum.axles.map(({ s }) => s)).toEqual([5, 3]);
    const v = await solveMovingLoads(
      project,
      movingOptions(false, {
        kind: "section",
        memberId: "V1",
        t: 0.5,
        side: "left",
        component: "v",
      }),
      execute,
    );
    expect(v.line[2]).toMatchObject({ before: -0.5, value: 0.5, after: 0.5 });
    expect(v.minimum.estimate).toBeCloseTo(v.minimum.value, 3);
    expect(v.maximum.estimate).toBeCloseTo(v.maximum.value, 3);
  });

  it("conserva o extremo e os dois limites de cortante na junção com barra invertida", async () => {
    const project = movingBeam(true);
    const options = movingOptions(true);
    for (const step of [2.7, 1.05]) {
      const result = await solveMovingLoads(
        project,
        { ...options, step },
        execute,
      );
      expect(result.maximum.value).toBeCloseTo(210000, 3);
      expect(result.maximum.position).toBe(5);
      expect(result.maximum.axles[0].nodeId).toBe("C");
    }
    const shear = await solveMovingLoads(
      project,
      {
        ...options,
        probe: {
          kind: "section",
          memberId: "V1",
          t: 1,
          side: "left",
          component: "v",
        },
      },
      execute,
    );
    const cut = shear.line.find(({ s }) => s === 5)!;
    expect(cut.before).toBeCloseTo(-0.5, 7);
    expect(cut.after).toBeCloseTo(0.5, 7);
    expect(shear.minimum.value).toBeCloseTo(shear.minimum.estimate, 3);
  });

  it("reduz o erro de interpolação em uma viga biengastada ao refinar a varredura", async () => {
    const project = movingBeam();
    for (const node of project.nodes) node.restraints.ry = true;
    const options = movingOptions();
    const s = 3.1,
      b = 10 - s;
    const exact =
      (-s * b * b) / 100 + ((b * b * (3 * s + b)) / 1000) * 5 - (5 - s);
    const errors: number[] = [];
    for (const step of [2.5, 0.5]) {
      const result = await solveMovingLoads(
        project,
        { ...options, step },
        execute,
      );
      const actual = influenceAt(
        result.line,
        s,
        "exact",
        routePrecision(result.route),
      );
      errors.push(Math.abs(actual - exact));
    }
    expect(errors[1]).toBeLessThan(errors[0] / 5);
  });

  it("cancela a varredura sem publicar um envelope parcial", async () => {
    const abort = new AbortController();
    await expect(
      solveMovingLoads(
        movingBeam(),
        movingOptions(),
        async (input, index, total) => {
          const output = await execute(input, index, total);
          abort.abort();
          return output;
        },
        abort.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
