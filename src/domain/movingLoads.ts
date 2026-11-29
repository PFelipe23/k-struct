import { connectionStations } from "./beamMesh";
import { distance, interpolate, tolerance, type Point3 } from "./geometry";
import type { Member, Project, StructuralNode } from "./model";
import { hasSupport } from "./supports";
import type { MemberForceComponent } from "../solver/combinations";
import type { Reaction } from "../solver/oofem";

export const movingDirections = ["-Z", "+Z", "-X", "+X", "-Y", "+Y"] as const;
export type MovingDirection = (typeof movingDirections)[number];
export type RouteMember = { memberId: string; forward: boolean };
export type VehicleAxle = { offset: number; force: number };
export type MovingProbe =
  | {
      kind: "reaction";
      nodeId: string;
      component: keyof Omit<Reaction, "nodeId">;
    }
  | {
      kind: "section";
      memberId: string;
      t: number;
      side: "left" | "right";
      component: MemberForceComponent;
    };

export interface MovingOptions {
  route: RouteMember[];
  axles: VehicleAxle[];
  direction: MovingDirection;
  probe: MovingProbe;
  step: number;
}

export interface RoutePiece extends RouteMember {
  member: Member;
  from: StructuralNode;
  to: StructuralNode;
  start: number;
  end: number;
  span: number;
}

export interface MovingRoute {
  pieces: RoutePiece[];
  length: number;
  nodes: { s: number; id: string }[];
}

export type PassingSide = "exact" | "before" | "after";
export interface AxlePosition {
  number: number;
  s: number;
  force: number;
  memberId: string;
  t: number;
  point: Point3;
  nodeId?: string;
}

export interface MovingOverlay {
  route: MovingRoute;
  axles: AxlePosition[];
  direction: Point3;
}

export function routePrecision(route: MovingRoute) {
  return Math.min(1e-7, Math.max(1e-10, route.length * 1e-12));
}

export function movingDirection(direction: MovingDirection): Point3 {
  const key = direction[1].toLowerCase() as keyof Point3;
  return { x: 0, y: 0, z: 0, [key]: direction[0] === "-" ? -1 : 1 };
}

export function buildMovingRoute(
  project: Project,
  selection: readonly RouteMember[],
): MovingRoute {
  if (!selection.length || selection.length > 40)
    throw new Error("Inclua entre 1 e 40 barras na rota.");
  const members = new Map(project.members.map((member) => [member.id, member]));
  const nodes = new Map(project.nodes.map((node) => [node.id, node]));
  const joints = connectionStations(project);
  const usedBars = new Set<string>();
  const usedNodes = new Set<string>();
  const route: MovingRoute = { pieces: [], length: 0, nodes: [] };
  for (const entry of selection) {
    const member = members.get(entry.memberId);
    if (!member) throw new Error("A rota contém uma barra inexistente.");
    if (usedBars.has(member.id))
      throw new Error("Uma barra só pode aparecer uma vez na rota.");
    usedBars.add(member.id);
    if (
      member.offsets ||
      [member.connectionI, member.connectionJ].some(
        (end) =>
          end && [end.ux, end.uy, end.uz].some((dof) => dof.kind !== "rigid"),
      )
    )
      throw new Error(
        `${member.name}: a rota requer transmissão das translações e eixo sem offsets.`,
      );
    const from = nodes.get(entry.forward ? member.start : member.end)!;
    const to = nodes.get(entry.forward ? member.end : member.start)!;
    const previous = route.pieces.at(-1);
    if (previous && previous.to.id !== from.id)
      throw new Error(
        `${previous.member.name} e ${member.name} não compartilham o nó consecutivo. Confira a ordem e o sentido.`,
      );
    const span = distance(from, to);
    const end = route.length + span;
    if (!Number.isFinite(end) || span < tolerance || end <= route.length)
      throw new Error(`${member.name}: comprimento inválido na rota.`);
    if (!previous) {
      usedNodes.add(from.id);
      route.nodes.push({ s: 0, id: from.id });
    }
    const internal = (joints.get(member.id) ?? [])
      .map(({ t, nodeId }) => ({
        s: route.length + (entry.forward ? t : 1 - t) * span,
        id: nodeId,
      }))
      .sort((a, b) => a.s - b.s);
    for (const joint of [...internal, { s: end, id: to.id }]) {
      if (usedNodes.has(joint.id))
        throw new Error(
          "A rota retorna a um nó. Selecione um caminho contínuo sem laços ou bifurcações repetidas.",
        );
      usedNodes.add(joint.id);
      route.nodes.push(joint);
    }
    route.pieces.push({
      ...entry,
      member,
      from,
      to,
      start: route.length,
      end,
      span,
    });
    route.length = end;
  }
  return route;
}

export function movingModelError(project: Project) {
  return project.slabs.length || project.surfacePanels?.length
    ? "Cargas móveis requerem um modelo de barras sem lajes ou painéis estruturais."
    : "";
}

export const movingSections = {
  planar: ["n", "v", "m"],
  spatial: ["n", "vy", "vz", "mx", "my", "mz"],
} as const;
export const movingReactions = {
  planar: ["fx", "fz", "my"],
  spatial: ["fx", "fy", "fz", "mx", "my", "mz"],
} as const;

export function validateMovingOptions(
  project: Project,
  options: MovingOptions,
): MovingRoute {
  const scope = movingModelError(project);
  if (scope) throw new Error(scope);
  if (
    !movingDirections.includes(options.direction) ||
    (project.mode === "planar" && options.direction.endsWith("Y"))
  )
    throw new Error(
      "Escolha um sentido global compatível com o plano do modelo.",
    );
  if (!Number.isFinite(options.step) || options.step <= 0)
    throw new Error("Informe um passo de varredura finito e positivo.");
  if (!options.axles.length || options.axles.length > 12)
    throw new Error("Cadastre entre 1 e 12 eixos.");
  options.axles.forEach(({ offset, force }, i) => {
    if (
      !Number.isFinite(force) ||
      force <= 0 ||
      !Number.isFinite(offset) ||
      (i === 0
        ? offset !== 0
        : offset - options.axles[i - 1].offset < tolerance)
    )
      throw new Error(
        "Use forças positivas e distâncias acumuladas crescentes. O primeiro eixo tem distância zero.",
      );
  });
  const { probe } = options;
  if (probe.kind === "reaction") {
    const node = project.nodes.find(({ id }) => id === probe.nodeId);
    if (
      !node ||
      !hasSupport(node) ||
      !movingReactions[project.mode].some((key) => key === probe.component)
    )
      throw new Error(
        "Selecione um apoio e uma componente de reação compatível.",
      );
  } else if (
    !project.members.some(({ id }) => id === probe.memberId) ||
    !Number.isFinite(probe.t) ||
    probe.t < 0 ||
    probe.t > 1 ||
    !movingSections[project.mode].some((key) => key === probe.component)
  ) {
    throw new Error(
      "Selecione uma barra, uma componente compatível e uma seção com x/L entre 0 e 1.",
    );
  }
  const route = buildMovingRoute(project, options.route);
  if (!Number.isFinite(route.length + options.axles.at(-1)!.offset))
    throw new Error("O percurso total do veículo excede o intervalo numérico.");
  return route;
}

export function axlePositions(
  route: MovingRoute,
  axles: readonly VehicleAxle[],
  position: number,
  side: PassingSide = "exact",
): AxlePosition[] {
  const eps = routePrecision(route);
  return axles.flatMap(({ offset, force }, i) => {
    let s = position - offset;
    if (s < -eps || s > route.length + eps) return [];
    if (Math.abs(s) <= eps) {
      if (side === "before") return [];
      s = 0;
    } else if (Math.abs(s - route.length) <= eps) {
      if (side === "after") return [];
      s = route.length;
    }
    const piece = route.pieces.find(({ end }) => s <= end + eps)!;
    const f = Math.max(0, Math.min(1, (s - piece.start) / piece.span));
    const node = route.nodes.find((node) => Math.abs(node.s - s) <= eps);
    return [
      {
        number: i + 1,
        s: node?.s ?? s,
        force,
        memberId: piece.memberId,
        t: piece.forward ? f : 1 - f,
        point: interpolate(piece.from, piece.to, f),
        nodeId: node?.id,
      },
    ];
  });
}
