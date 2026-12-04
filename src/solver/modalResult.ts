import { coordinates, type Point3 } from "../domain/geometry";
import { supportBasis, supportToGlobal } from "../domain/supports";
import type { Displacement, ModalInput } from "./oofem";
import type { ModalDampingApplication } from "./modalDamping";

const rigidTolerance = 1e-10;
export type Mode = {
  number: number;
  eigenvalue: number;
  omega: number;
  frequency: number;
  period: number;
  divisor: number;
  shape: Record<number, Displacement>;
  physical: Record<string, Displacement>;
};
export type ModalResult = {
  input: ModalInput;
  revision: number;
  solver: string;
  length: number;
  modes: Mode[];
  damping?: ModalDampingApplication;
};

function numeric(value: string) {
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
    !Number.isFinite(Number(value))
  )
    throw new Error(
      "O OOFEM retornou um autopar não finito. Verifique estabilidade, massa singular e escala do modelo.",
    );
  return Number(value);
}

export function parseModalOutput(
  output: string,
  solverLog: string,
  input: ModalInput,
  revision: number,
): ModalResult {
  if (!/Convergence reached for RTOL/i.test(solverLog))
    throw new Error(
      "O OOFEM não confirmou a convergência modal. Verifique estabilidade, massa singular e escala ou reduza os modos solicitados.",
    );
  if (!/Finishing analysis on:/i.test(output))
    throw new Error("Saída modal incompleta do OOFEM.");
  const header = "Eigen Values (Omega^2) are:";
  const tableIndex = output.indexOf(header);
  const sections = [
    ...output.matchAll(
      /^Printing eigen vector no\.\s+(\d+), corresponding eigen value is\s+(\S+)[^\S\r\n]*\r?$/gm,
    ),
  ];
  if (tableIndex < 0 || sections.length !== input.roots)
    throw new Error(
      "A saída do OOFEM não contém a quantidade de autopares calculada.",
    );
  const table = output
    .slice(tableIndex + header.length, sections[0].index)
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.trim() && !/^[- ]+$|^Output for eigen value/.test(line.trim()),
    )
    .flatMap((line) => line.trim().split(/\s+/).map(numeric));
  const eigenvalues = sections.map(([, , value]) => numeric(value));
  if (
    table.length !== eigenvalues.length ||
    eigenvalues.some((value, i) => table[i] !== value)
  )
    throw new Error(
      "Os autovalores da tabela e das formas modais não coincidem.",
    );
  const scale = Math.max(...eigenvalues.map(Math.abs));
  if (eigenvalues.some((value) => value < -rigidTolerance * scale))
    throw new Error(
      "Autovalor negativo significativo. Verifique a estabilidade do modelo.",
    );
  if (eigenvalues.some((value) => Math.abs(value) <= rigidTolerance * scale))
    throw new Error(
      "Autovalor próximo de zero na escala do problema. Verifique modos de corpo rígido ou mecanismos.",
    );
  if (
    eigenvalues.some(
      (value, i) => i > 0 && value < eigenvalues[i - 1] * (1 - 1e-8),
    )
  )
    throw new Error("O OOFEM retornou autovalores fora da ordem esperada.");

  const spatial = input.project.mode === "spatial";
  const dofs = spatial ? [1, 2, 3, 4, 5, 6] : [1, 3, 5];
  const publicNodes = new Map(
    input.project.nodes.map((node) => [node.id, node]),
  );
  const origin = input.nodes[0];
  let length = 0;
  for (const node of input.nodes)
    length = Math.max(
      length,
      Math.hypot(node.x - origin.x, node.y - origin.y, node.z - origin.z),
    );
  if (!Number.isFinite(length))
    throw new Error("Geometria da forma modal fora do intervalo numérico.");
  length ||= 1;
  const modes = sections.map((section, i) => {
    const chunk = output.slice(
      section.index + section[0].length,
      sections[i + 1]?.index,
    );
    if (Number(section[1]) !== i + 1)
      throw new Error("Numeração dos vetores modais incompatível.");
    const values = new Map<number, Map<number, number>>();
    for (const match of chunk.matchAll(
      /^(?:RigidArm|GeneralSlave|Slave)?Node\s+(\d+)\s+\(\s*\d+\):((?:[\r\n]+[ \t]+dof[^\r\n]*)*)/gm,
    )) {
      const number = Number(match[1]);
      if (values.has(number)) throw new Error(`Nó modal repetido ${number}.`);
      const components = new Map<number, number>();
      for (const [, dof, value] of match[2].matchAll(
        /dof\s+(\d+)\s+d\s+(\S+)/g,
      )) {
        const key = Number(dof);
        if (components.has(key))
          throw new Error(`Grau modal repetido no nó ${number}.`);
        components.set(key, numeric(value));
      }
      values.set(number, components);
    }

    let divisor = 0;
    const raw = input.nodes.map((node) => {
      const components = values.get(node.number);
      if (!components || dofs.some((dof) => !components.has(dof)))
        throw new Error(
          `Forma modal incompleta no nó de análise ${node.number}.`,
        );
      const frame = node.objectId
        ? publicNodes.get(node.objectId)?.supportFrame
        : undefined;
      const basis =
        node.connection?.basis ?? (frame ? supportBasis(frame) : undefined);
      const vector = (offset: number): Point3 => {
        const local = Object.fromEntries(
          coordinates.map((axis, j) => [axis, components.get(offset + j) ?? 0]),
        ) as Point3;
        return basis ? supportToGlobal(local, basis) : local;
      };
      const u = vector(1),
        r = vector(4);
      const scaled = [u.x / length, u.y / length, u.z / length, r.x, r.y, r.z];
      for (const value of scaled)
        if (Math.abs(value) > Math.abs(divisor)) divisor = value;
      return scaled;
    });
    if (!divisor || !Number.isFinite(divisor))
      throw new Error("O OOFEM retornou uma forma modal nula ou não finita.");
    const shape: Record<number, Displacement> = Object.fromEntries(
      input.nodes.map((n, j) => {
        const [ux, uy, uz, rx, ry, rz] = raw[j].map((value) => value / divisor);
        return [n.number, { ux, uy, uz, rx, ry, rz }];
      }),
    );
    const physical = Object.fromEntries(
      input.nodes.flatMap((n) =>
        n.objectId ? [[n.objectId, shape[n.number]]] : [],
      ),
    );
    const eigenvalue = eigenvalues[i],
      omega = Math.sqrt(eigenvalue);
    return {
      number: i + 1,
      eigenvalue,
      omega,
      frequency: omega / (2 * Math.PI),
      period: (2 * Math.PI) / omega,
      divisor,
      shape,
      physical,
    };
  });
  return {
    input,
    revision,
    modes,
    length,
    solver: output.match(/OOFEM ver\.[^\r\n]+/)?.[0] ?? "OOFEM",
  };
}
