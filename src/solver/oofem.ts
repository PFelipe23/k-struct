import { modalMass, modalSubspace, type ModalMass } from "./modalMass";
import {
  loadPanelGeometry,
  tributaryForce,
  tributaryProfiles,
} from "../domain/loadPanel";
import {
  exportPanels,
  readPanels,
  type PanelInput,
  type PanelResult,
} from "./surfacePanel";
import { prepareFloor } from "./floorMesh";
import {
  floorRecords,
  readFloor,
  type FloorInput,
  type FloorResult,
} from "./floor";
import { connectionFreedom, checkMemberFreedom } from "./connectionFreedom";
import { patternWind } from "../domain/wind";
import {
  add,
  coordinates,
  cross,
  distance,
  interpolate,
  beamAxes,
  localComponents,
  length,
  origin,
  scale,
  subtract,
  type Point3,
} from "../domain/geometry";
import {
  analysisErrors,
  defaultEndConnection,
  nodalLoad,
  projectSchema,
  type Project,
  type ModalCase,
  type AnalysisCase,
} from "../domain/model";
import {
  actionVector,
  pointFraction,
  type MemberPointLoad,
} from "../domain/memberPointLoads";
import { elementDensities, type LinearDensity } from "./distributedBeamLoads";
import {
  globalIntensity,
  intensityAt,
  linearEndForces,
  loadInterval,
} from "../domain/memberDistributedLoads";
import { memberAxis } from "../domain/memberOffsets";
import { selfWeightSummary } from "../domain/selfWeight";
import { caseMotions } from "../domain/prescribedMotions";
import { floorConstraints } from "./diaphragm";
import { rigidJointEquations } from "./rigidOffsets";
import {
  beamMeshLayout,
  rigidGroups,
  type SectionLocation,
} from "../domain/beamMesh";
import {
  hasSpring,
  hasSupport,
  supportBasis,
  supportToGlobal,
} from "../domain/supports";
import { foundationRecords } from "./foundation";
import { foundationReaction } from "../domain/foundation";
import { caseThermalFields } from "../domain/thermalLoads";
import { beamPropertyRecords } from "./beamProperties";
import { exportSlab, parseSlabOutput, type SlabResult } from "./slab";

export interface MeshNode extends Point3 {
  number: number;
  objectId?: string;
  master?: number;
  diaphragm?: number;
  pointLoadStation?: boolean;
  connection?: {
    masterMask: number[];
    dofTypes: number[];
    basis: ReturnType<typeof supportBasis>;
    transmitted: boolean[];
  };
}
export interface MeshElement {
  number: number;
  memberId: string;
  start: number;
  end: number;
  t0: number;
  t1: number;
}
export type ElementIntensity = Pick<MeshElement, "t0" | "t1"> & {
  qStart: Point3;
  qEnd: Point3;
};
export type EquivalentNodalLoad = {
  node: number;
  force: Point3;
  moment: Point3;
};
export interface AnalysisInput {
  equivalentNodalLoads?: readonly EquivalentNodalLoad[];
  memberIntensities?: Record<string, ElementIntensity[]>;
  deck: string;
  nodes: MeshNode[];
  elements: MeshElement[];
  project: Project;
  caseId: string;
  slab?: ReturnType<typeof exportSlab>["slab"];
  floor?: FloorInput;
  panels?: PanelInput;
}
export interface Displacement {
  ux: number;
  uy: number;
  uz: number;
  rx: number;
  ry: number;
  rz: number;
}
export interface Reaction {
  nodeId: string;
  fx: number;
  fy: number;
  fz: number;
  mx: number;
  my: number;
  mz: number;
}
export interface Station extends Displacement, SectionLocation {
  n: number;
  v: number;
  m: number;
  vy: number;
  vz: number;
  mx: number;
  my: number;
  mz: number;
}
export interface StructuralResult {
  displacements: Record<string, Displacement>;
  reactions: Reaction[];
  members: Record<string, Station[]>;
}
export interface AnalysisResult extends StructuralResult {
  memberIntensities?: AnalysisInput["memberIntensities"];
  caseId: string;
  solver: string;
  completedAt: string;
  rawOutput: string;
  slab?: SlabResult;
  floor?: FloorResult;
  panels?: PanelResult;
}

const spatialDofs = [
  ["ux", 1, "fx"],
  ["uy", 2, "fy"],
  ["uz", 3, "fz"],
  ["rx", 4, "mx"],
  ["ry", 5, "my"],
  ["rz", 6, "mz"],
] as const;
const planarDofs = [spatialDofs[0], spatialDofs[2], spatialDofs[4]];

export interface ModalInput extends AnalysisInput {
  modalCase: ModalCase;
  sourceName: string;
  mass: ModalMass;
  roots: number;
}

export function exportOofemModal(project: Project, caseId: string): ModalInput {
  const p = projectSchema.parse(project);
  const modalCase = p.modalCases?.find((item) => item.id === caseId);
  if (!modalCase) throw new Error("Caso modal inexistente.");
  const source = p.massSources?.find(
    (item) => item.id === modalCase.massSourceId,
  );
  if (!source) throw new Error("Fonte de massa inexistente.");
  const errors = analysisErrors(p, { modal: true });
  if (errors.length) throw new Error(errors.join("\n"));
  const mass = modalMass(p, source);
  const options = { mass, requested: modalCase.modes, roots: 0 };
  const input = buildOofem(p, caseId, options);
  return {
    ...input,
    modalCase,
    sourceName: source.name,
    mass,
    roots: options.roots,
  };
}

export function exportOofemModeRecovery(
  input: ModalInput,
  equivalentNodalLoads: readonly EquivalentNodalLoad[],
): AnalysisInput {
  return buildOofem(input.project, input.caseId, {
    mass: input.mass,
    requested: input.modalCase.modes,
    roots: input.roots,
    equivalentNodalLoads,
  });
}

export function exportOofem(project: Project, caseId: string): AnalysisInput {
  return buildOofem(projectSchema.parse(project), caseId);
}

function buildOofem(
  p: Project,
  caseId: string,
  modal?: {
    mass: ModalMass;
    requested: number;
    roots: number;
    equivalentNodalLoads?: readonly EquivalentNodalLoad[];
  },
): AnalysisInput {
  const equivalentNodalLoads = modal?.equivalentNodalLoads;
  const eigen = modal && !equivalentNodalLoads;
  const errors = modal ? [] : analysisErrors(p);
  if (errors.length) throw new Error(errors.join("\n"));
  const analysisCase: AnalysisCase | undefined = modal
    ? {
        id: caseId,
        name: "Modal sem ações estáticas",
        type: "linear-static",
        factors: [],
      }
    : p.analysisCases.find((c) => c.id === caseId);
  if (!analysisCase) throw new Error("Caso de análise inexistente.");
  if (p.surfacePanels?.length) {
    const { deck, data } = exportPanels(p, analysisCase);
    return {
      deck,
      panels: data,
      nodes: data.mesh.nodes,
      elements: [],
      project: p,
      caseId,
    };
  }
  const pair = p.slabs.length === 2 ? prepareFloor(p, analysisCase) : undefined;
  if (p.slabs.length === 1) {
    const plate = exportSlab(p, analysisCase, p.slabs[0]);
    return {
      ...plate,
      nodes: plate.slab.mesh.nodes,
      elements: [],
      project: p,
      caseId,
    };
  }
  const spatial = p.mode === "spatial";
  const dofs = spatial ? spatialDofs : planarDofs;
  const dofList = `${dofs.length} ${dofs.map(([, number]) => number).join(" ")}`;
  const nodes: MeshNode[] = p.nodes.map((n, i) => ({
    number: i + 1,
    x: n.x,
    y: spatial ? n.y : 0,
    z: n.z,
    objectId: n.id,
  }));
  const elements: MeshElement[] = [];
  const modelNodes = new Map(nodes.map((n) => [n.objectId!, n]));
  const frames = new Map(
    p.nodes.flatMap(({ id, supportFrame }) =>
      supportFrame ? [[id, supportBasis(supportFrame)] as const] : [],
    ),
  );
  const nodeNumber = (id: string) => modelNodes.get(id)!.number;
  const axes = new Map<string, ReturnType<typeof beamAxes>>();
  const memberElements = new Map<string, number[]>();
  const transferred = tributaryProfiles(p);
  const { stations: layout, rigidLinks } = beamMeshLayout(p, transferred);
  const lines = new Map<string, ReturnType<typeof memberAxis>>();
  const explicitDofs = new Set<number>();
  const pointTargets = new Map<MemberPointLoad, number>();
  const connectionSprings: {
    nodeA: number;
    nodeB: number;
    section: number;
    mode: number;
    stiffness: number;
    orientation?: Point3;
  }[] = [];
  for (const m of p.members) {
    const a = modelNodes.get(m.start)!,
      b = modelNodes.get(m.end)!;
    const line = memberAxis(m, a, b);
    lines.set(m.id, line);
    axes.set(m.id, beamAxes(line.start, line.end, m.roll, p.mode));
    const localAxes = axes.get(m.id)!;
    const activeDofs = spatial
      ? (["ux", "uy", "uz", "rx", "ry", "rz"] as const)
      : (["ux", "uz", "ry"] as const);
    const localAxis = (dof: (typeof activeDofs)[number]): Point3 =>
      dof === "ux" || dof === "rx"
        ? localAxes[0]
        : dof === "uy" || dof === "ry"
          ? localAxes[1]
          : localAxes[2];
    const stationNode = (t: number, nodeId?: string) => {
      const at =
        t === 0
          ? line.faceI
          : t === 1
            ? line.faceJ
            : interpolate(line.faceI, line.faceJ, t);
      const joint = nodeId ? modelNodes.get(nodeId) : undefined;
      if (
        joint &&
        (!m.offsets ||
          (at.x === joint.x && at.y === joint.y && at.z === joint.z))
      )
        return joint.number;
      const number = nodes.length + 1;
      if (joint) explicitDofs.add(joint.number);
      nodes.push({ ...at, number, ...(joint ? { master: joint.number } : {}) });
      return number;
    };
    const endNode = (end: "i" | "j", nodeId: string) => {
      const base = stationNode(end === "i" ? 0 : 1, nodeId);
      const connection =
        (end === "i" ? m.connectionI : m.connectionJ) ?? defaultEndConnection();
      if (activeDofs.every((dof) => connection[dof].kind === "rigid"))
        return base;
      const number = nodes.length + 1;
      explicitDofs.add(base);
      nodes.push({
        ...nodes[base - 1],
        number,
        objectId: undefined,
        master: base,
        connection: {
          masterMask: activeDofs.map((dof) =>
            connection[dof].kind === "rigid" ? 1 : 0,
          ),
          dofTypes: activeDofs.map((dof) =>
            connection[dof].kind === "rigid" ? 2 : 0,
          ),
          basis: { x: localAxes[0], y: localAxes[1], z: localAxes[2] },
          transmitted: activeDofs.map((dof) => connection[dof].kind !== "free"),
        },
      });
      const section = p.sections.findIndex(({ id }) => id === m.sectionId) + 1;
      for (const dof of activeDofs) {
        const component = connection[dof];
        if (component.kind !== "elastic") continue;
        const rotational = dof.startsWith("r");
        connectionSprings.push({
          nodeA: base,
          nodeB: number,
          section,
          mode: rotational ? (spatial ? 5 : 3) : spatial ? 4 : 2,
          stiffness: component.stiffness,
          orientation: spatial || !rotational ? localAxis(dof) : undefined,
        });
      }
      return number;
    };
    const ids: number[] = [];
    let start = endNode("i", m.start);
    const stations = layout.get(m.id)!;
    if (pair?.member?.id === m.id) {
      const extra = pair.ts
        .map(pair.beamT)
        .filter(
          (t) => !stations.some((s) => Math.abs(t - s.t) * line.span <= 1e-6),
        );
      stations.push(...extra.map((t) => ({ t })));
      stations.sort((a, b) => a.t - b.t);
    }
    checkMemberFreedom(
      m,
      spatial,
      stations.some((s) => s.t > 0 && s.t < 1 && !!s.nodeId),
    );
    for (const l of stations[0].pointLoads ?? []) pointTargets.set(l, start);
    for (let i = 1; i < stations.length; i++) {
      const { t, nodeId } = stations[i];
      const end = t === 1 ? endNode("j", m.end) : stationNode(t, nodeId);
      for (const l of stations[i].pointLoads ?? []) pointTargets.set(l, end);
      if (t < 1 && stations[i].pointLoads?.length)
        nodes[end - 1].pointLoadStation = true;
      if (!(distance(nodes[start - 1], nodes[end - 1]) > 0))
        throw new Error(
          `${m.name}: a malha produziria um segmento de comprimento nulo.`,
        );
      ids.push(elements.length + 1);
      elements.push({
        number: elements.length + 1,
        memberId: m.id,
        start,
        end,
        t0: stations[i - 1].t,
        t1: t,
      });
      start = end;
    }
    memberElements.set(m.id, ids);
  }
  const sets: string[] = [],
    bcs: string[] = [];
  const set = (value: string) => {
    sets.push(`Set ${sets.length + 1} ${value}`);
    return sets.length;
  };
  const temperatures = caseThermalFields(p, analysisCase);
  const heatedSections = new Set(
    p.members.filter((m) => temperatures.has(m.id)).map((m) => m.sectionId),
  );
  const properties = beamPropertyRecords(
    p,
    memberElements,
    set,
    heatedSections,
    modal?.mass.beamDensity,
  );
  const motions = caseMotions(p, analysisCase);
  for (const n of p.nodes) {
    const fixed = dofs.filter(([key]) => n.restraints[key]);
    if (fixed.length)
      bcs.push(
        `BoundaryCondition ${bcs.length + 1} loadTimeFunction 1 dofs ${fixed.length} ${fixed.map(([, d]) => d).join(" ")} values ${fixed.length} ${fixed.map(([key]) => motions.get(n.id)?.[key] ?? 0).join(" ")} set ${set(`nodes 1 ${nodeNumber(n.id)}`)}`,
      );
  }
  const membersById = new Map(p.members.map((m) => [m.id, m]));
  const publicNodes = new Map(p.nodes.map((n) => [n.id, n]));
  const rigidMasters = rigidGroups(rigidLinks, p.nodes);
  const supportRows = new Map<string, number[][]>();
  for (const [nodeId, masterId] of rigidMasters) {
    const master = nodeNumber(masterId),
      joint = nodeNumber(nodeId);
    explicitDofs.add(master);
    modelNodes.get(nodeId)!.master = master;
    const independent = supportRows.get(masterId) ?? [];
    supportRows.set(masterId, independent);
    for (const equation of rigidJointEquations(
      publicNodes.get(masterId)!,
      publicNodes.get(nodeId)!,
      master,
      joint,
      p.mode,
      independent,
    ))
      bcs.push(`LinearConstraintBC ${bcs.length + 1} ${equation}`);
  }
  // Flatten auxiliary links, including a face attached to a joint in a rigid zone.
  for (const node of nodes) {
    if (!node.master || node.objectId || node.connection) continue;
    const joint = nodes[node.master - 1];
    if (joint.master) node.master = joint.master;
  }
  const effectiveLoads = new Map<number, number[]>();
  function addNodalLoad(number: number, values: number[]) {
    if (!values.some(Boolean)) return;
    const previous = effectiveLoads.get(number);
    effectiveLoads.set(
      number,
      previous ? previous.map((v, i) => v + values[i]) : [...values],
    );
    bcs.push(
      `NodalLoad ${bcs.length + 1} loadTimeFunction 1 dofs ${dofList} Components ${values.length} ${values.join(" ")}${frames.has(nodes[number - 1].objectId ?? "") || nodes[number - 1].connection ? " cstype 0" : ""} set ${set(`nodes 1 ${number}`)}`,
    );
  }
  for (const { node, force, moment } of equivalentNodalLoads ?? []) {
    const values = spatial
      ? [force.x, force.y, force.z, moment.x, moment.y, moment.z]
      : [force.x, force.z, moment.y];
    if (!nodes[node - 1] || values.some((value) => !Number.isFinite(value)))
      throw new Error("Carga modal equivalente fora do domínio numérico.");
    nodes[node - 1].pointLoadStation = true;
    addNodalLoad(node, values);
  }
  for (const [memberId, field] of temperatures) {
    const ids = memberElements.get(memberId)!;
    // Beam3d's third component follows its curvature convention about local z.
    const values = spatial
      ? [field.uniform, field.deltaZ, -field.deltaY]
      : [field.uniform, field.deltaZ];
    bcs.push(
      `StructTemperatureLoad ${bcs.length + 1} loadTimeFunction 1 Components ${values.length} ${values.join(" ")} set ${set(`elements ${ids.length} ${ids.join(" ")}`)}`,
    );
  }
  const densities = new Map<string, LinearDensity[]>();
  const uniform = new Map<string, Point3>();
  for (const factor of analysisCase.factors) {
    const pat = p.loadPatterns.find((pat) => pat.id === factor.patternId)!;
    if (!factor.factor) continue;
    if (
      !spatial &&
      pat.selfWeight.enabled &&
      pat.selfWeight.direction.endsWith("Y")
    )
      throw new Error(
        `O padrão ${pat.name} direciona o peso próprio para Y, fora do plano XZ.`,
      );
    const scaleLoad = (values: number[]) => {
      const components = values.map((value) => value * factor.factor);
      if (components.some((value) => !Number.isFinite(value)))
        throw new Error(
          `O fator do padrão ${pat.name} gera uma carga fora do intervalo numérico no caso ${analysisCase.name}.`,
        );
      return components;
    };
    for (const l of [
      ...pat.nodal,
      ...patternWind(publicNodes, p.mode, pat).flatMap((w) => w.loads),
    ]) {
      const values = scaleLoad(dofs.map(([, , key]) => l[key]));
      addNodalLoad(nodeNumber(l.nodeId), values);
    }
    for (const load of pat.points ?? []) {
      const target = pointTargets.get(load)!;
      const line = lines.get(load.memberId)!;
      const point = interpolate(
        line.start,
        line.end,
        pointFraction(load.position, line.span),
      );
      const vector = actionVector(load, axes.get(load.memberId)!);
      const force = load.kind === "force" ? vector : origin;
      // A location on a rigid arm (or snapped within tolerance) transmits its
      // force and the work-conjugate moment at the actual analysis node.
      const moment =
        load.kind === "moment"
          ? vector
          : cross(subtract(point, nodes[target - 1]), force);
      addNodalLoad(
        target,
        scaleLoad(
          spatial
            ? [force.x, force.y, force.z, moment.x, moment.y, moment.z]
            : [force.x, force.z, moment.y],
        ),
      );
    }
    for (const load of [
      ...(pat.distributed ?? []),
      ...(transferred.get(pat.id) ?? []),
    ]) {
      if (!factor.factor) continue;
      const m = membersById.get(load.memberId)!,
        line = lines.get(m.id)!,
        basis = axes.get(m.id)!;
      const [a, b] = loadInterval(load, line.span),
        faceI = m.offsets?.i.rigidLength ?? 0,
        faceJ = faceI + line.clear;
      const localIntensity = (v: Point3) => {
        const local = load.system === "local" ? v : localComponents(v, basis);
        const [x, y, z] = scaleLoad([local.x, local.y, local.z]);
        return { x, y, z };
      };
      const density = {
        start: a,
        end: b,
        qStart: localIntensity(load.qStart),
        qEnd: localIntensity(load.qEnd),
      };
      const profiles = densities.get(m.id);
      if (profiles) profiles.push(density);
      else densities.set(m.id, [density]);
      for (const [id, left, right] of [
        [m.start, 0, faceI],
        [m.end, faceJ, line.span],
      ] as const) {
        const start = Math.max(a, left),
          end = Math.min(b, right);
        if (end <= start) continue;
        const [f0, f1] = linearEndForces(
          globalIntensity(
            intensityAt(load, line.span, start),
            load.system,
            basis,
          ),
          globalIntensity(
            intensityAt(load, line.span, end),
            load.system,
            basis,
          ),
          end - start,
        );
        const joint = modelNodes.get(id)!;
        const momentAt = (x: number, force: Point3) =>
          cross(
            subtract(interpolate(line.start, line.end, x / line.span), joint),
            force,
          );
        const force = add(f0, f1),
          moment = add(momentAt(start, f0), momentAt(end, f1));
        addNodalLoad(
          joint.number,
          scaleLoad(
            spatial
              ? [force.x, force.y, force.z, moment.x, moment.y, moment.z]
              : [force.x, force.z, moment.y],
          ),
        );
      }
    }
    for (const l of [...pat.uniform, ...selfWeightSummary(p, pat).members]) {
      if (!factor.factor || !(l.qx || l.qy || l.qz)) continue;
      const m = membersById.get(l.memberId)!;
      if (m.offsets) {
        const line = lines.get(m.id)!;
        for (const [id, end, insertion, face] of [
          [m.start, m.offsets.i, line.start, line.faceI],
          [m.end, m.offsets.j, line.end, line.faceJ],
        ] as const) {
          if (!end.rigidLength) continue;
          const force = scale({ x: l.qx, y: l.qy, z: l.qz }, end.rigidLength);
          const moment = cross(
            subtract(interpolate(insertion, face, 0.5), modelNodes.get(id)!),
            force,
          );
          const components = spatial
            ? [force.x, force.y, force.z, moment.x, moment.y, moment.z]
            : [force.x, force.z, moment.y];
          addNodalLoad(nodeNumber(id), scaleLoad(components));
        }
      }
      const ids = memberElements
        .get(l.memberId)!
        .flatMap((number) => [number, 1]);
      const { x, y, z } = localComponents(
        { x: l.qx, y: l.qy, z: l.qz },
        axes.get(l.memberId)!,
      );
      const [qx, qy, qz] = scaleLoad([x, y, z]);
      uniform.set(
        m.id,
        add(uniform.get(m.id) ?? origin, { x: qx, y: qy, z: qz }),
      );
      const values = spatial ? [qx, qy, qz, 0, 0, 0] : [qx, qz, 0];
      bcs.push(
        `ConstantEdgeLoad ${bcs.length + 1} loadTimeFunction 1${spatial ? ` dofs ${dofList}` : ""} Components ${values.length} ${values.join(" ")} loadType 3 csType 1 set ${set(`elementedges ${ids.length} ${ids.join(" ")}`)}`,
      );
    }
  }
  // Retain the same factored local edge loads used by the native deck for section queries.
  const memberIntensities: Record<string, ElementIntensity[]> =
    Object.fromEntries(
      [...memberElements].map(([id, numbers]) => [
        id,
        numbers.map((number) => {
          const { t0, t1 } = elements[number - 1];
          const q = uniform.get(id) ?? origin;
          return { t0, t1, qStart: q, qEnd: q };
        }),
      ]),
    );
  for (const [id, profiles] of densities) {
    const line = lines.get(id)!,
      faceI = membersById.get(id)!.offsets?.i.rigidLength ?? 0;
    const stations = layout.get(id)!.map((s) => faceI + s.t * line.clear);
    const ids = memberElements.get(id)!;
    const edgeComponents = (q: Point3) =>
      spatial ? [q.x, q.y, q.z, 0, 0, 0] : [q.x, q.z, 0];
    for (const { index, qStart, qEnd } of elementDensities(
      stations,
      profiles,
    )) {
      const density = memberIntensities[id][index];
      density.qStart = add(density.qStart, qStart);
      density.qEnd = add(density.qEnd, qEnd);
      const values = [...edgeComponents(qStart), ...edgeComponents(qEnd)];
      bcs.push(
        `LinearEdgeLoad ${bcs.length + 1} loadTimeFunction 1 dofs ${dofList} Components ${values.length} ${values.join(" ")} loadType 3 csType 1 set ${set(`elementedges 2 ${ids[index]} 1`)}`,
      );
    }
  }
  const floors = floorConstraints(
    p,
    nodes,
    modelNodes,
    rigidMasters,
    (type, fields) => bcs.push(`${type} ${bcs.length + 1} ${fields}`),
    (n) => set(`nodes 1 ${n}`),
  );
  const springs: string[] = connectionSprings.map((spring, index) => {
    const orientation = spring.orientation
      ? ` orientation 3 ${spring.orientation.x} ${spring.orientation.y} ${spring.orientation.z}`
      : "";
    return `Spring ${elements.length + index + 1} nodes 2 ${spring.nodeA} ${spring.nodeB} crossSect ${spring.section} mode ${spring.mode} k ${spring.stiffness}${orientation}`;
  });
  const groundSprings: string[] = [];
  const ground = nodes.length + 1;
  for (const n of p.nodes) {
    const basis = frames.get(n.id) ?? supportBasis();
    for (const [key] of dofs) {
      if (!hasSpring(n, key)) continue;
      const rotation = key.startsWith("r");
      const mode = spatial ? (rotation ? 5 : 4) : rotation ? 3 : 2;
      const axis = basis[key[1] as keyof Point3];
      const number =
        elements.length + springs.length + groundSprings.length + 1;
      // Spring projects both endpoints onto an explicit global direction.
      // NodalSpring assembles in global axes even when the node has an lcs.
      groundSprings.push(
        `Spring ${number} nodes 2 ${ground} ${nodeNumber(n.id)} crossSect 1 mode ${mode} k ${n.springs![key]} orientation 3 ${axis.x} ${axis.y} ${axis.z}`,
      );
    }
  }
  const hasGroundSprings = groundSprings.length > 0;
  springs.push(...groundSprings);
  if (hasGroundSprings) {
    const zeros = dofs.map(() => 0).join(" ");
    bcs.push(
      `BoundaryCondition ${bcs.length + 1} loadTimeFunction 1 dofs ${dofList} values ${dofs.length} ${zeros} set ${set(`nodes 1 ${ground}`)}`,
    );
  }
  for (const n of p.nodes) if (n.foundation) explicitDofs.add(nodeNumber(n.id));
  const foundations = foundationRecords(
    p.nodes,
    nodeNumber,
    nodes.length + Number(hasGroundSprings),
    elements.length + springs.length,
  );
  const freeConstraints = connectionFreedom(
    p,
    nodes,
    elements,
    effectiveLoads,
    set,
    bcs,
  );
  const coupledConstraints = !!(
    freeConstraints ||
    floors.multipliers ||
    [...supportRows.values()].some((rows) => rows.length)
  );
  const modalElements: string[] = [];
  if (modal) {
    if (coupledConstraints)
      throw new Error(
        "O modelo exige vínculos com multiplicadores de Lagrange, ainda não validados para a análise modal.",
      );
    for (const n of p.nodes) explicitDofs.add(nodeNumber(n.id));
  }
  if (eigen) {
    modal.roots = modalSubspace(
      p,
      nodes,
      elements,
      modal.mass,
      modal.requested,
    );
    for (const [id, mass] of modal.mass.nodalMass) {
      const components = (
        spatial ? ([1, 2, 3] as const) : ([1, 3] as const)
      ).map((dof) => ({ dof, value: mass[coordinates[dof - 1]] }));
      if (!components.some(({ value }) => value > 0)) continue;
      const number =
        elements.length + springs.length + modalElements.length + 1;
      modalElements.push(
        `LumpedMass ${number} nodes 1 ${nodeNumber(id)} crossSect 1 dofs ${components.length} ${components.map(({ dof }) => dof).join(" ")} components ${components.length} ${components.map(({ value }) => value).join(" ")}`,
      );
    }
  }
  const counts = {
    node:
      nodes.length + Number(hasGroundSprings) + foundations.auxiliary.length,
    element:
      elements.length +
      springs.length +
      foundations.elements.length +
      modalElements.length,
    section: properties.sections.length,
  };
  const floor = pair
    ? floorRecords(p, pair, nodes, elements, counts, bcs, set)
    : undefined;
  const deck = [
    "analysis.out",
    eigen
      ? `KStruct - modal ${spatial ? "XYZ" : "XZ"} - SI N m kg s`
      : equivalentNodalLoads
        ? "KStruct - recuperacao de resposta modal - SI N m kg s"
        : floor
          ? "KStruct - coupled floor - SI N m kg s"
          : `KStruct - linear static ${spatial ? "XYZ" : "XZ"} - SI N m kg s - Euler Bernoulli`,
    // Additional prescribed directions introduce Lagrange multipliers. GMRES
    // can solve that indefinite system even with a zero diagonal pivot.
    eigen
      ? `EigenValueDynamic nroot ${modal.roots} rtolv 1e-10`
      : "StaticStructural nsteps 1 deltat 1" +
        (coupledConstraints
          ? " lstype 1 smtype 2 stype 1 lstol 1e-12 lsiter 2000"
          : ""),
    spatial ? "domain 3dShell" : "domain 2dBeam",
    "OutputManager tstep_all dofman_all" + (eigen ? "" : " element_all"),
    `ndofman ${counts.node + (floor?.nodes.length ?? 0)} nelem ${counts.element + (floor?.elements.length ?? 0)} ncrosssect ${counts.section + (floor?.sections.length ?? 0)} nmat ${properties.materials.length} nbc ${bcs.length} nic 0 nltf 1 nset ${sets.length}`,
    ...nodes.map((n) => {
      const floor = floors.records.get(n.number);
      if (floor) return floor;
      const basis =
        n.connection?.basis ?? (n.objectId && frames.get(n.objectId));
      const lcs = basis
        ? ` lcs 6 ${basis.x.x} ${basis.x.y} ${basis.x.z} ${basis.y.x} ${basis.y.y} ${basis.y.z}`
        : "";
      const coords = `coords 3 ${n.x} ${n.y} ${n.z}`;
      if (n.connection)
        return `RigidArmNode ${n.number} ${coords} master ${n.master} dofidmask ${dofList} masterMask ${dofs.length} ${n.connection.masterMask.join(" ")} doftype ${dofs.length} ${n.connection.dofTypes.join(" ")}${lcs}`;
      if (n.master) {
        const joint = n.objectId && publicNodes.get(n.objectId);
        const mask = (value: number) =>
          `${dofs.length} ${dofs.map(([key]) => (joint && joint.restraints[key] ? 0 : value)).join(" ")}`;
        return `RigidArmNode ${n.number} ${coords}${lcs} master ${n.master} dofidmask ${dofList} mastermask ${mask(1)} doftype ${mask(2)}`;
      }
      const dofidmask =
        explicitDofs.has(n.number) || n.diaphragm
          ? ` dofidmask ${dofList}`
          : "";
      return `Node ${n.number} ${coords}${lcs}${dofidmask}`;
    }),
    ...(hasGroundSprings
      ? [`Node ${ground} coords 3 0 0 0 dofidmask ${dofList}`]
      : []),
    ...foundations.auxiliary,
    ...(floor?.nodes ?? []),
    ...elements.map((e) => {
      if (!spatial) return `Beam2d ${e.number} nodes 2 ${e.start} ${e.end}`;
      const z = axes.get(e.memberId)![2];
      return `Beam3d ${e.number} nodes 2 ${e.start} ${e.end} zaxis 3 ${z.x} ${z.y} ${z.z}`;
    }),
    ...springs,
    ...foundations.elements,
    ...modalElements,
    ...(floor?.elements ?? []),
    ...properties.sections,
    ...(floor?.sections ?? []),
    ...properties.materials,
    ...bcs,
    "ConstantFunction 1 f(t) 1",
    ...sets,
    "",
  ].join("\n");
  return {
    deck,
    nodes,
    elements,
    project: p,
    caseId,
    memberIntensities,
    ...(equivalentNodalLoads ? { equivalentNodalLoads } : {}),
    ...(floor ? { floor: floor.data } : {}),
  };
}

function numberList(line: string) {
  const result = line.trim().split(/\s+/).map(Number);
  if (result.some((n) => !Number.isFinite(n)))
    throw new Error(
      "O OOFEM retornou valores não finitos. Verifique a estabilidade e a escala do modelo.",
    );
  return result;
}

export function parseOofemOutput(
  rawOutput: string,
  input: AnalysisInput,
): AnalysisResult {
  if (
    !/^Finishing analysis on:/m.test(rawOutput) ||
    (rawOutput.match(/Output for time /g) || []).length !== 1
  )
    throw new Error(
      "Saída incompleta ou incompatível. Esperado um único passo estático concluído.",
    );
  if (/\b(?:nan|inf(?:inity)?)\b/i.test(rawOutput)) {
    const ids = input.project.members
      .filter((m) =>
        [m.connectionI, m.connectionJ].some(
          (c) => c && Object.values(c).some((v) => v.kind !== "rigid"),
        ),
      )
      .map((m) => m.id);
    throw new Error(
      "Resultado não finito. Análise rejeitada." +
        (ids.length
          ? ` Verifique mecanismos nas barras com liberações: ${ids.join(", ")}.`
          : ""),
    );
  }
  const nodeOutput = new Map<number, Map<number, number>>();
  for (const match of rawOutput.matchAll(
    /^(?:RigidArm|GeneralSlave|Slave)?Node\s+(\d+)\s+\(\s*\d+\):([\s\S]*?)(?=\n(?:RigidArm|GeneralSlave|Slave)?Node|\n\s*Element output)/gm,
  )) {
    const values = new Map<number, number>();
    const node = Number(match[1]);
    if (nodeOutput.has(node))
      throw new Error(`Deslocamento duplicado no nó ${node}.`);
    for (const v of match[2].matchAll(/dof\s+(\d+)\s+d\s+(\S+)/g)) {
      const dof = Number(v[1]);
      if (values.has(dof))
        throw new Error(`Deslocamento duplicado no nó ${node}, GL ${dof}.`);
      values.set(dof, numberList(v[2])[0]);
    }
    nodeOutput.set(node, values);
  }
  const reactionMap = new Map<string, number>();
  for (const m of rawOutput.matchAll(
    /Node\s+(\d+)\s+iDof\s+(\d+)\s+reaction\s+(\S+)/g,
  )) {
    const key = `${m[1]}:${m[2]}`;
    if (reactionMap.has(key))
      throw new Error(`Reação duplicada no nó ${m[1]}, GL ${m[2]}.`);
    reactionMap.set(key, numberList(m[3])[0]);
  }
  const floor = input.floor
    ? readFloor(rawOutput, input.floor, nodeOutput, reactionMap)
    : undefined;
  const metadata = {
    caseId: input.caseId,
    solver: rawOutput.match(/OOFEM ver\.[^\n]+/)?.[0] ?? "OOFEM",
    completedAt: new Date().toISOString(),
    rawOutput,
  };
  if (input.panels)
    return {
      ...metadata,
      displacements: {},
      reactions: [],
      members: {},
      panels: readPanels(rawOutput, input.panels, nodeOutput, reactionMap),
    };
  if (input.slab)
    return {
      ...metadata,
      displacements: {},
      reactions: [],
      members: {},
      slab: parseSlabOutput(rawOutput, input.slab, nodeOutput, reactionMap),
    };

  const spatial = input.project.mode === "spatial";
  const dofs = spatial ? spatialDofs : planarDofs;
  const modelNumbers = new Map(input.nodes.map((n) => [n.objectId, n.number]));
  const frames = new Map(
    input.project.nodes.flatMap(({ id, supportFrame }) =>
      supportFrame
        ? [[modelNumbers.get(id)!, supportBasis(supportFrame)] as const]
        : [],
    ),
  );
  const d = new Map<number, Displacement>();
  for (const [number, values] of nodeOutput) {
    if (!dofs.every(([, k]) => values.has(k))) continue;
    const basis =
      input.nodes[number - 1]?.connection?.basis ?? frames.get(number);
    let u = {
      x: values.get(1)!,
      y: spatial ? values.get(2)! : 0,
      z: values.get(3)!,
    };
    let r = {
      x: spatial ? values.get(4)! : 0,
      y: values.get(5)!,
      z: spatial ? values.get(6)! : 0,
    };
    if (basis) {
      u = supportToGlobal(u, basis);
      r = supportToGlobal(r, basis);
    }
    d.set(number, { ux: u.x, uy: u.y, uz: u.z, rx: r.x, ry: r.y, rz: r.z });
  }
  for (const n of input.nodes)
    if (!d.has(n.number))
      throw new Error(`Deslocamentos ausentes no nó de análise ${n.number}.`);
  for (const n of input.nodes) {
    if (!n.diaphragm) continue;
    const ref = input.nodes[n.diaphragm - 1],
      motion = d.get(ref.number)!,
      u = d.get(n.number)!;
    const dx = n.x - ref.x,
      dy = n.y - ref.y;
    for (const [actual, originValue, increment] of [
      [u.ux, motion.ux, -motion.rz * dy],
      [u.uy, motion.uy, motion.rz * dx],
      [u.rz, motion.rz, 0],
    ]) {
      if (
        Math.abs(actual - originValue - increment) >
        1e-12 + 2e-8 * (Math.abs(originValue) + Math.abs(increment))
      )
        throw new Error(
          `Deslocamento incompatível com a cinemática do diafragma no nó ${n.objectId}.`,
        );
    }
  }
  // Independent supports on the same rigid zone add constraint equations.
  // Check compatibility against the printed global motions before publishing.
  for (const n of input.nodes) {
    if (!n.master) continue;
    const joint = input.nodes[n.master - 1],
      m = d.get(n.master)!,
      s = d.get(n.number)!;
    const arm = subtract(n, joint);
    const theta = { x: m.rx, y: m.ry, z: m.rz },
      rotation = { x: s.rx, y: s.ry, z: s.rz };
    const u = { x: m.ux, y: m.uy, z: m.uz },
      actual = { x: s.ux, y: s.uy, z: s.uz };
    const expected = add(u, cross(theta, arm));
    const printTolerance = 2e-8;
    const connection = input.nodes[n.number - 1].connection;
    let incompatible: boolean;
    if (connection) {
      const { x, y, z } = connection.basis;
      const axes = spatial ? [x, y, z, x, y, z] : [x, z, y];
      const projection = (value: Point3, axis: Point3) =>
        value.x * axis.x + value.y * axis.y + value.z * axis.z;
      incompatible = connection.masterMask.some((rigid, index) => {
        if (!rigid) return false;
        const axis = axes[index];
        const expectedValue =
          index < (spatial ? 3 : 2)
            ? projection(expected, axis)
            : projection(theta, axis);
        const actualValue =
          index < (spatial ? 3 : 2)
            ? projection(actual, axis)
            : projection(rotation, axis);
        return (
          Math.abs(expectedValue - actualValue) >
          1e-12 +
            printTolerance * (Math.abs(expectedValue) + Math.abs(actualValue))
        );
      });
    } else {
      incompatible =
        distance(theta, rotation) > 1e-12 + printTolerance * length(theta) ||
        distance(expected, actual) >
          1e-12 + printTolerance * (length(u) + length(theta) * length(arm));
    }
    if (incompatible) {
      throw new Error(
        `O resultado do OOFEM é incompatível com o movimento rígido entre os nós de análise ${joint.number} e ${n.number}.`,
      );
    }
  }
  const forces = new Map<number, number[]>();
  for (const m of rawOutput.matchAll(
    /beam element\s+(\d+)\s+\(\s*\d+\)\s*:\r?\n[^\n]*local displacements[^\n]*\n[ \t]*local end forces[ \t]+([^\n]+)/g,
  )) {
    const f = numberList(m[2]);
    if (f.length === (spatial ? 12 : 6)) forces.set(Number(m[1]), f);
  }
  const members: Record<string, Station[]> = {};
  const floorNodes = new Set(input.floor?.traces.map((trace) => trace.beam));
  const hasJump = (id: number) => {
    const node = input.nodes[id - 1];
    return (
      node.objectId ||
      node.master ||
      node.pointLoadStation ||
      floorNodes.has(id)
    );
  };
  for (const e of input.elements) {
    const f = forces.get(e.number);
    if (!f)
      throw new Error(`Esforços ausentes no elemento de análise ${e.number}.`);
    const stations = (members[e.memberId] ??= []);
    const station = (end: boolean): Station => {
      const t = end ? e.t1 : e.t0;
      const displacement = d.get(end ? e.end : e.start)!;
      const sign = end ? 1 : -1;
      if (spatial) {
        // Resultants act on the positive local-x face of the cut.
        const [n, vy, vz, mx, my, mz] = (end ? f.slice(6) : f.slice(0, 6)).map(
          (value) => sign * value,
        );
        return { t, ...displacement, n, vy, vz, mx, my, mz, v: vz, m: my };
      }
      const offset = end ? 3 : 0;
      const n = sign * f[offset],
        v = -sign * f[offset + 1],
        m = -sign * f[offset + 2];
      return { t, ...displacement, n, v, m, vy: 0, vz: v, mx: 0, my: m, mz: 0 };
    };
    // Internal editable joints can exchange forces with loads, supports and other bars.
    if (!stations.length) stations.push(station(false));
    else if (hasJump(e.start))
      stations.push({ ...station(false), side: "right" });
    const end = station(true);
    if (e.t1 < 1 && hasJump(e.end)) end.side = "left";
    stations.push(end);
  }
  const reactions: Reaction[] = [];
  const printedLocalReactions: Reaction[] = [];
  const analysisCase = input.project.analysisCases.find(
    (c) => c.id === input.caseId,
  );
  const imposed = input.equivalentNodalLoads
    ? new Map()
    : caseMotions(input.project, analysisCase!);
  for (const n of input.project.nodes) {
    if (!hasSupport(n)) continue;
    const num = modelNumbers.get(n.id)!;
    const result = nodalLoad(n.id),
      prescribed = nodalLoad(n.id);
    const localDisplacements = nodeOutput.get(num)!;
    for (const [key, dof, axis] of dofs) {
      if (n.restraints[key]) {
        const expected = imposed.get(n.id)?.[key] ?? 0;
        if (
          Math.abs(localDisplacements.get(dof)! - expected) >
          1e-12 + 2e-8 * Math.abs(expected)
        )
          throw new Error(
            `Movimento calculado incompatível com a prescrição em ${n.name}, ${key.toUpperCase()} no referencial do apoio.`,
          );
        const value = reactionMap.get(`${num}:${dof}`);
        if (value === undefined)
          throw new Error(`Reação ausente em ${n.name}, ${key}.`);
        prescribed[axis] = result[axis] = value;
      } else if (hasSpring(n, key)) {
        // Use the printed nodal component in the support frame to recover the
        // action of the spring on the structure at the physical node.
        const value = -n.springs![key]! * localDisplacements.get(dof)!;
        if (!Number.isFinite(value))
          throw new Error(
            `Reação de mola fora do intervalo numérico em ${n.name}, ${key}.`,
          );
        result[axis] = value === 0 ? 0 : value;
      }
    }
    if (n.foundation) {
      const reaction = foundationReaction(
        n.foundation,
        dofs.map(([, dof]) => localDisplacements.get(dof)!),
      );
      dofs.forEach(([, , axis], i) => {
        result[axis] += reaction[i];
      });
    }
    const basis = frames.get(num);
    if (basis) {
      printedLocalReactions.push(prescribed);
      const force = supportToGlobal(
        { x: result.fx, y: result.fy, z: result.fz },
        basis,
      );
      const moment = supportToGlobal(
        { x: result.mx, y: result.my, z: result.mz },
        basis,
      );
      reactions.push({
        nodeId: n.id,
        fx: force.x,
        fy: force.y,
        fz: force.z,
        mx: moment.x,
        my: moment.y,
        mz: moment.z,
      });
    } else reactions.push(result);
  }
  checkEquilibrium(
    input.project,
    input.caseId,
    reactions,
    printedLocalReactions,
    floor?.stations,
    input.equivalentNodalLoads?.map(({ node, force, moment }) => ({
      point: input.nodes[node - 1],
      force,
      moment,
    })),
  );
  return {
    ...metadata,
    displacements: Object.fromEntries(
      input.nodes
        .filter((n) => n.objectId)
        .map((n) => [n.objectId!, d.get(n.number)!]),
    ),
    reactions,
    members,
    memberIntensities: input.memberIntensities,
    ...(floor ? { floor, slab: floor.panels[0] } : {}),
  };
}

// OOFEM 3.0 prints reactions with %.4e. Bound the half-unit of the last digit
// before projecting local components, which can cancel along a global axis.
function reactionPrintError(value: number) {
  return value === 0
    ? 0
    : 0.5 * 10 ** (Math.floor(Math.log10(Math.abs(value))) - 4);
}

export function checkEquilibrium(
  p: Project,
  caseId: string,
  reactions: Reaction[],
  printedLocalReactions: readonly Reaction[] = [],
  beamTransfers: readonly { point: Point3; beamForce: number }[] = [],
  modalActions?: readonly { point: Point3; force: Point3; moment: Point3 }[],
) {
  const sum = [0, 0, 0, 0, 0, 0];
  const magnitudes = [1, 1, 1, 1, 1, 1];
  const reference = p.nodes[0] ?? origin;
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const members = new Map(p.members.map((m) => [m.id, m]));
  const rounding = [0, 0, 0, 0, 0, 0];
  for (const local of printedLocalReactions) {
    const node = byId.get(local.nodeId)!;
    const basis = supportBasis(node.supportFrame);
    const lever = subtract(node, reference);
    for (const key of coordinates) {
      const axis = basis[key];
      const arm = cross(lever, axis);
      const df = reactionPrintError(local[`f${key}`]);
      const dm = reactionPrintError(local[`m${key}`]);
      for (const [i, global] of coordinates.entries()) {
        rounding[i] += Math.abs(axis[global]) * df;
        rounding[i + 3] +=
          Math.abs(arm[global]) * df + Math.abs(axis[global]) * dm;
      }
    }
  }
  const accumulate = (force: Point3, moment: Point3, point: Point3) => {
    const lever = subtract(point, reference);
    const induced = cross(lever, force);
    const net = add(moment, induced);
    [force.x, force.y, force.z, net.x, net.y, net.z].forEach((value, i) => {
      sum[i] += value;
    });
    // Scale moment tolerance by each printed reaction's contribution before cancellation.
    [
      force.x,
      force.y,
      force.z,
      Math.abs(moment.x) +
        Math.abs(lever.y * force.z) +
        Math.abs(lever.z * force.y),
      Math.abs(moment.y) +
        Math.abs(lever.z * force.x) +
        Math.abs(lever.x * force.z),
      Math.abs(moment.z) +
        Math.abs(lever.x * force.y) +
        Math.abs(lever.y * force.x),
    ].forEach((value, i) => {
      magnitudes[i] += Math.abs(value);
    });
  };
  const accumulateNodal = (f: Reaction, factor: number) =>
    accumulate(
      scale({ x: f.fx, y: f.fy, z: f.fz }, factor),
      scale({ x: f.mx, y: f.my, z: f.mz }, factor),
      byId.get(f.nodeId)!,
    );
  for (const station of beamTransfers)
    accumulate({ x: 0, y: 0, z: station.beamForce }, origin, station.point);
  for (const r of reactions) {
    accumulateNodal(r, 1);
  }
  for (const { point, force, moment } of modalActions ?? [])
    accumulate(force, moment, point);
  const factors = modalActions
    ? []
    : p.analysisCases.find((c) => c.id === caseId)!.factors;
  for (const f of factors) {
    const pat = p.loadPatterns.find((l) => l.id === f.patternId)!;
    if (!f.factor) continue;
    for (const l of [
      ...pat.nodal,
      ...patternWind(byId, p.mode, pat).flatMap((w) => w.loads),
    ])
      accumulateNodal(l, f.factor);
    for (const load of pat.points ?? []) {
      const m = members.get(load.memberId)!;
      const line = memberAxis(m, byId.get(m.start)!, byId.get(m.end)!);
      const v = scale(
        actionVector(load, beamAxes(line.start, line.end, m.roll, p.mode)),
        f.factor,
      );
      accumulate(
        load.kind === "force" ? v : origin,
        load.kind === "moment" ? v : origin,
        interpolate(
          line.start,
          line.end,
          pointFraction(load.position, line.span),
        ),
      );
    }
    for (const load of pat.tributaryLoads ?? []) {
      const panel = p.loadPanels!.find((v) => v.id === load.panelId)!;
      const rect = loadPanelGeometry(p, panel);
      accumulate(
        tributaryForce(load.axis, load.pressure * rect.area * f.factor),
        origin,
        rect.center,
      );
    }
    for (const load of pat.distributed ?? []) {
      const m = members.get(load.memberId)!,
        line = memberAxis(m, byId.get(m.start)!, byId.get(m.end)!);
      const basis = beamAxes(line.start, line.end, m.roll, p.mode),
        [a, b] = loadInterval(load, line.span);
      const q0 = globalIntensity(load.qStart, load.system, basis),
        q1 = globalIntensity(load.qEnd, load.system, basis);
      // About the interval midpoint the first moment remains nonzero for q0 = −q1.
      const pa = interpolate(line.start, line.end, a / line.span),
        pb = interpolate(line.start, line.end, b / line.span);
      const force = scale(add(q0, q1), ((b - a) * f.factor) / 2);
      const couple = cross(
        subtract(pb, pa),
        scale(subtract(q1, q0), ((b - a) * f.factor) / 12),
      );
      accumulate(force, couple, interpolate(pa, pb, 0.5));
    }
    for (const l of [...pat.uniform, ...selfWeightSummary(p, pat).members]) {
      const m = members.get(l.memberId)!;
      const a = byId.get(m.start)!,
        b = byId.get(m.end)!;
      const line = memberAxis(m, a, b);
      accumulate(
        scale({ x: l.qx, y: l.qy, z: l.qz }, line.span * f.factor),
        origin,
        interpolate(line.start, line.end, 0.5),
      );
    }
  }
  if (
    sum.some(
      (v, i) =>
        !Number.isFinite(v) || Math.abs(v) > 1e-3 * magnitudes[i] + rounding[i],
    )
  )
    throw new Error(
      "A saída não fechou o equilíbrio global de forças e momentos. Resultados rejeitados.",
    );
}
