import { emptyMassSource } from "../../src/domain/massSources";
import {
  addPoint,
  appendMember,
  createProject,
  type Project,
} from "../../src/domain/model";

function massCase(
  project: Project,
  masses: string[],
  modes: number,
  density: boolean,
) {
  project.massSources = [
    {
      ...emptyMassSource(project),
      id: "MASSA",
      name: "Massas de referência",
      includeMemberDensity: density,
      includeSlabDensity: false,
      includeSurfaceDensity: false,
      nodalMasses: masses.map((nodeId) => ({
        nodeId,
        massX: 1000,
        massY: 0,
        massZ: 0,
      })),
    },
  ];
  project.modalCases = [
    { id: "MODAL", name: "Vibração livre", massSourceId: "MASSA", modes },
  ];
  return project;
}

export function oscillator(mass = 1000, springs = [40_000]) {
  const p = createProject();
  p.id = "oscilador-modal";
  p.name = "Oscilador modal";
  const nodes = springs.map((kx, i) => {
    const n = addPoint(p, { x: 0, y: 0, z: 1 + i });
    n.id = `M${i + 1}`;
    n.restraints.uz = n.restraints.ry = true;
    n.springs = { ux: kx };
    return n.id;
  });
  massCase(p, nodes, springs.length, false);
  for (const item of p.massSources![0].nodalMasses) item.massX = mass;
  return p;
}

export function shearFrame() {
  const p = createProject();
  p.id = "portico-modal";
  p.name = "Pórtico de cisalhamento";
  const nodes = [0, 1, 2].map((i) => {
    const n = addPoint(p, { x: 0, y: 0, z: 3 * i });
    n.id = `P${i}`;
    n.restraints.ux = !i;
    n.restraints.uz = n.restraints.ry = true;
    return n.id;
  });
  const section = p.sections[0];
  if (section.shape !== "rectangle")
    throw new Error("Seção de referência inválida.");
  section.width = 0.1;
  section.height = 0.2;
  p.materials[0].E = 1.35e9;
  p.materials[0].density = 5;
  for (let i = 1; i < nodes.length; i++) {
    const member = appendMember(p, {
      start: nodes[i - 1],
      end: nodes[i],
      sectionId: section.id,
      roll: 0,
    });
    p.members[p.members.length - 1] = { ...member, id: `B${i}` };
  }
  return massCase(p, nodes.slice(1), 2, true);
}
