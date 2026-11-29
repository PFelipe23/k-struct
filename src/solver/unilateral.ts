import {
  dot,
  length,
  origin,
  scale,
  subtract,
  type Point3,
} from "../domain/geometry";
import {
  referenceErrors,
  type Project,
  type UnilateralPath,
} from "../domain/model";
import { resolveUnilateral, unilateralModelError } from "../domain/unilateral";
import {
  exportOofem,
  parseOofemOutput,
  type AnalysisInput,
  type Displacement,
  type Reaction,
} from "./oofem";

export const unilateralDisplacementTol = 1e-9;
export const unilateralForceTol = 1e-5;
const maximumIterations = 30;

export interface UnilateralState {
  id: string;
  active: boolean;
  relative: number;
  gap: number;
  force: number;
  action: Point3;
}

export interface UnilateralStep {
  number: number;
  factor: number;
  iterations: number;
  residual: number;
  links: UnilateralState[];
  displacements: Record<string, Displacement>;
  bilateralReactions: Reaction[];
}

interface Trial {
  number: number;
  factor: number;
  iteration: number;
}

export interface UnilateralResult {
  steps: UnilateralStep[];
  stop: (Trial & { reason: string; cancelled: boolean }) | null;
}

const translation = ({ ux, uy, uz }: Displacement) => ({ x: ux, y: uy, z: uz });

export function unilateralFactors(path: UnilateralPath) {
  const factors: number[] = [];
  let previous = 0;
  for (const target of path.targets) {
    if (target !== previous || !factors.length) {
      for (let i = 1; i <= path.subdivisions; i++) {
        const t = i / path.subdivisions;
        factors.push(
          i === path.subdivisions ? target : (1 - t) * previous + t * target,
        );
      }
    }
    previous = target;
  }
  return factors;
}

export async function solveUnilateral(
  project: Project,
  execute: (input: AnalysisInput, trial: Trial) => Promise<string>,
  cancelled: () => boolean,
): Promise<UnilateralResult> {
  const error = unilateralModelError(project);
  if (error) throw new Error(error);
  const errors = referenceErrors(project);
  if (errors.length) throw new Error(errors.join("\n"));
  const path = project.unilateralPath;
  if (!path || !project.unilateralLinks?.length)
    throw new Error(
      "Cadastre pelo menos um vínculo e aplique uma trajetória de carga.",
    );
  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  const branches = project.unilateralLinks.map((link) =>
    resolveUnilateral(link, nodes, project.mode === "planar"),
  );
  const allActive = branches.map(() => true);
  let active = allActive;
  const result: UnilateralResult = { steps: [], stop: null };
  for (const [index, factor] of unilateralFactors(path).entries()) {
    let trial: Trial = { number: index + 1, factor, iteration: 0 };
    const tried = new Set<string>();
    let residual = 0;
    try {
      for (let iteration = 1; iteration <= maximumIterations; iteration++) {
        trial = { ...trial, iteration };
        if (cancelled()) throw new Error("Trajetória cancelada.");
        tried.add(active.map(Number).join(""));
        let solution;
        try {
          const input = exportOofem(project, path.caseId, {
            factor,
            branch: branches.filter((_, i) => active[i]),
          });
          const output = await execute(input, trial);
          if (cancelled()) throw new Error("Trajetória cancelada.");
          solution = parseOofemOutput(output, input);
        } catch (e) {
          // A previously open set may be singular at the new load level.
          // Try the closed predictor once, then require actual branch equilibrium.
          if (
            !cancelled() &&
            e instanceof Error &&
            /mecanismo|singular/i.test(e.message) &&
            !tried.has(allActive.map(Number).join(""))
          ) {
            active = allActive;
            continue;
          }
          throw e;
        }

        const linkTrials = branches.map(({ link, axis, sign }, i) => {
          const j = translation(solution.displacements[link.nodeId]);
          const start =
            link.kind === "tie"
              ? translation(solution.displacements[link.anchorId])
              : origin;
          const relative = dot(subtract(j, start), axis);
          const excess = sign * relative - link.gap;
          const force = link.stiffness * Math.max(0, excess);
          const trialForce = active[i] ? link.stiffness * excess : 0;
          if (![relative, excess, force, trialForce].every(Number.isFinite))
            throw new Error(
              `${link.name}: resposta fora do intervalo numérico.`,
            );
          return { relative, excess, force, trialForce };
        });
        const forceScale = Math.max(
          ...linkTrials.map(({ force, trialForce }) =>
            Math.max(force, Math.abs(trialForce)),
          ),
          ...solution.reactions.map(({ fx, fy, fz }) =>
            length({ x: fx, y: fy, z: fz }),
          ),
        );
        if (!Number.isFinite(forceScale))
          throw new Error("A escala das forças excede o intervalo numérico.");
        const forceTolerance = unilateralForceTol + 1e-8 * forceScale;
        const next = linkTrials.map(
          ({ force, excess }) =>
            force > forceTolerance || excess > unilateralDisplacementTol,
        );
        residual = Math.max(
          ...linkTrials.map(({ force, trialForce }) =>
            Math.abs(force - trialForce),
          ),
        );
        if (
          active.every((value, i) => value === next[i]) &&
          residual <= forceTolerance
        ) {
          const links = branches.map(({ link, axis, sign }, i) => {
            const { relative, excess, force } = linkTrials[i];
            const magnitude = active[i] ? force : 0;
            return {
              id: link.id,
              active: active[i],
              relative,
              gap: Math.max(0, -excess),
              force: magnitude,
              action: scale(axis, -sign * magnitude),
            };
          });
          result.steps.push({
            number: trial.number,
            factor,
            iterations: iteration,
            residual,
            links,
            displacements: solution.displacements,
            bilateralReactions: solution.reactions,
          });
          break;
        }
        if (tried.has(next.map(Number).join(""))) {
          const pivot = linkTrials
            .map(({ force, trialForce }, i) => ({
              i,
              error: Math.abs(force - trialForce),
            }))
            .filter(({ i }) => active[i] !== next[i])
            .sort((a, b) => b.error - a.error)
            .map(({ i }) =>
              active.map((value, j) => (i === j ? next[i] : value)),
            )
            .find((candidate) => !tried.has(candidate.map(Number).join("")));
          if (!pivot)
            throw new Error(
              `A troca de ramos se repetiu (resíduo de ${residual.toExponential(3)} N). Revise os vínculos ou refine os incrementos.`,
            );
          active = pivot;
        } else active = next;
      }
      if (result.steps.at(-1)?.number !== trial.number)
        throw new Error(
          `Limite de ${maximumIterations} iterações atingido (resíduo de ${residual.toExponential(3)} N).`,
        );
    } catch (e) {
      const wasCancelled = cancelled();
      result.stop = {
        ...trial,
        reason: wasCancelled
          ? "Trajetória cancelada."
          : e instanceof Error
            ? e.message
            : String(e),
        cancelled: wasCancelled,
      };
      break;
    }
  }
  return result;
}
