import {
  cross,
  length,
  matrixRank,
  scale,
  subtract,
  tolerance,
  type Point3,
} from "./geometry";
import type { Project, StructuralNode, UnilateralLink } from "./model";
import { supportBasis } from "./supports";

export const unilateralAxes = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"] as const;

export interface UnilateralBranch {
  link: UnilateralLink;
  axis: Point3;
  sign: 1 | -1;
}

function chord(end: Point3, start: Point3, planar: boolean) {
  const delta = subtract(end, start);
  return planar ? { ...delta, y: 0 } : delta;
}

export function resolveUnilateral(
  link: UnilateralLink,
  nodes: ReadonlyMap<string, StructuralNode>,
  planar: boolean,
): UnilateralBranch {
  const end = nodes.get(link.nodeId)!;
  if (link.kind === "tie") {
    const delta = chord(end, nodes.get(link.anchorId)!, planar);
    return { link, axis: scale(delta, 1 / length(delta)), sign: 1 };
  }
  const basis = supportBasis(
    link.frame === "local" ? end.supportFrame : undefined,
  );
  const axis = link.axis[1].toLowerCase() as keyof Point3;
  return {
    link,
    axis: scale(basis[axis], link.axis.startsWith("-") ? -1 : 1),
    sign: -1,
  };
}

export function unilateralReferenceErrors(project: Project) {
  const errors: string[] = [];
  const nodes = new Map(project.nodes.map((node) => [node.id, node]));
  for (const link of project.unilateralLinks ?? []) {
    const end = nodes.get(link.nodeId),
      start = link.kind === "tie" ? nodes.get(link.anchorId) : undefined;
    const span =
      start && end
        ? length(chord(end, start, project.mode === "planar"))
        : null;
    if (!end || (link.kind === "tie" && !start))
      errors.push(`${link.name}: nó de vínculo inexistente.`);
    else if (span !== null && (!Number.isFinite(span) || span < tolerance))
      errors.push(
        `${link.name}: o tirante precisa de comprimento finito e de pontas distintas no plano do modelo.`,
      );
    else if (
      project.mode === "planar" &&
      link.kind === "stop" &&
      link.axis.endsWith("Y")
    )
      errors.push(`${link.name}: use um eixo X ou Z no modelo plano.`);
    if (!Number.isFinite(link.gap * link.stiffness))
      errors.push(
        `${link.name}: rigidez e folga geram uma força fora do intervalo numérico.`,
      );
  }
  if (
    project.unilateralPath &&
    !project.analysisCases.some(
      ({ id }) => id === project.unilateralPath!.caseId,
    )
  )
    errors.push(
      "A trajetória unilateral referencia um caso estático inexistente.",
    );
  return errors;
}

export function unilateralModelError(project: Project) {
  if (
    project.slabs.length ||
    project.surfacePanels?.length ||
    project.diaphragms?.length ||
    project.nodes.some((node) => node.foundation) ||
    project.members.some(
      (m) =>
        m.offsets ||
        [m.connectionI, m.connectionJ].some(
          (c) => c && Object.values(c).some(({ kind }) => kind !== "rigid"),
        ),
    )
  )
    return "Vínculos unilaterais exigem barras sem offsets ou liberações e apoios nodais, sem lajes, cascas, diafragmas ou fundações acopladas.";
  return "";
}

interface RigidComponent {
  nodes: StructuralNode[];
  span: number;
  constraints: number[][];
}

export function unilateralRigidErrors(
  components: RigidComponent[],
  branches: readonly UnilateralBranch[],
  planar: boolean,
) {
  const componentsByNode = new Map(
    components.flatMap((component, i) =>
      component.nodes.map(({ id }) => [id, i] as const),
    ),
  );
  const nodes = new Map(
    components.flatMap(({ nodes }) => nodes.map((node) => [node.id, node])),
  );
  const extra = new Map<number, UnilateralBranch[]>();
  const adjacent = components.map(() => new Set<number>());
  for (const branch of branches) {
    const { link } = branch;
    const end = componentsByNode.get(link.nodeId)!;
    const peers = extra.get(end) ?? [];
    peers.push(branch);
    extra.set(end, peers);
    if (link.kind === "tie") {
      const start = componentsByNode.get(link.anchorId)!;
      adjacent[end].add(start);
      adjacent[start].add(end);
    }
  }
  const width = planar ? 3 : 6;
  const errors: string[] = [];
  const visited = new Set<number>();
  for (const seed of components.keys()) {
    if (visited.has(seed)) continue;
    const group = [seed];
    visited.add(seed);
    for (const i of group)
      for (const neighbour of adjacent[i])
        if (!visited.has(neighbour)) {
          group.push(neighbour);
          visited.add(neighbour);
        }
    const index = new Map(group.map((body, i) => [body, i]));
    const count = group.length * width;
    const rows: number[][] = [];
    const bodyRow = (nodeId: string, axis: Point3) => {
      const body = components[componentsByNode.get(nodeId)!];
      const point = scale(
        subtract(nodes.get(nodeId)!, body.nodes[0]),
        1 / body.span,
      );
      const rotation = cross(point, axis);
      return planar
        ? [axis.x, axis.z, rotation.y]
        : [axis.x, axis.y, axis.z, rotation.x, rotation.y, rotation.z];
    };
    for (const i of group) {
      for (const constraint of components[i].constraints) {
        const row = Array<number>(count).fill(0);
        row.splice(index.get(i)! * width, width, ...constraint);
        rows.push(row);
      }
      for (const { link, axis } of extra.get(i) ?? []) {
        const row = Array<number>(count).fill(0);
        bodyRow(link.nodeId, axis).forEach(
          (v, j) => (row[index.get(i)! * width + j] += v),
        );
        if (link.kind === "tie") {
          const start = index.get(componentsByNode.get(link.anchorId)!)!;
          bodyRow(link.anchorId, axis).forEach(
            (v, j) => (row[start * width + j] -= v),
          );
        }
        rows.push(row);
      }
    }
    if (matrixRank(rows, count) < count)
      errors.push(
        `Mecanismo no ramo atual junto a ${components[seed].nodes[0].name}: os vínculos ativos não impedem movimento de corpo rígido.`,
      );
  }
  return errors;
}

export function unilateralStateLabel(
  kind: UnilateralLink["kind"],
  active?: boolean,
) {
  if (active === undefined) return kind === "stop" ? "Batente" : "Tirante";
  if (kind === "stop") return active ? "Fechado" : "Aberto";
  return active ? "Tracionado" : "Frouxo";
}
