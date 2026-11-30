import { visibleDxfSegments, type DxfReference } from "./dxf";
import { pairKey } from "./duplicateGeometry";
import { distance, planePoint, tolerance, type Point3 } from "./geometry";
import {
  addPoint,
  appendMember,
  type Member,
  type Project,
  type StructuralNode,
} from "./model";

type ConversionRow = {
  id: string;
  layer: string;
} & (
  | { kind: "short" }
  | { kind: "duplicate"; member: Member }
  | { kind: "create"; member: Member; i: StructuralNode; j: StructuralNode }
);

export function planDxfConversion(
  project: Project,
  reference: DxfReference,
  selected: ReadonlySet<string>,
  sectionId: string,
) {
  const draft = {
    ...project,
    nodes: [...project.nodes],
    members: [...project.members],
  };
  const rows: ConversionRow[] = [];
  const memberPairs = new Map(
    project.members.map((m) => [pairKey(m.start, m.end), m]),
  );
  const nodeMap = new Map(project.nodes.map((n) => [n.id, n]));
  const sameEnds = (m: Member, a: Point3, b: Point3) => {
    const i = nodeMap.get(m.start)!;
    const j = nodeMap.get(m.end)!;
    return (
      (distance(a, i) < tolerance && distance(b, j) < tolerance) ||
      (distance(a, j) < tolerance && distance(b, i) < tolerance)
    );
  };
  const originalIds = new Set(project.nodes.map(({ id }) => id));
  const reused = new Set<string>();

  for (const { id, layer, a, b } of visibleDxfSegments(reference)) {
    if (!selected.has(id)) continue;
    const start = planePoint(a.u, a.v, reference.plane);
    const end = planePoint(b.u, b.v, reference.plane);
    const previousLength = draft.nodes.length;
    const i = addPoint(draft, start);
    const j = addPoint(draft, end);
    if (distance(start, end) < tolerance || distance(i, j) < tolerance) {
      draft.nodes.length = previousLength;
      rows.push({ id, layer, kind: "short" });
      continue;
    }

    const key = pairKey(i.id, j.id);
    const duplicate =
      memberPairs.get(key) ??
      draft.members.find((m) => sameEnds(m, start, end) || sameEnds(m, i, j));
    if (duplicate) {
      draft.nodes.length = previousLength;
      rows.push({ id, layer, kind: "duplicate", member: duplicate });
      continue;
    }
    const member = appendMember(draft, {
      start: i.id,
      end: j.id,
      sectionId,
      roll: 0,
    });
    memberPairs.set(key, member);
    nodeMap.set(i.id, i);
    nodeMap.set(j.id, j);
    rows.push({ id, layer, kind: "create", member, i, j });
    if (originalIds.has(i.id)) reused.add(i.id);
    if (originalIds.has(j.id)) reused.add(j.id);
  }
  return {
    rows,
    reused: reused.size,
    nodes: draft.nodes.slice(project.nodes.length),
    members: draft.members.slice(project.members.length),
    limitExceeded: draft.nodes.length > 1000 || draft.members.length > 1000,
  };
}
