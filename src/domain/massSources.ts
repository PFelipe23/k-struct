import type { MassSource, Project } from "./model";
import { memberAxis } from "./memberOffsets";
import { sectionProperties } from "./sections";
import { slabProperties } from "./slabPolygon";
import { panelGeometry } from "./surfacePanel";
import { selfWeightSummary } from "./selfWeight";
import { loadPanelGeometry } from "./loadPanel";

export interface MassVector {
  x: number;
  y: number;
  z: number;
}

export interface MassEntry {
  id: string;
  name: string;
  origin: "material" | "massa nodal" | "padrão";
  objectId: string;
  objectName: string;
  levelId: string;
  distribution: "concentrada" | "distribuída";
  mass: MassVector;
}

export interface MassSourceInventory {
  entries: MassEntry[];
  levels: { id: string; name: string; mass: MassVector }[];
  total: MassVector;
  warnings: string[];
  incompatible: string[];
}

const vector = (value = 0): MassVector => ({ x: value, y: value, z: value });
const axisName = (axis: MassSource["gravityAxis"]) =>
  axis.toLowerCase() as keyof MassVector;
const gravitySign = (source: MassSource) =>
  source.gravityDirection === "+" ? 1 : -1;

function levelFractions(project: Project, startZ: number, endZ = startZ) {
  const levels = [...project.guides.z].sort((a, b) => a.position - b.position);
  if (levels.length === 1 || Math.abs(endZ - startZ) < 1e-12)
    return [{ levelId: nearestLevel(project, (startZ + endZ) / 2).id, fraction: 1 }];

  const lo = Math.min(startZ, endZ),
    hi = Math.max(startZ, endZ),
    fractions: { levelId: string; fraction: number }[] = [];
  for (let i = 0; i < levels.length; i++) {
    const lower = i === 0 ? -Infinity : (levels[i - 1].position + levels[i].position) / 2;
    const upper = i === levels.length - 1 ? Infinity : (levels[i].position + levels[i + 1].position) / 2;
    const overlap = Math.max(0, Math.min(hi, upper) - Math.max(lo, lower));
    if (overlap > 0) fractions.push({ levelId: levels[i].id, fraction: overlap / (hi - lo) });
  }
  const sum = fractions.reduce((total, item) => total + item.fraction, 0);
  return sum > 0
    ? fractions.map((item) => ({ ...item, fraction: item.fraction / sum }))
    : [{ levelId: nearestLevel(project, (startZ + endZ) / 2).id, fraction: 1 }];
}

function nearestLevel(project: Project, z: number) {
  return project.guides.z.reduce((nearest, level) =>
    Math.abs(level.position - z) < Math.abs(nearest.position - z) ? level : nearest,
  );
}

function massAtLevel(
  project: Project,
  entry: Omit<MassEntry, "levelId" | "mass" | "distribution">,
  mass: MassVector,
  startZ: number,
  endZ = startZ,
) {
  return levelFractions(project, startZ, endZ).map((share) => ({
    ...entry,
    distribution: (entry.origin === "massa nodal" || entry.id.includes("/nodal/") ? "concentrada" : "distribuída") as MassEntry["distribution"],
    levelId: share.levelId,
    mass: {
      x: mass.x * share.fraction,
      y: mass.y * share.fraction,
      z: mass.z * share.fraction,
    },
  }));
}

function scalarMass(force: number, source: MassSource) {
  const mass = force / (gravitySign(source) * source.gravity);
  return mass >= -1e-9 ? Math.max(0, mass) : null;
}

export function emptyMassSource(project: Project): MassSource {
  const base = {
    id: crypto.randomUUID(),
    name: `Fonte de massa ${(project.massSources?.length ?? 0) + 1}`,
    gravity: 9.80665,
    gravityAxis: "Z" as const,
    gravityDirection: "-" as const,
    includeMemberDensity: true,
    includeSlabDensity: true,
    includeSurfaceDensity: true,
    nodalMasses: [],
    patternFactors: [],
  };
  return base;
}

export function massSourceErrors(project: Project) {
  const errors: string[] = [];
  const sourceIds = new Set<string>(),
    names = new Set<string>(),
    nodes = new Set(project.nodes.map((node) => node.id)),
    patterns = new Set(project.loadPatterns.map((pattern) => pattern.id));
  for (const source of project.massSources ?? []) {
    if (sourceIds.has(source.id)) errors.push("ID de fonte de massa repetido.");
    if (names.has(source.name.trim().toLocaleLowerCase("pt-BR")))
      errors.push(`Já existe uma fonte de massa chamada ${source.name}.`);
    sourceIds.add(source.id);
    names.add(source.name.trim().toLocaleLowerCase("pt-BR"));
    const massNodes = new Set<string>();
    for (const item of source.nodalMasses) {
      if (!nodes.has(item.nodeId)) errors.push(`${source.name} · nó de massa inexistente.`);
      if (massNodes.has(item.nodeId)) errors.push(`${source.name} · nó repetido na massa nodal.`);
      massNodes.add(item.nodeId);
    }
    const factorPatterns = new Set<string>();
    for (const item of source.patternFactors) {
      if (!patterns.has(item.patternId)) errors.push(`${source.name} · padrão de massa inexistente.`);
      if (factorPatterns.has(item.patternId)) errors.push(`${source.name} · padrão repetido na fonte.`);
      factorPatterns.add(item.patternId);
    }
  }
  return errors;
}

export function massSourceInventory(
  project: Project,
  source: MassSource,
): MassSourceInventory {
  const entries: MassEntry[] = [],
    warnings: string[] = [],
    incompatible: string[] = [],
    axis = axisName(source.gravityAxis),
    nodes = new Map(project.nodes.map((node) => [node.id, node])),
    materials = new Map(project.materials.map((material) => [material.id, material])),
    sections = new Map(project.sections.map((section) => [section.id, section]));

  const incompatibleMass = (message: string) => {
    warnings.push(message);
    incompatible.push(message);
  };

  if (source.includeMemberDensity)
    for (const member of project.members) {
      const start = nodes.get(member.start),
        end = nodes.get(member.end),
        section = sections.get(member.sectionId),
        material = section && materials.get(section.materialId);
      if (!start || !end || !section || !material) continue;
      const line = memberAxis(member, start, end),
        mass = material.density * sectionProperties(section).A * line.span;
      entries.push(...massAtLevel(project, {
        id: `material/member/${member.id}`,
        name: member.name,
        origin: "material",
        objectId: member.id,
        objectName: member.name,
      }, vector(mass), line.start.z, line.end.z));
    }

  if (source.includeSlabDensity)
    for (const slab of project.slabs) {
      const material = materials.get(slab.materialId),
        level = project.guides.z.find((item) => item.id === slab.levelId);
      if (!material || !level) continue;
      const mass = material.density * slab.thickness * slabProperties(slab).area;
      entries.push(...massAtLevel(project, {
        id: `material/slab/${slab.id}`,
        name: slab.name,
        origin: "material",
        objectId: slab.id,
        objectName: slab.name,
      }, vector(mass), level.position));
    }

  if (source.includeSurfaceDensity)
    for (const panel of project.surfacePanels ?? []) {
      const material = materials.get(panel.materialId);
      if (!material) continue;
      const geometry = panelGeometry(panel),
        mass = material.density * panel.thickness * geometry.area,
        z = (geometry.corners.A.z + geometry.corners.B.z + geometry.corners.C.z + geometry.corners.D.z) / 4;
      entries.push(...massAtLevel(project, {
        id: `material/panel/${panel.id}`,
        name: panel.name,
        origin: "material",
        objectId: panel.id,
        objectName: panel.name,
      }, vector(mass), z));
    }

  for (const item of source.nodalMasses) {
    const node = nodes.get(item.nodeId);
    if (!node) continue;
    const value = { x: item.massX, y: item.massY, z: item.massZ };
    entries.push(...massAtLevel(project, {
      id: `nodal/${item.nodeId}`,
      name: node.name,
      origin: "massa nodal",
      objectId: node.id,
      objectName: node.name,
    }, value, node.z));
  }

  for (const factor of source.patternFactors) {
    const pattern = project.loadPatterns.find((item) => item.id === factor.patternId);
    if (!pattern || factor.factor === 0) continue;
    const patternName = pattern.name;
    const auto = selfWeightSummary(project, pattern);
    const autoDirection = pattern.selfWeight.direction;
    const autoAxis = autoDirection[1].toLowerCase();
    if (pattern.selfWeight.enabled && autoAxis !== axis)
      incompatibleMass(`${patternName} · peso próprio em ${autoDirection} não corresponde ao eixo ${source.gravityAxis} escolhido; não incluído.`);
    else if (pattern.selfWeight.enabled) {
      const repeated = new Map(entries.filter((entry) => entry.origin === "material" && entry.mass.x > 0).map((entry) => [entry.id, entry]));
      for (const entry of repeated.values())
        warnings.push(`${patternName} · peso próprio automático reutiliza densidades já incluídas: ${entry.objectName} (${entry.objectId}). Confira a contribuição repetida.`);
      for (const item of auto.members) {
        const amount = scalarMass(item[`total${source.gravityAxis}` as "totalX" | "totalY" | "totalZ"] * factor.factor, source);
        if (amount === null) incompatibleMass(`${patternName} · peso próprio de ${item.memberName} atua contra a gravidade da fonte.`);
        else {
          const member = project.members.find((candidate) => candidate.id === item.memberId)!;
          const line = memberAxis(member, nodes.get(member.start)!, nodes.get(member.end)!);
          entries.push(...massAtLevel(project, {
            id: `pattern/${pattern.id}/selfweight/member/${item.memberId}`,
            name: `${patternName} · ${item.memberName}`,
            origin: "padrão",
            objectId: item.memberId,
            objectName: item.memberName,
          }, vector(amount), line.start.z, line.end.z));
        }
      }
      for (const item of auto.slabs) {
        const amount = scalarMass(item.totalZ * factor.factor, source),
          slab = project.slabs.find((candidate) => candidate.id === item.slabId),
          level = slab && project.guides.z.find((candidate) => candidate.id === slab.levelId);
        if (amount === null) incompatibleMass(`${patternName} · peso próprio de ${item.slabName} atua contra a gravidade da fonte.`);
        else if (level) entries.push(...massAtLevel(project, {
          id: `pattern/${pattern.id}/selfweight/slab/${item.slabId}`,
          name: `${patternName} · ${item.slabName}`,
          origin: "padrão",
          objectId: item.slabId,
          objectName: item.slabName,
        }, vector(amount), level.position));
      }
      for (const item of auto.panels) {
        const total = item.total[axis] * factor.factor, amount = scalarMass(total, source),
          panel = project.surfacePanels?.find((candidate) => candidate.id === item.id);
        if (amount === null) incompatibleMass(`${patternName} · peso próprio de ${item.name} atua contra a gravidade da fonte.`);
        else if (panel) {
          const geometry = panelGeometry(panel), z = (geometry.corners.A.z + geometry.corners.B.z + geometry.corners.C.z + geometry.corners.D.z) / 4;
          entries.push(...massAtLevel(project, {
            id: `pattern/${pattern.id}/selfweight/panel/${item.id}`,
            name: `${patternName} · ${item.name}`,
            origin: "padrão",
            objectId: item.id,
            objectName: item.name,
          }, vector(amount), z));
        }
      }
    }

    for (const load of pattern.nodal) {
      const node = nodes.get(load.nodeId);
      if (!node) continue;
      const force = load[axis === "x" ? "fx" : axis === "y" ? "fy" : "fz"] * factor.factor;
      if (force) {
        const amount = scalarMass(force, source);
        if (amount === null) incompatibleMass(`${patternName} · carga nodal em ${node.name} atua contra a gravidade da fonte; não incluída.`);
        else entries.push(...massAtLevel(project, {
          id: `pattern/${pattern.id}/nodal/${node.id}`,
          name: `${patternName} · ${node.name}`,
          origin: "padrão",
          objectId: node.id,
          objectName: node.name,
        }, vector(amount), node.z));
      }
      if (["x", "y", "z"].filter((key) => key !== axis).some((key) => load[`f${key}` as "fx" | "fy" | "fz"] !== 0) || load.mx !== 0 || load.my !== 0 || load.mz !== 0)
        warnings.push(`${patternName} · componentes horizontais ou momentos em ${node.name} não são convertidos em massa.`);
    }

    for (const load of pattern.uniform) {
      const member = project.members.find((item) => item.id === load.memberId),
        start = member && nodes.get(member.start),
        end = member && nodes.get(member.end);
      if (!member || !start || !end) continue;
      const line = memberAxis(member, start, end),
        component = load[axis === "x" ? "qx" : axis === "y" ? "qy" : "qz"],
        force = component * line.span * factor.factor;
      if (force) {
        const amount = scalarMass(force, source);
        if (amount === null) incompatibleMass(`${patternName} · carga uniforme em ${member.name} atua contra a gravidade da fonte; não incluída.`);
        else entries.push(...massAtLevel(project, {
          id: `pattern/${pattern.id}/uniform/${member.id}`,
          name: `${patternName} · ${member.name}`,
          origin: "padrão",
          objectId: member.id,
          objectName: member.name,
        }, vector(amount), line.start.z, line.end.z));
      }
      if (["x", "y", "z"].filter((key) => key !== axis).some((key) => load[`q${key}` as "qx" | "qy" | "qz"] !== 0))
        warnings.push(`${patternName} · componentes horizontais da carga em ${member.name} não são convertidos em massa.`);
      if (component && (source.includeMemberDensity || source.includeSlabDensity || source.includeSurfaceDensity))
        warnings.push(`${patternName} · carga em ${member.name} coincide com um componente de densidade incluído; confira possível duplicação.`);
    }

    for (const load of pattern.tributaryLoads ?? []) {
      const panel = project.loadPanels?.find((item) => item.id === load.panelId);
      if (!panel) continue;
      if (load.axis.toLowerCase() !== axis) {
        incompatibleMass(`${patternName} · carga do painel ${panel.name} atua em ${load.axis}, não no eixo ${source.gravityAxis} da fonte; não incluída.`);
        continue;
      }
      const geometry = loadPanelGeometry(project, panel),
        amount = scalarMass(load.pressure * geometry.area * factor.factor, source),
        z = geometry.center.z;
      if (amount === null) incompatibleMass(`${patternName} · carga do painel ${panel.name} atua contra a gravidade da fonte; não incluída.`);
      else entries.push(...massAtLevel(project, {
        id: `pattern/${pattern.id}/tributary/${panel.id}`,
        name: `${patternName} · ${panel.name}`,
        origin: "padrão",
        objectId: panel.id,
        objectName: panel.name,
      }, vector(amount), z));
    }

    if (pattern.points?.length || pattern.distributed?.length || pattern.pressure.length || pattern.panelActions?.length || pattern.prescribed?.length)
      incompatibleMass(`${patternName} · cargas concentradas/distribuídas por trecho, pressões, painéis de carga e movimentos prescritos não são convertidos nesta versão; confira as parcelas incompatíveis.`);
  }

  if (project.loadPanels?.length)
    warnings.push("Painéis de carga não possuem massa própria; somente a massa dos elementos físicos que recebem suas cargas é contabilizada.");

  const byLevel = new Map<string, MassVector>(
    project.guides.z.map((level) => [level.id, vector(0)]),
  );
  const total = vector(0);
  for (const entry of entries) {
    const levelMass = byLevel.get(entry.levelId);
    if (levelMass) {
      levelMass.x += entry.mass.x;
      levelMass.y += entry.mass.y;
      levelMass.z += entry.mass.z;
    }
    total.x += entry.mass.x;
    total.y += entry.mass.y;
    total.z += entry.mass.z;
  }
  return {
    entries,
    levels: project.guides.z.map((level) => ({ id: level.id, name: level.name, mass: byLevel.get(level.id)! })),
    total,
    warnings: [...new Set(warnings)],
    incompatible: [...new Set(incompatible)],
  };
}
