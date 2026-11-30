import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  declaredDxfUnit,
  dxfOverlay,
  parseDxf,
  transformDxfPoint,
  visibleDxfSegments,
  type DxfReference,
} from "../src/domain/dxf";
import { planDxfConversion } from "../src/domain/dxfConversion";
import {
  addPoint,
  appendMember,
  beamExample,
  createProject,
  parseProject,
  serializeProject,
} from "../src/domain/model";
import { resolveWorkPlaneSnap, type SnapInput } from "../src/domain/snap";
import { exportOofem } from "../src/solver/oofem";

function drawing(name = "referencia-mm.dxf") {
  const bytes = readFileSync(new URL(`../examples/${name}`, import.meta.url));
  return parseDxf(Uint8Array.from(bytes).buffer, name);
}

function spatialReference(): DxfReference {
  const source = drawing();
  return {
    ...source,
    id: "dxf",
    unit: "mm",
    sourceOrigin: source.segments[0].a,
    targetOrigin: { u: 0, v: 0 },
    angle: 90,
    scale: 1,
    plane: { kind: "XY", offset: 3 },
    visible: true,
    snap: true,
  };
}

describe("referência DXF", () => {
  it("lê unidades, camadas, LINE e arestas retas de LWPOLYLINE", () => {
    const ref = spatialReference();
    expect(declaredDxfUnit(ref)).toBe("mm");
    expect(
      declaredDxfUnit(drawing("referencia-sem-unidade.dxf")),
    ).toBeUndefined();
    expect(ref.layers.map((l) => [l.name, l.visible])).toEqual([
      ["VIGAS", true],
      ["AUXILIAR", true],
      ["OCULTA", false],
    ]);
    expect(ref.ignored).toEqual([
      { kind: "LWPOLYLINE (arco/bulge)", count: 1 },
      { kind: "ARC", count: 1 },
      { kind: "INSERT", count: 1 },
    ]);
    const [first, second] = visibleDxfSegments(ref);
    expect(first.a).toEqual({ u: 0, v: 0 });
    expect(first.b).toEqual({ u: 0, v: 4 });
    expect(second.a).toEqual(first.b);
    expect(second.b).toEqual({ u: -3, v: 4 });
    expect(
      transformDxfPoint(ref.segments[0].b, {
        ...ref,
        angle: 0,
        scale: 2,
        targetOrigin: { u: 1, v: 2 },
      }),
    ).toEqual({ u: 9, v: 2 });
    expect(dxfOverlay([ref], { kind: "XY", offset: 0 })).toEqual([]);
    expect(dxfOverlay([ref], ref.plane)).toHaveLength(4);
  });

  it("diagnostica binário, versão e estrutura incompatíveis", () => {
    const parse = (source: string) =>
      parseDxf(new TextEncoder().encode(source).buffer, "inválido.dxf");
    expect(() => parse("AutoCAD Binary DXF\0")).toThrow(/binário/);
    expect(() =>
      parse(
        "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n",
      ),
    ).toThrow(/AC1009/);
    expect(() => parse("0\nSECTION\n2\nENTITIES\n0\nEOF\n")).toThrow(
      /seções DXF/,
    );
  });

  it("migra v32 e preserva dados e transformação sem arquivo externo", () => {
    const ref = spatialReference();
    const p = createProject("spatial");
    const { dxfReferences, ...v32 } = p;
    expect(dxfReferences).toEqual([]);
    expect(
      parseProject(JSON.stringify({ ...v32, schemaVersion: 32 })).dxfReferences,
    ).toEqual([]);
    p.dxfReferences.push(ref);
    expect(parseProject(serializeProject(p)).dxfReferences).toEqual([ref]);
    p.dxfReferences[0].layers.pop();
    expect(() => parseProject(serializeProject(p))).toThrow(
      /camadas ou segmentos inconsistentes/,
    );
  });

  it("reusa nós por tolerância e ignora a barra invertida, segmentos ocultos e não selecionados", () => {
    const p = createProject("spatial");
    const ref = spatialReference();
    const i = addPoint(p, { x: -3, y: 6, z: 3 });
    const j = addPoint(p, { x: -3, y: 4 + 2e-7, z: 3 });
    const sectionId = p.sections[0].id;
    const existing = appendMember(p, {
      start: i.id,
      end: j.id,
      sectionId,
      roll: 0,
    });
    const selected = new Set(
      ref.segments.filter((s) => s.layer !== "AUXILIAR").map((s) => s.id),
    );
    const plan = planDxfConversion(p, ref, selected, sectionId);
    expect(plan.nodes.map(({ x, y, z }) => [x, y, z])).toEqual([
      [0, 0, 3],
      [0, 4, 3],
    ]);
    expect(plan.reused).toBe(1);
    expect(plan.members.map((m) => [m.start, m.end])).toEqual([
      [plan.nodes[0].id, plan.nodes[1].id],
      [plan.nodes[1].id, j.id],
    ]);
    expect(plan.rows.map((row) => row.kind)).toEqual([
      "create",
      "create",
      "duplicate",
    ]);
    expect(plan.rows.at(-1)).toMatchObject({ member: { id: existing.id } });
    expect(p.members).toEqual([existing]);
    expect(p.nodes).toEqual([i, j]);
  });

  it("mantém o mesmo deck físico ao importar, ocultar e retirar a captura", () => {
    const p = beamExample();
    const deck = exportOofem(p, "EL").deck;
    const ref = {
      ...spatialReference(),
      plane: { kind: "XZ", offset: 0 } as const,
    };
    p.dxfReferences = [ref];
    expect(exportOofem(p, "EL").deck).toBe(deck);
    ref.visible = false;
    ref.snap = false;
    expect(exportOofem(p, "EL").deck).toBe(deck);
  });

  it("captura referência visível no plano entre a prioridade das barras e da malha", () => {
    const ref = spatialReference();
    const [line] = dxfOverlay([ref], ref.plane);
    const params: SnapInput = {
      rawU: 0.07,
      rawV: 4,
      scale: 100,
      plane: ref.plane,
      spatial: true,
      orthogonal: false,
      shiftKey: false,
      tool: "node",
      anchor: null,
      nodes: [],
      members: [],
      uGuides: [],
      vGuides: [],
      referencePoints: [{ point: line.b, label: "DXF" }],
    };
    expect(resolveWorkPlaneSnap(params)).toMatchObject({
      kind: "dxf",
      point: line.b,
    });
    expect(resolveWorkPlaneSnap({ ...params, rawU: 0.13 }).kind).toBe("grid");
    expect(
      resolveWorkPlaneSnap({
        ...params,
        nodes: [{ id: "n", name: "N", x: 0.1, y: 4, z: 3 }],
      }).kind,
    ).toBe("node");
    ref.visible = false;
    expect(dxfOverlay([ref], ref.plane)).toEqual([]);
  });
});
