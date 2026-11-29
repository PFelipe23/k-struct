import { beamAxes, localComponents, scale } from "../domain/geometry";
import {
  axlePositions,
  movingDirection,
  routePrecision,
  validateMovingOptions,
  type AxlePosition,
  type MovingOptions,
  type MovingProbe,
  type MovingRoute,
  type PassingSide,
} from "../domain/movingLoads";
import { defaultSelfWeight, nodalLoad, type Project } from "../domain/model";
import { prepareMemberDiagram } from "./memberDiagram";
import {
  exportOofem,
  parseOofemOutput,
  type AnalysisInput,
  type AnalysisResult,
} from "./oofem";

const unitAction = 1000; // N in the reference deck, divided back to an ordinate per N
const maximumSamples = 161;
const movingCase = {
  id: "moving",
  name: "Carga móvel",
  type: "linear-static" as const,
  factors: [{ patternId: "moving", factor: 1 }],
};

export interface InfluenceOrdinate {
  s: number;
  value: number;
  before: number;
  after: number;
}

interface ExtremeCandidate {
  position: number;
  side: PassingSide;
  estimate: number;
}
interface MovingExtreme extends ExtremeCandidate {
  value: number;
  axles: AxlePosition[];
  structure: AnalysisResult;
}

export interface MovingResult {
  options: MovingOptions;
  route: MovingRoute;
  line: InfluenceOrdinate[];
  candidateCount: number;
  minimum: MovingExtreme;
  maximum: MovingExtreme;
}

function distinct(values: number[], eps: number) {
  const result: number[] = [];
  for (const value of values.sort((a, b) => a - b))
    if (!result.length || value - result.at(-1)! > eps) result.push(value);
  return result;
}

function uniformSamples(length: number, step: number) {
  const intervals = Math.ceil(length / step);
  if (intervals >= maximumSamples)
    throw new Error(
      `O passo solicitado excede ${maximumSamples} amostras unitárias. Aumente o passo.`,
    );
  return Array.from({ length: intervals - 1 }, (_, i) => (i + 1) * step);
}

function probePiece(route: MovingRoute, probe: MovingProbe) {
  if (probe.kind === "reaction") return;
  const piece = route.pieces.find(
    ({ memberId }) => memberId === probe.memberId,
  );
  return (
    piece && {
      piece,
      s: piece.start + (piece.forward ? probe.t : 1 - probe.t) * piece.span,
    }
  );
}

function influencePositions(route: MovingRoute, options: MovingOptions) {
  const probe = probePiece(route, options.probe);
  // Give physical events precedence over a numerically coincident grid point.
  const eps = routePrecision(route);
  const events = route.nodes.map(({ s }) => s);
  if (probe && events.every((s) => Math.abs(s - probe.s) > eps))
    events.push(probe.s);
  const grid = uniformSamples(route.length, options.step).filter((s) =>
    events.every((event) => Math.abs(s - event) > eps),
  );
  const result = distinct([...events, ...grid], eps);
  if (result.length > maximumSamples)
    throw new Error(
      `A rota exige mais de ${maximumSamples} amostras. Aumente o passo ou divida a rota.`,
    );
  return result;
}

export function movingInput(
  project: Project,
  options: MovingOptions,
  axles: AxlePosition[],
) {
  const direction = movingDirection(options.direction);
  const nodal = new Map<string, ReturnType<typeof nodalLoad>>();
  const points: NonNullable<Project["loadPatterns"][number]["points"]> = [];
  for (const axle of axles) {
    const vector = scale(direction, axle.force);
    if (axle.nodeId) {
      const force = nodal.get(axle.nodeId) ?? nodalLoad(axle.nodeId);
      force.fx += vector.x;
      force.fy += vector.y;
      force.fz += vector.z;
      nodal.set(axle.nodeId, force);
    } else {
      points.push({
        id: `axle-${axle.number}`,
        memberId: axle.memberId,
        kind: "force",
        system: "global",
        position: { kind: "relative", value: axle.t },
        components: vector,
      });
    }
  }
  const input = exportOofem(
    {
      ...project,
      loadPatterns: [
        {
          id: "moving",
          name: "Veículo transitório",
          selfWeight: defaultSelfWeight(),
          nodal: [...nodal.values()],
          points,
          uniform: [],
          pressure: [],
        },
      ],
      analysisCases: [movingCase],
      resultCombinations: [],
      resultEnvelopes: [],
      combinationProfile: undefined,
    },
    movingCase.id,
  );
  return input;
}

function sectionJump(
  project: Project,
  probe: Extract<MovingProbe, { kind: "section" }>,
  route: MovingRoute,
  force: AxlePosition,
  options: MovingOptions,
) {
  const { piece } = probePiece(route, probe)!;
  const a = piece.forward ? piece.from : piece.to;
  const b = piece.forward ? piece.to : piece.from;
  const f = localComponents(
    scale(movingDirection(options.direction), force.force),
    beamAxes(a, b, piece.member.roll, project.mode),
  );
  switch (probe.component) {
    case "n":
      return -f.x;
    case "v":
      return f.z;
    case "vy":
      return -f.y;
    case "vz":
      return -f.z;
    default:
      return 0;
  }
}

function readMovingResponse(
  input: AnalysisInput,
  result: AnalysisResult,
  options: MovingOptions,
  route: MovingRoute,
  axles: AxlePosition[],
  side: PassingSide,
) {
  const { probe } = options;
  if (probe.kind === "reaction") {
    const reaction = result.reactions.find(
      ({ nodeId }) => nodeId === probe.nodeId,
    );
    if (!reaction)
      throw new Error("A reação solicitada não está na saída do OOFEM.");
    return reaction[probe.component];
  }
  const target = probePiece(route, probe);
  const force =
    target && side !== "exact"
      ? axles.find(({ s }) => Math.abs(s - target.s) <= routePrecision(route))
      : undefined;
  let cutSide = probe.side;
  let correction = 0;
  if (target && force) {
    const approachesFromI = (side === "before") === target.piece.forward;
    // At an interior cut, the right face includes the axle approaching from i.
    // At a physical end only the inner cut exists, so recover its limit
    // by adding or removing the axle's force on that face.
    if (probe.t > 0 && probe.t < 1)
      cutSide = approachesFromI ? "right" : "left";
    else if (probe.t === 1 && approachesFromI)
      correction = sectionJump(input.project, probe, route, force, options);
    else if (probe.t === 0 && !approachesFromI)
      correction = -sectionJump(input.project, probe, route, force, options);
  }
  const diagram = prepareMemberDiagram(
    input.project,
    probe.memberId,
    [
      {
        id: movingCase.id,
        name: movingCase.name,
        factors: [{ caseId: movingCase.id, factor: 1 }],
      },
    ],
    new Map([[movingCase.id, result]]),
  );
  const read = diagram.read({ t: probe.t, side: cutSide }, probe.component);
  if (read.method === "nearest")
    throw new Error(
      "A seção de consulta não pôde ser recuperada entre as estações do OOFEM.",
    );
  return read.max.forces[probe.component] + correction;
}

export function influenceAt(
  line: InfluenceOrdinate[],
  s: number,
  side: PassingSide,
  eps: number,
) {
  if (s < line[0].s - eps || s > line.at(-1)!.s + eps) return 0;
  let lo = 0,
    hi = line.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (line[mid].s < s - eps) lo = mid + 1;
    else hi = mid;
  }
  const b = line[lo];
  if (Math.abs(b.s - s) <= eps) return b[side === "exact" ? "value" : side];
  const a = line[lo - 1];
  return a.after + ((b.before - a.after) * (s - a.s)) / (b.s - a.s);
}

function scanVehicle(
  route: MovingRoute,
  line: InfluenceOrdinate[],
  options: MovingOptions,
) {
  const eps = routePrecision(route);
  const positions = distinct(
    options.axles.flatMap(({ offset }) => line.map(({ s }) => offset + s)),
    eps,
  );
  let minimum: ExtremeCandidate | undefined,
    maximum: ExtremeCandidate | undefined;
  for (const position of positions) {
    for (const side of ["exact", "before", "after"] as const) {
      const estimate = options.axles.reduce(
        (sum, { offset, force }) =>
          sum + force * influenceAt(line, position - offset, side, eps),
        0,
      );
      if (!Number.isFinite(estimate))
        throw new Error("O veículo gera respostas fora do intervalo numérico.");
      const candidate = { position, side, estimate };
      if (
        !minimum ||
        estimate <
          minimum.estimate -
            1e-10 * Math.max(1, Math.abs(minimum.estimate), Math.abs(estimate))
      )
        minimum = candidate;
      if (
        !maximum ||
        estimate >
          maximum.estimate +
            1e-10 * Math.max(1, Math.abs(maximum.estimate), Math.abs(estimate))
      )
        maximum = candidate;
    }
  }
  return {
    minimum: minimum!,
    maximum: maximum!,
    candidateCount: positions.length,
  };
}

export async function solveMovingLoads(
  project: Project,
  options: MovingOptions,
  execute: (
    input: AnalysisInput,
    index: number,
    total: number,
  ) => Promise<string>,
  signal?: AbortSignal,
): Promise<MovingResult> {
  const route = validateMovingOptions(project, options);
  const positions = influencePositions(route, options);
  let index = 0;
  const solve = async (axles: AxlePosition[]) => {
    signal?.throwIfAborted();
    const input = movingInput(project, options, axles);
    const output = await execute(input, ++index, positions.length + 2);
    signal?.throwIfAborted();
    return { input, result: parseOofemOutput(output, input) };
  };
  const line: InfluenceOrdinate[] = [];
  const eps = routePrecision(route);
  const event = probePiece(route, options.probe);
  for (const s of positions) {
    const axles = axlePositions(route, [{ offset: 0, force: unitAction }], s);
    const { input, result } = await solve(axles);
    const read = (side: PassingSide) =>
      readMovingResponse(input, result, options, route, axles, side) /
      unitAction;
    const value = read("exact");
    const atProbe = event && Math.abs(event.s - s) <= eps;
    line.push({
      s,
      value,
      before: s === 0 ? 0 : atProbe ? read("before") : value,
      after: s === route.length ? 0 : atProbe ? read("after") : value,
    });
  }
  const scan = scanVehicle(route, line, options);
  const confirm = async (
    candidate: ExtremeCandidate,
  ): Promise<MovingExtreme> => {
    const axles = axlePositions(
      route,
      options.axles,
      candidate.position,
      candidate.side,
    );
    const { input, result } = await solve(axles);
    return {
      ...candidate,
      axles,
      structure: result,
      value: readMovingResponse(
        input,
        result,
        options,
        route,
        axles,
        candidate.side,
      ),
    };
  };
  const minimum = await confirm(scan.minimum);
  const maximum = await confirm(scan.maximum);
  return {
    options,
    route,
    line,
    candidateCount: scan.candidateCount,
    minimum,
    maximum,
  };
}
