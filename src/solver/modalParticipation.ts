import {
  add,
  beamAxes,
  coordinates,
  cross,
  dot,
  length,
  origin,
  scale,
  subtract,
  type Coordinate,
  type Point3,
} from "../domain/geometry";
import { memberAxis } from "../domain/memberOffsets";
import { beamShearCoefficient } from "../domain/memberStiffness";
import { sectionProperties } from "../domain/sections";
import { supportBasis } from "../domain/supports";
import type { ModalResult, Mode } from "./modalResult";
import type { ModalInput } from "./oofem";

export type ModalVector = { translation: Point3; rotation: Point3 };
type Field = readonly ModalVector[];

const nullMotion = { translation: origin, rotation: origin };
const globalBasis = supportBasis();
// Four-point Gauss–Legendre on [0, 1] integrates products of cubic functions.
const quadrature = [
  [0.06943184420297371, 0.1739274225687269],
  [0.33000947820757187, 0.3260725774312731],
  [0.6699905217924281, 0.3260725774312731],
  [0.9305681557970262, 0.1739274225687269],
] as const;

function unit(vector: Point3) {
  return scale(vector, 1 / length(vector));
}

function fieldsOfInfluence(input: ModalInput, direction: Coordinate) {
  const excitation = globalBasis[direction];
  const active =
    input.project.mode === "planar" ? (["x", "z"] as const) : coordinates;
  const publicNodes = new Map(
    input.project.nodes.map((node) => [node.id, node]),
  );
  const lifted = new Map<number, ModalVector>();
  // r is defined on free equations. Slave translations follow the retained
  // equations in the receiver basis, even at eccentric or released ends.
  const lift = (number: number): ModalVector => {
    const previous = lifted.get(number);
    if (previous) return previous;
    const node = input.nodes[number - 1];
    const physical = node.objectId ? publicNodes.get(node.objectId) : undefined;
    const master = node.master ? lift(node.master) : null;
    const basis =
      node.connection?.basis ?? supportBasis(physical?.supportFrame);
    const translation = active.reduce((sum, axis, i) => {
      if (physical?.restraints[`u${axis}`]) return sum;
      const tied =
        master && (!node.connection || node.connection.masterMask[i]);
      const component = dot(
        tied ? master.translation : excitation,
        basis[axis],
      );
      return Math.abs(component) <= 1e-12
        ? sum
        : add(sum, scale(basis[axis], component));
    }, origin);
    const motion = { translation, rotation: origin };
    lifted.set(number, motion);
    return motion;
  };
  const gross = input.nodes.map(() => ({
    ...nullMotion,
    translation: excitation,
  }));
  return { gross, active: input.nodes.map(({ number }) => lift(number)) };
}

/**
 * Factor M into mass-weighted interpolation samples. Inner products of the
 * samples reproduce the native nodal and consistent beam mass bilinear forms.
 */
export function modalMassSamples(input: ModalInput) {
  const { project } = input;
  const spatial = project.mode === "spatial";
  const sections = new Map(project.sections.map((s) => [s.id, s]));
  const materials = new Map(project.materials.map((m) => [m.id, m]));
  const physical = new Map(project.nodes.map((n) => [n.id, n]));
  const solverNodes = new Map(
    input.nodes.map((n) => [n.objectId, n.number - 1]),
  );
  const specs = new Map(
    project.members.map((member) => {
      const section = sections.get(member.sectionId)!;
      const { A, Iy, Iz } = sectionProperties(section);
      const { E, nu } = materials.get(section.materialId)!;
      const line = memberAxis(
        member,
        physical.get(member.start)!,
        physical.get(member.end)!,
      );
      const [, , seedZ] = beamAxes(
        line.start,
        line.end,
        member.roll,
        project.mode,
      );
      const density = input.mass.beamDensity.get(member.id)!;
      return [
        member.id,
        { A, Iy, Iz, E, G: E / (2 * (1 + nu)), density, seedZ },
      ];
    }),
  );
  const beams = input.elements.flatMap((element) => {
    const spec = specs.get(element.memberId)!;
    if (!spec.density) return [];
    const a = input.nodes[element.start - 1],
      b = input.nodes[element.end - 1];
    const delta = subtract(b, a),
      span = length(delta);
    const x = unit(delta);
    // Match the pinned Beam3d zaxis preprocessing on each mesh element.
    const z = spatial
      ? unit(add(spec.seedZ, scale(x, dot(spec.seedZ, x))))
      : cross(x, globalBasis.y);
    const y = spatial ? unit(cross(z, x)) : globalBasis.y;
    const shear = spec.G * spec.A * beamShearCoefficient;
    const bending = (s: number, inertia: number) => {
      const kappa = (6 * spec.E * inertia) / (shear * span ** 2);
      const t = 1 - s,
        g = 1 + 2 * kappa;
      return [
        (t * t * (1 + 2 * s) + 2 * kappa * t) / g,
        (span * s * t * (t + kappa)) / g,
        (s * s * (3 - 2 * s) + 2 * kappa * s) / g,
        (-span * s * t * (s + kappa)) / g,
      ] as const;
    };
    return [
      {
        i: element.start - 1,
        j: element.end - 1,
        x,
        y,
        z,
        points: quadrature.map(([s, weight]) => ({
          s,
          axialWeight: Math.sqrt(weight * span * spec.density * spec.A),
          torsionWeight: Math.sqrt(
            weight * span * spec.density * (spec.Iy + spec.Iz),
          ),
          zBending: bending(s, spec.Iy),
          yBending: bending(s, spec.Iz),
        })),
      },
    ];
  });
  type Term = { node: number; translation: Point3; rotation: Point3 };
  const term = (node: number, axis: Point3, u: number, r: number): Term => ({
    node,
    translation: scale(axis, u),
    rotation: scale(axis, r),
  });
  const rows: Term[][] = [];
  for (const { i, j, x, y, z, points } of beams) {
    for (const {
      s,
      axialWeight: a,
      torsionWeight: t,
      zBending: nz,
      yBending: ny,
    } of points) {
      rows.push([term(i, x, a * (1 - s), 0), term(j, x, a * s, 0)]);
      rows.push([
        term(i, z, a * nz[0], 0),
        term(i, y, 0, -a * nz[1]),
        term(j, z, a * nz[2], 0),
        term(j, y, 0, -a * nz[3]),
      ]);
      if (spatial) {
        rows.push([
          term(i, y, a * ny[0], 0),
          term(i, z, 0, a * ny[1]),
          term(j, y, a * ny[2], 0),
          term(j, z, 0, a * ny[3]),
        ]);
        rows.push([term(i, x, 0, t * (1 - s)), term(j, x, 0, t * s)]);
      }
    }
  }
  for (const [id, mass] of input.mass.nodalMass)
    for (const axis of coordinates) {
      const weight = Math.sqrt(mass[axis]);
      if (weight)
        rows.push([term(solverNodes.get(id)!, globalBasis[axis], weight, 0)]);
    }

  const sample = (field: Field) =>
    Float64Array.from(rows, (row) =>
      row.reduce(
        (value, { node, translation, rotation }) =>
          value +
          dot(translation, field[node].translation) +
          dot(rotation, field[node].rotation),
        0,
      ),
    );
  // If M = BᵀB, the same interpolation terms yield Mφ by applying Bᵀ to Bφ.
  const apply = (field: Field): ModalVector[] => {
    const values = sample(field);
    const result = input.nodes.map(() => ({
      translation: { ...origin },
      rotation: { ...origin },
    }));
    rows.forEach((row, i) => {
      for (const { node, translation, rotation } of row)
        for (const axis of coordinates) {
          result[node].translation[axis] += values[i] * translation[axis];
          result[node].rotation[axis] += values[i] * rotation[axis];
        }
    });
    return result;
  };
  return Object.assign(sample, { apply });
}

export function modalMotion(result: ModalResult, mode: Mode): ModalVector[] {
  return result.input.nodes.map(({ number }) => {
    const q = mode.shape[number];
    return {
      translation: { x: q.ux, y: q.uy, z: q.uz },
      rotation: scale({ x: q.rx, y: q.ry, z: q.rz }, 1 / result.length),
    };
  });
}

function inner(a: Float64Array, b: Float64Array) {
  let value = 0;
  for (let i = 0; i < a.length; i++) value += a[i] * b[i];
  if (!Number.isFinite(value))
    throw new Error("Massa modal fora do intervalo numérico.");
  return value;
}

export function modalParticipation(
  result: ModalResult,
  sample = modalMassSamples(result.input),
) {
  const axes =
    result.input.project.mode === "planar"
      ? (["x", "z"] as const)
      : coordinates;
  type Row = {
    number: number;
    frequency: number;
    generalizedMass: number;
    factor: number;
    effective: number;
    ratio: number | null;
    accumulated: number | null;
  };
  const directions = axes.map((axis) => {
    const influence = fieldsOfInfluence(result.input, axis);
    const active = sample(influence.active);
    const gross = sample(influence.gross);
    const restricted = gross.map((value, i) => value - active[i]);
    const denominator = inner(active, active);
    return {
      axis,
      active,
      denominator,
      reference: inner(gross, gross),
      restricted: inner(restricted, restricted),
      interaction: 2 * inner(active, restricted),
      rows: [] as Row[],
      sum: 0,
    };
  });
  for (const mode of result.modes) {
    const values = sample(modalMotion(result, mode));
    const generalizedMass = inner(values, values);
    if (!(generalizedMass > 0))
      throw new Error(`Massa generalizada nula no modo ${mode.number}.`);
    for (const direction of directions) {
      const projection =
        direction.denominator > 0
          ? inner(values, direction.active) / Math.sqrt(generalizedMass)
          : 0;
      const factor = projection / Math.sqrt(generalizedMass);
      const effective = projection * projection;
      const ratio =
        direction.denominator > 0 ? effective / direction.denominator : null;
      direction.sum += ratio ?? 0;
      direction.rows.push({
        number: mode.number,
        frequency: mode.frequency,
        generalizedMass,
        factor,
        effective,
        ratio,
        accumulated: ratio === null ? null : direction.sum,
      });
    }
  }
  return directions.map(({ active: _samples, sum, ...direction }) => ({
    ...direction,
    coverage: direction.denominator > 0 ? sum : null,
  }));
}

export function repeatedModeGroups(result: ModalResult) {
  const groups: number[][] = [];
  const modes = result.modes;
  let group: number[] = [];
  for (const [i, mode] of modes.entries()) {
    const previous = modes[i - 1]?.eigenvalue ?? 0;
    if (group.length && mode.eigenvalue - previous > 1e-7 * mode.eigenvalue) {
      if (group.length > 1) groups.push(group);
      group = [];
    }
    group.push(mode.number);
  }
  if (group.length > 1) groups.push(group);
  return groups;
}
