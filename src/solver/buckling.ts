import {
  add,
  cross,
  dot,
  interpolate,
  length,
  origin,
  scale,
  subtract,
  type Point3,
} from "../domain/geometry";
import type { Project } from "../domain/model";
import { caseMotions } from "../domain/prescribedMotions";
import {
  exportOofem,
  parseStabilityReference,
  readBeamEndForces,
  readGlobalDisplacements,
  readNodalOutput,
  type AnalysisInput,
  type Displacement,
  type MemberShape,
} from "./oofem";

export const bucklingTolerance = 1e-8;
export const maximumBucklingModes = 6;

interface BucklingInput extends AnalysisInput {
  modesRequested: number;
}

export interface BucklingMode {
  number: number;
  factor: number;
  interpretation: "positive" | "reverse" | "rigid" | "regularized";
  shape: MemberShape | null;
}

export interface BucklingResult {
  caseId: string;
  modes: BucklingMode[];
  axial: { memberId: string; t0: number; t1: number; n: number }[];
  hasCompression: boolean;
  force: Point3;
  moment: Point3;
  about: Point3;
}

export function bucklingModelError(project: Project) {
  if (
    !project.members.length ||
    project.slabs.length ||
    project.surfacePanels?.length
  )
    return "A flambagem linear requer um modelo de barras Beam2d ou Beam3d.";
  if (
    project.diaphragms?.length ||
    project.nodes.some(({ foundation }) => foundation) ||
    project.members.some(
      ({ offsets, connectionI, connectionJ }) =>
        offsets ||
        [connectionI, connectionJ].some(
          (c) => c && Object.values(c).some(({ kind }) => kind !== "rigid"),
        ),
    )
  )
    return "O solver de flambagem admite apoios rígidos ou molas nodais e barras sem offsets, liberações, diafragmas ou fundações acopladas.";
  return "";
}

export function exportBuckling(
  project: Project,
  caseId: string,
  count: number,
): BucklingInput {
  const modelError = bucklingModelError(project);
  if (modelError) throw new Error(modelError);
  if (!Number.isInteger(count) || count < 1 || count > maximumBucklingModes)
    throw new Error(`Solicite entre 1 e ${maximumBucklingModes} modos.`);
  const input = exportOofem(project, caseId);
  const reference = input.project.analysisCases.find(
    ({ id }) => caseId === id,
  )!;
  if (
    [...caseMotions(input.project, reference).values()].some((motion) =>
      Object.values(motion).some(Boolean),
    )
  )
    throw new Error(
      "Os vínculos do problema de autovalores exigem movimentos prescritos nulos no caso de referência.",
    );
  if (
    /^(?:RigidArmNode|GeneralSlaveNode|SlaveNode|LinearConstraintBC) /m.test(
      input.deck,
    )
  )
    throw new Error(
      "A flambagem linear não suporta as equações de vínculo deste modelo.",
    );

  const dofs =
    project.mode === "planar"
      ? (["ux", "uz", "ry"] as const)
      : (["ux", "uy", "uz", "rx", "ry", "rz"] as const);
  const nodes = new Map(input.project.nodes.map((node) => [node.id, node]));
  const equations = input.nodes.reduce(
    (sum, { objectId }) =>
      sum +
      dofs.filter((key) => !nodes.get(objectId ?? "")?.restraints[key]).length,
    0,
  );
  if (!equations)
    throw new Error(
      "O modelo não tem graus de liberdade para extrair modos de flambagem.",
    );
  const modesRequested = Math.min(equations, count);
  const lines = input.deck.split("\n");
  lines[1] = "KStruct - elastic linear buckling - SI N m kg s";
  lines[2] = `LinearStability nroot ${modesRequested} rtolv ${bucklingTolerance} stype 0`;
  return { ...input, deck: lines.join("\n"), modesRequested };
}

const translation = ({ ux, uy, uz }: Displacement) => ({ x: ux, y: uy, z: uz });

function bucklingShape(block: string, input: BucklingInput) {
  const displacements = readGlobalDisplacements(input, readNodalOutput(block));
  let maxTranslation = 0;
  let maxBending = 0;
  let maxMotion = 0;
  const shape: MemberShape = {};
  for (const { memberId, start, end, t0, t1 } of input.elements) {
    const axis = subtract(input.nodes[end - 1], input.nodes[start - 1]);
    const span = length(axis);
    const unit = scale(axis, 1 / span);
    const a = displacements.get(start)!;
    const b = displacements.get(end)!;
    const u = translation(a);
    const v = translation(b);
    const rotation = ({ rx, ry, rz }: Displacement): Point3 => ({
      x: rx,
      y: ry,
      z: rz,
    });
    const slopeI = cross(rotation(a), axis);
    const slopeJ = cross(rotation(b), axis);
    const relative = subtract(v, u);
    const axial = scale(unit, dot(relative, unit));
    const transverse = subtract(relative, axial);
    maxMotion = Math.max(
      maxMotion,
      length(relative),
      span * length(rotation(a)),
      span * length(rotation(b)),
    );
    maxBending = Math.max(
      maxBending,
      length(transverse),
      length(slopeI),
      length(slopeJ),
    );

    const stations = (shape[memberId] ??= []);
    // Cubic Hermite for the transverse trace, linear interpolation along the
    // element axis. This also draws a mode with rotations but no end translation.
    for (let i = stations.length ? 1 : 0; i <= 4; i++) {
      const x = i / 4;
      const correction = scale(transverse, x * x * (3 - 2 * x) - x);
      const slopes = add(
        scale(slopeI, x * (1 - x) ** 2),
        scale(slopeJ, x * x * (x - 1)),
      );
      const p = add(interpolate(u, v, x), add(correction, slopes));
      maxTranslation = Math.max(maxTranslation, length(p));
      stations.push({
        t: i === 4 ? t1 : t0 + (t1 - t0) * x,
        ux: p.x,
        uy: p.y,
        uz: p.z,
      });
    }
  }
  if (
    !maxMotion ||
    maxBending <= 1e-6 * maxMotion ||
    maxTranslation <= 1e-12 * maxMotion
  )
    return null;
  for (const stations of Object.values(shape))
    for (const s of stations) {
      s.ux /= maxTranslation;
      s.uy /= maxTranslation;
      s.uz /= maxTranslation;
    }
  return shape;
}

export function parseBuckling(
  output: string,
  log: string,
  input: BucklingInput,
): BucklingResult {
  const referenceStart = output.search(/^Linear solution\r?$/m);
  const modes = [
    ...output.matchAll(
      /^Eigen vector no\. (\d+), corresponding eigen value is[ \t]+(\S+)[ \t]*\r?$/gm,
    ),
  ];
  const finish = output.search(/^Finishing analysis on:/m);
  const first = modes[0]?.index ?? -1;
  if (
    !/^Linear Stability:\r?$/m.test(output) ||
    referenceStart < 0 ||
    modes.length !== input.modesRequested ||
    first <= referenceStart ||
    finish <= modes.at(-1)!.index
  )
    throw new Error(
      "Saída de flambagem incompleta ou incompatível com o OOFEM 3.0.",
    );
  const referenceBlock = output.slice(referenceStart, first);
  const reference = parseStabilityReference(referenceBlock, input);
  const spatial = input.project.mode === "spatial";
  const endForces = readBeamEndForces(referenceBlock, spatial);
  const axial = input.elements.map(({ number, memberId, t0, t1 }) => {
    const f = endForces.get(number)!;
    return { memberId, t0, t1, n: (f[spatial ? 6 : 3] - f[0]) / 2 };
  });
  const nodes = new Map(input.project.nodes.map((node) => [node.id, node]));
  const about = input.project.nodes[0];
  let force = origin;
  let moment = origin;
  let referenceScale = 0;
  for (const r of reference.reactions) {
    const reaction = { x: r.fx, y: r.fy, z: r.fz };
    force = subtract(force, reaction);
    moment = subtract(
      moment,
      add(
        { x: r.mx, y: r.my, z: r.mz },
        cross(subtract(nodes.get(r.nodeId)!, about), reaction),
      ),
    );
    referenceScale = Math.max(referenceScale, length(reaction));
  }
  for (const stations of Object.values(reference.members))
    for (const s of stations)
      referenceScale = Math.max(
        referenceScale,
        Math.abs(s.n),
        Math.hypot(s.vy, s.vz),
      );
  const axialTolerance = Math.max(1e-9, 1e-8 * referenceScale);
  const hasCompression = axial.some(({ n }) => n < -axialTolerance);
  const result: BucklingResult = {
    caseId: input.caseId,
    modes: [],
    axial,
    hasCompression,
    force,
    moment,
    about,
  };
  if (!axial.some(({ n }) => Math.abs(n) > axialTolerance)) return result;

  if (
    !/Convergence reached for RTOL=/i.test(log) ||
    /convergence not reached/i.test(log)
  )
    throw new Error(
      "O OOFEM não confirmou a convergência dos autovalores. Reduza a quantidade de modos ou revise as ações e a malha.",
    );

  result.modes = modes.map((match, i) => {
    const number = Number(match[1]);
    const factor = Number(match[2]);
    if (number !== i + 1 || !Number.isFinite(factor))
      throw new Error(
        "O OOFEM não retornou fatores finitos para os modos pedidos. Revise o estado axial ou solicite menos modos.",
      );
    if (factor === 0)
      return { number, factor, interpretation: "rigid", shape: null };
    const shape = bucklingShape(
      output.slice(
        match.index + match[0].length,
        modes[i + 1]?.index ?? finish,
      ),
      input,
    );
    if (!shape || (factor > 0 && !hasCompression))
      return { number, factor, interpretation: "regularized", shape: null };
    if (
      !Number.isFinite(length(scale(force, factor))) ||
      !Number.isFinite(length(scale(moment, factor)))
    )
      throw new Error(
        "O carregamento crítico está fora do intervalo numérico.",
      );
    return {
      number,
      factor,
      interpretation: factor > 0 ? "positive" : "reverse",
      shape,
    };
  });
  return result;
}
