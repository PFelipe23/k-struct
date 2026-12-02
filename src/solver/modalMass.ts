import { memberAxis } from "../domain/memberOffsets";
import { massSourceInventory, type MassVector } from "../domain/massSources";
import type { MassSource, Project } from "../domain/model";
import { sectionProperties } from "../domain/sections";
import { supportBasis, supportDofs } from "../domain/supports";
import type { MeshElement, MeshNode } from "./oofem";

export type ModalMass = ReturnType<typeof modalMass>;

export function modalMass(project: Project, source: MassSource) {
  if (project.slabs.length || project.surfacePanels?.length)
    throw new Error(
      "A análise modal desta versão aceita pórticos e molas nodais. Lajes e painéis resistentes exigem uma formulação de massa própria.",
    );
  if (
    project.diaphragms?.length ||
    project.nodes.some((node) => node.foundation)
  )
    throw new Error(
      "Diafragmas e fundações acopladas exigem outra formulação para o problema modal.",
    );
  if (
    project.members.some(
      (m) =>
        m.stiffness &&
        Object.values(m.stiffness).some((factor) => factor !== 1),
    )
  )
    throw new Error(
      "As barras com modificadores de rigidez exigem verificação separada da massa e da inércia rotacional.",
    );

  const inventory = massSourceInventory(project, source);
  if (inventory.incompatible.length)
    throw new Error(inventory.incompatible.join("\n"));

  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  const sections = new Map(project.sections.map((s) => [s.id, s]));
  const memberMass = new Map(project.members.map((m) => [m.id, 0]));
  const nodalMass = new Map<string, MassVector>();
  for (const entry of inventory.entries) {
    const { x, y, z } = entry.mass;
    if (![x, y, z].every((value) => Number.isFinite(value) && value >= 0))
      throw new Error(
        `${entry.name}: massa fora do intervalo numérico do solver.`,
      );
    if (!x && !y && !z) continue;
    if (entry.distribution === "concentrada" && nodes.has(entry.objectId)) {
      const current = nodalMass.get(entry.objectId) ?? { x: 0, y: 0, z: 0 };
      nodalMass.set(entry.objectId, {
        x: current.x + x,
        y: current.y + y,
        z: current.z + z,
      });
    } else if (
      memberMass.has(entry.objectId) &&
      !entry.id.includes("/tributary/")
    ) {
      memberMass.set(entry.objectId, memberMass.get(entry.objectId)! + x);
    } else {
      throw new Error(
        `${entry.name}: esta distribuição de massa ainda não tem mapeamento para a malha modal.`,
      );
    }
  }

  const beamDensity = new Map<string, number>();
  const beams = project.members.map((member) => {
    const a = nodes.get(member.start)!,
      b = nodes.get(member.end)!;
    const line = memberAxis(member, a, b);
    const mass = memberMass.get(member.id)!;
    const area = sectionProperties(sections.get(member.sectionId)!).A;
    if (
      mass > 0 &&
      (member.offsets?.i.rigidLength || member.offsets?.j.rigidLength)
    )
      throw new Error(
        `${member.name}: a massa distribuída em trechos rígidos exige discretização modal própria.`,
      );
    const density = mass === 0 ? 0 : mass / (area * line.span);
    if (!Number.isFinite(density) || (mass > 0 && density <= 0))
      throw new Error(
        `${member.name}: densidade modal fora do intervalo numérico do solver.`,
      );
    beamDensity.set(member.id, density);
    return { memberId: member.id, mass, density };
  });
  if (!Object.values(inventory.total).every(Number.isFinite))
    throw new Error("Massa total fora do intervalo numérico do solver.");
  return {
    beamDensity,
    beams,
    nodalMass,
    total: inventory.total,
    warnings: inventory.warnings,
  };
}

export function modalSubspace(
  project: Project,
  nodes: MeshNode[],
  elements: MeshElement[],
  mass: ModalMass,
  requested: number,
) {
  const spatial = project.mode === "spatial";
  const active = spatial ? supportDofs : (["ux", "uz", "ry"] as const);
  const publicNodes = new Map(project.nodes.map((n) => [n.id, n]));
  let equations = 0,
    participation = 0;
  const hasBeamDensity = elements.some(
    ({ memberId }) => (mass.beamDensity.get(memberId) ?? 0) > 0,
  );
  for (const node of nodes) {
    const physical = node.objectId ? publicNodes.get(node.objectId) : undefined;
    const free = active.filter(
      (dof, index) =>
        !physical?.restraints[dof] &&
        (node.connection
          ? node.connection.dofTypes[index] === 0
          : !node.master),
    );
    equations += free.length;
    if (!physical) continue;
    const m = mass.nodalMass.get(physical.id);
    if (!m) continue;
    const translation = free.filter((dof) => dof.startsWith("u"));
    const axes = spatial ? (["x", "y", "z"] as const) : (["x", "z"] as const);
    // Rank of the weighted virtual translations, including inclined supports.
    const basis = supportBasis(physical.supportFrame);
    const scale = Math.max(...axes.map((axis) => m[axis]));
    if (scale === 0) continue;
    const columns = translation.map((dof) => {
      const dir = basis[dof[1] as keyof MassVector];
      return axes.map((axis) => Math.sqrt(m[axis] / scale) * dir[axis]);
    });
    for (let i = 0; i < columns.length; i++) {
      const norm = Math.hypot(...columns[i]);
      if (norm <= 1e-10) continue;
      participation++;
      const unit = columns[i].map((v) => v / norm);
      for (let j = i + 1; j < columns.length; j++) {
        const dot = unit.reduce((sum, v, k) => sum + v * columns[j][k], 0);
        columns[j] = columns[j].map((v, k) => v - dot * unit[k]);
      }
    }
  }
  if (!equations)
    throw new Error("O caso modal não possui graus de liberdade livres.");
  if (!hasBeamDensity && !participation)
    throw new Error("Massa modal nula nos graus de liberdade livres.");
  let roots = Math.min(requested, equations);
  if (!hasBeamDensity) {
    // The pinned SubspaceIteration projects onto min(2*nroot, nroot+8, neq).
    while (roots && Math.min(2 * roots, roots + 8, equations) > participation)
      roots--;
    if (!roots)
      throw new Error(
        "Matriz de massa singular para o subespaço do OOFEM. Há poucos graus livres com massa positiva.",
      );
  }
  return roots;
}
