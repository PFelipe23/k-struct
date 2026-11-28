import { readFileSync } from "node:fs";
import { parseProject } from "../../src/domain/model";

export function eulerColumn(force = -100_000, segments = 8) {
  const file = new URL(
    "../../examples/coluna-euler.kstruct.json",
    import.meta.url,
  );
  const project = parseProject(readFileSync(file, "utf8"));
  project.loadPatterns[0].nodal[0].fz = force;
  project.mesh.segmentsPerMember = segments;
  return project;
}
