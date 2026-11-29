import { describe, expect, it } from "vitest";
import { parseProject, serializeProject } from "../src/domain/model";
import { exportOofem } from "../src/solver/oofem";
import { solveUnilateral } from "../src/solver/unilateral";
import { runDeck } from "./fixtures/solve-oofem";
import { unilateralExample } from "./fixtures/unilateral";

const executable = process.env.OOFEM_BIN;

it("persiste a lei e a trajetória e exige o executor incremental", () => {
  const project = unilateralExample();
  const reopened = parseProject(serializeProject(project));
  expect(reopened.unilateralLinks).toEqual(project.unilateralLinks);
  expect(reopened.unilateralPath).toEqual(project.unilateralPath);
  expect(() => exportOofem(reopened, "EL")).toThrow(/trajetória/);
});

describe.skipIf(!executable)("KS-63 · ramos no OOFEM 3.0", () => {
  const execute: Parameters<typeof solveUnilateral>[1] = async ({ deck }) =>
    runDeck(deck, executable!);

  it("fecha, reabre e recarrega o apoio com 4 e 6 kN de reação", async () => {
    const result = await solveUnilateral(
      unilateralExample(),
      execute,
      () => false,
    );
    expect(result.stop).toBeNull();
    expect(result.steps.map((step) => step.links[0].active)).toEqual([
      false,
      true,
      false,
      false,
      true,
    ]);
    expect(result.steps.map((step) => step.displacements.B.ux)).toEqual([
      -0.001, -0.004, -0.001, 0.001, -0.004,
    ]);
    const contact = result.steps[1];
    expect(contact.links[0].force).toBeCloseTo(6000, 6);
    expect(contact.links[0].action.x).toBeCloseTo(6000, 6);
    expect(contact.bilateralReactions[0].fx).toBeCloseTo(4000, 6);
    expect(result.steps[0].links[0].gap).toBeCloseTo(0.001, 9);
    expect(contact.iterations).toBeGreaterThan(1);
  });

  it("transfere a tração ao segundo nó e fica frouxo sob compressão", async () => {
    const result = await solveUnilateral(
      unilateralExample("tie"),
      execute,
      () => false,
    );
    expect(result.stop).toBeNull();
    expect(result.steps[1].displacements.B.ux).toBeCloseTo(0.004, 9);
    expect(result.steps[1].links[0].action.x).toBeCloseTo(-6000, 6);
    expect(
      result.steps[1].bilateralReactions.find((r) => r.nodeId === "A")?.fx,
    ).toBeCloseTo(-6000, 6);
    expect(result.steps[3].links[0].force).toBe(0);
    expect(result.steps[3].displacements.B.ux).toBeCloseTo(-0.001, 9);
  });

  it("projeta no referencial inclinado e retorna a reação em eixos globais", async () => {
    const project = unilateralExample();
    const angle = Math.PI / 6;
    const c = Math.cos(angle),
      s = Math.sin(angle);
    project.nodes[0].supportFrame = { kind: "planar", angle: 30 };
    const link = project.unilateralLinks![0];
    if (link.kind === "stop") link.frame = "local";
    project.loadPatterns[0].nodal[0].fx = -1000 * c;
    project.loadPatterns[0].nodal[0].fz = -1000 * s;
    project.unilateralPath!.targets = [10];
    const result = await solveUnilateral(project, execute, () => false);
    expect(result.stop).toBeNull();
    const contact = result.steps[0].links[0];
    expect(contact.relative).toBeCloseTo(-0.004, 9);
    expect(contact.action.x).toBeCloseTo(6000 * c, 3);
    expect(contact.action.z).toBeCloseTo(6000 * s, 3);
  });

  it("preserva os estados nos mesmos níveis com quatro incrementos por trecho", async () => {
    const coarse = await solveUnilateral(
      unilateralExample(),
      execute,
      () => false,
    );
    const refined = await solveUnilateral(
      unilateralExample("stop", 4),
      execute,
      () => false,
    );
    expect(refined.stop).toBeNull();
    expect(refined.steps).toHaveLength(20);
    for (const [i, step] of coarse.steps.entries())
      expect(refined.steps[4 * i + 3]).toMatchObject({
        displacements: step.displacements,
        links: step.links,
      });
  });

  it("diagnostica mecanismo após abertura e mantém o incremento aceito", async () => {
    const project = unilateralExample("stop");
    delete project.nodes[0].springs;
    project.unilateralPath!.targets = [10, -1, 10];
    const result = await solveUnilateral(project, execute, () => false);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].displacements.B.ux).toBeCloseTo(
      -0.002 - 10000 / 3e6,
      9,
    );
    expect(result.stop).toMatchObject({
      number: 2,
      factor: -1,
      cancelled: false,
      reason: expect.stringMatching(/Mecanismo/),
    });
  });

  it("preserva o último passo aceito ao cancelar o seguinte", async () => {
    let stopped = false;
    const result = await solveUnilateral(
      unilateralExample(),
      async (input, trial) => {
        const output = await execute(input, trial);
        if (trial.number === 2) stopped = true;
        return output;
      },
      () => stopped,
    );
    expect(result.steps).toHaveLength(1);
    expect(result.stop).toMatchObject({ number: 2, cancelled: true });
  });
});
