import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { exportOofem, parseOofemOutput } from "../src/solver/oofem";
import { runDeck } from "./fixtures/solve-oofem";
import { beamExample, parseProject, sameAnalysisModel, serializeProject } from "../src/domain/model";
import { emptyMassSource, massSourceErrors, massSourceInventory } from "../src/domain/massSources";

describe("fontes de massa", () => {
  it.skipIf(!process.env.OOFEM_BIN)("preserva reações e deslocamentos estáticos no OOFEM ao criar uma fonte", () => {
    const project = beamExample();
    const before = exportOofem(project, "EL");
    const original = parseOofemOutput(runDeck(before.deck, process.env.OOFEM_BIN!), before);
    project.massSources = [emptyMassSource(project)];
    const after = exportOofem(project, "EL");
    const result = parseOofemOutput(runDeck(after.deck, process.env.OOFEM_BIN!), after);
    expect(result.reactions).toEqual(original.reactions);
    expect(result.displacements).toEqual(original.displacements);
    expect(result.reactions.reduce((sum, reaction) => sum + reaction.fz, 0)).toBeCloseTo(60000, 4);
  });
  it("fecha 350 kg entre densidade, massa nodal e carga gravitacional", () => {
    const project = beamExample();
    project.nodes.find((node) => node.id === "B")!.x = 4;
    Object.assign(project.sections[0], { width: 0.2, height: 0.1 });
    project.materials[0].density = 2500;
    project.loadPatterns[0].uniform = [];
    project.loadPatterns[0].nodal = [
      { nodeId: "A", fx: 0, fy: 0, fz: -981, mx: 0, my: 0, mz: 0 },
    ];
    const source = emptyMassSource(project);
    source.gravity = 9.81;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;
    source.nodalMasses = [
      { nodeId: "A", massX: 50, massY: 50, massZ: 50 },
    ];
    source.patternFactors = [{ patternId: "G", factor: 1 }];

    const inventory = massSourceInventory(project, source);
    expect(inventory.total).toEqual({ x: 350, y: 350, z: 350 });
    expect(inventory.entries.map((entry) => entry.origin)).toEqual([
      "material",
      "massa nodal",
      "padrão",
    ]);
    expect(inventory.warnings).toEqual([]);
  });

  it("distribui massa de barra entre níveis sem alterar o total ao subdividir", () => {
    const project = beamExample();
    project.mode = "spatial";
    project.nodes[0].z = 0;
    project.nodes[1].x = 0;
    project.nodes[1].z = 6;
    Object.assign(project.sections[0], { width: 0.2, height: 0.1 });
    project.materials[0].density = 2500;
    const source = emptyMassSource(project);
    source.gravity = 9.81;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;

    const full = massSourceInventory(project, source);
    expect(full.total.x).toBeCloseTo(300, 10);
    expect(full.levels.map(({ mass }) => mass.x)).toEqual([75, 150, 75].map((mass) => expect.closeTo(mass, 10)));

    project.nodes.push({ id: "C", name: "C", x: 0, y: 0, z: 3, restraints: { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false } });
    project.members[0].end = "C";
    project.members.push({ ...project.members[0], id: "V2", name: "V2", start: "C", end: "B" });
    const split = massSourceInventory(project, source);
    expect(split.total.x).toBeCloseTo(full.total.x, 10);
    split.levels.forEach(({ mass }, index) => expect(mass.x).toBeCloseTo(full.levels[index].mass.x, 10));
  });

  it("aponta duplicidade entre densidade e peso próprio do mesmo padrão", () => {
    const project = beamExample();
    project.materials[0].density = 2500;
    Object.assign(project.sections[0], { width: 0.2, height: 0.1 });
    project.loadPatterns[0].selfWeight.enabled = true;
    const source = emptyMassSource(project);
    source.gravity = 9.81;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;
    source.patternFactors = [{ patternId: "G", factor: 1 }];

    const inventory = massSourceInventory(project, source);
    expect(inventory.warnings.join(" ")).toMatch(/peso próprio automático reutiliza densidades/);
    expect(inventory.entries.some((entry) => entry.objectId === "V1")).toBe(true);
  });

  it("aplica fator fracionário e mantém pavimentos sem massa no relatório", () => {
    const project = beamExample();
    project.loadPatterns[0].uniform = [];
    project.loadPatterns[0].nodal = [
      { nodeId: "A", fx: 0, fy: 0, fz: -981, mx: 0, my: 0, mz: 0 },
    ];
    const source = emptyMassSource(project);
    source.gravity = 9.81;
    source.includeMemberDensity = false;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;
    source.patternFactors = [{ patternId: "G", factor: 0.5 }];

    const inventory = massSourceInventory(project, source);
    expect(inventory.total.z).toBeCloseTo(50, 10);
    expect(inventory.levels.map(({ mass }) => mass.z)).toEqual([50, 0, 0]);
  });

  it("diagnostica peso próprio que passa a sustentar ao inverter o fator", () => {
    const project = beamExample();
    project.loadPatterns[0].uniform = [];
    project.loadPatterns[0].selfWeight.enabled = true;
    const source = emptyMassSource(project);
    source.includeMemberDensity = false;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;
    source.patternFactors = [{ patternId: "G", factor: -1 }];
    const inventory = massSourceInventory(project, source);
    expect(inventory.total).toEqual({ x: 0, y: 0, z: 0 });
    expect(inventory.warnings.join(" ")).toMatch(/atua contra a gravidade/);
  });

  it("preserva a resultante da carga tributária sem atribuir massa ao painel", () => {
    const project = parseProject(readFileSync("examples/portico-painel-de-carga.kstruct.json", "utf8"));
    const source = emptyMassSource(project);
    source.gravity = 9.81;
    source.includeMemberDensity = false;
    source.includeSlabDensity = false;
    source.includeSurfaceDensity = false;
    source.patternFactors = [{ patternId: "G", factor: 0.5 }];

    const inventory = massSourceInventory(project, source);
    expect(inventory.total.z).toBeCloseTo((24 * 5000 * 0.5) / 9.81, 8);
    expect(inventory.entries.some((entry) => entry.objectId === "PC1" && entry.origin === "padrão")).toBe(true);

    project.loadPatterns[0].tributaryLoads = [];
    const emptyPanelInventory = massSourceInventory(project, source);
    expect(emptyPanelInventory.total.z).toBe(0);
    expect(emptyPanelInventory.entries).toHaveLength(0);
    expect(emptyPanelInventory.warnings.join(" ")).toMatch(/não possuem massa própria/);
  });

  it("migra v32 sem alterar as ações e persiste fontes independentes", () => {
    const project = beamExample();
    const { massSources: _massSources, ...previous } = project;
    const v32 = { ...previous, schemaVersion: 32 };
    const migrated = parseProject(JSON.stringify(v32));
    expect(migrated.schemaVersion).toBe(34);
    expect(migrated.massSources ?? []).toEqual([]);
    expect(migrated.loadPatterns).toEqual(project.loadPatterns);

    const withoutSources = structuredClone(migrated);
    const first = emptyMassSource(migrated), second = emptyMassSource(migrated);
    second.name = "Fonte variável";
    migrated.massSources = [first, second];
    expect(sameAnalysisModel(withoutSources, migrated)).toBe(true);
    expect(exportOofem(migrated, "EL").deck).toEqual(exportOofem(withoutSources, "EL").deck);
    expect(parseProject(serializeProject(migrated)).massSources?.map(({ name }) => name)).toEqual([
      "Fonte de massa 1",
      "Fonte variável",
    ]);
    expect(massSourceErrors(migrated)).toEqual([]);
    const changedLoads = structuredClone(migrated);
    changedLoads.loadPatterns[0].uniform[0].qz -= 1;
    expect(sameAnalysisModel(migrated, changedLoads)).toBe(false);
  });
});







