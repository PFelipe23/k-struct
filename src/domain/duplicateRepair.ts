import { rebaseThermal, sameThermal, setThermalField } from "./thermalLoads";
import { transformMotions, setPrescribedMotion } from "./prescribedMotions";
import { rebaseDistributedLoad } from "./memberDistributedLoads";
import {
  pointLoadFrame,
  rebasePointLoad,
  type LoadFrame,
} from "./memberPointLoads";
import { remapDiaphragmNodes } from "./diaphragms";
import { centeredOffsets } from "./memberOffsets";
import { sameStiffness } from "./memberStiffness";
import { distance, tolerance } from "./geometry";
import {
  endpoints,
  mergeMap,
  mergeGroups,
  overlapLength,
  pairKey,
  stagedMembers,
  type Merge,
} from "./duplicateGeometry";
import { remapGroups } from "./editing";
import {
  projectSchema,
  referenceErrors,
  free,
  type NodalLoad,
  type UniformLoad,
  type Member,
  type Project,
  type StructuralNode,
} from "./model";
import {
  combineSupport,
  hasElasticSupport,
  hasSpring,
  hasSupport,
  sameSupportAxes,
} from "./supports";

export type Decisions = {
  nodes: Merge[];
  members: Merge[];
  removeNull: string[];
  answers: Record<string, string>;
};
export const noRepairs = (): Decisions => ({
  nodes: [],
  members: [],
  removeNull: [],
  answers: {},
});
type Option = { value: string; label: string };
export type Question = {
  key: string;
  title: string;
  options: Option[];
  value: string;
};
type Item = { id: string; name: string };
export const named = (item: Item) => `${item.name} [${item.id}]`;
const dofs = Object.keys(free()) as (keyof ReturnType<typeof free>)[];
export const supportText = (node: StructuralNode) => {
  const keys = dofs
    .flatMap((k) =>
      node.restraints[k]
        ? [k.toUpperCase()]
        : hasSpring(node, k)
          ? [
              `${k.toUpperCase()} elástico (${node.springs![k]} ${k[0] === "u" ? "N/m" : "N·m/rad"})`,
            ]
          : [],
    )
    .concat(node.foundation ? [`Fundação ${node.foundation.name}`] : [])
    .join(", ");
  return keys
    ? `${keys} · ${node.supportFrame ? "referencial local" : "referencial global"}`
    : "livre";
};
export const loadText = (row: NodalLoad | UniformLoad) =>
  "nodeId" in row
    ? `F (N) = [${[row.fx, row.fy, row.fz].join(", ")}], M (N·m) = [${[row.mx, row.my, row.mz].join(", ")}]`
    : `q (N/m) = [${[row.qx, row.qy, row.qz].join(", ")}]`;
const sourceOption = (item: Item) => ({
  value: "use:" + item.id,
  label: "Usar " + named(item),
});
const acknowledge = [{ value: "confirm", label: "Confirmar esta decisão" }];
export function planRepair(
  stage: ReturnType<typeof stagedMembers>,
  choices: Pick<Decisions, "members" | "removeNull" | "answers">,
  formatLoad: (row: NodalLoad | UniformLoad) => string = loadText,
) {
  const source = stage.source;
  const p = structuredClone(source),
    members = new Map(source.members.map((m) => [m.id, m])),
    nodes = new Map(source.nodes.map((n) => [n.id, n]));
  const changedNode = stage.map,
    changedMember = mergeMap(choices.members);
  const candidate = new Map(stage.members.map((m) => [m.id, m]));
  const questions: Question[] = [],
    notes: string[] = [],
    blocking: string[] = [];
  function ask(parts: string[], title: string, options: Option[]) {
    const key = JSON.stringify(parts),
      answer = choices.answers[key];
    const value = options.some((o) => o.value === answer) ? answer : "";
    questions.push({ key, title, options, value });
    return value;
  }
  for (const [drop, keep] of changedMember) {
    const a = candidate.get(drop),
      b = candidate.get(keep);
    if (!a || !b || endpoints(a) !== endpoints(b) || stage.nulls.includes(drop))
      throw new Error(
        "As barras escolhidas precisam ter as mesmas extremidades após as uniões de nós.",
      );
  }
  const removed = new Set(choices.removeNull);
  for (const id of removed)
    if (!stage.nulls.includes(id))
      throw new Error("A barra marcada para exclusão já não é nula.");
  p.members = stage.members
    .filter((m) => !changedMember.has(m.id) && !removed.has(m.id))
    .map((m) => ({ ...m }));
  p.nodes = p.nodes.filter((n) => !changedNode.has(n.id));
  if (p.unilateralLinks)
    p.unilateralLinks = p.unilateralLinks.map((link) => {
      const nodeId = changedNode.get(link.nodeId) ?? link.nodeId;
      return link.kind === "stop"
        ? { ...link, nodeId }
        : {
            ...link,
            nodeId,
            anchorId: changedNode.get(link.anchorId) ?? link.anchorId,
          };
    });
  const survivingMembers = new Map(p.members.map((m) => [m.id, m]));
  const mappedLinks = new Map<string, Project["meshConnections"][number]>();
  for (const link of p.meshConnections) {
    const nodeId = changedNode.get(link.nodeId) ?? link.nodeId;
    const memberId = changedMember.get(link.memberId) ?? link.memberId;
    const m = survivingMembers.get(memberId);
    if (m && nodeId !== m.start && nodeId !== m.end)
      mappedLinks.set(memberId + ":" + nodeId, { memberId, nodeId });
  }
  p.meshConnections = [...mappedLinks.values()];
  const nodeDraft = new Map(p.nodes.map((n) => [n.id, n]));
  type Load = NodalLoad | UniformLoad;
  // Preserve independent load records. The solver sums records only when the user chooses to.
  function resolveRows<T extends Load>(
    rows: T[],
    ids: string[],
    items: Map<string, Item>,
    key: "nodeId" | "memberId",
    pattern: Item,
  ) {
    const keep = ids[0],
      idOf = (row: T) =>
        key === "nodeId"
          ? (row as NodalLoad).nodeId
          : (row as UniformLoad).memberId;
    const inGroup = new Set(ids),
      values = rows.filter((row) => inGroup.has(idOf(row)));
    if (!values.length) return rows;

    const contributors = new Set(
      values
        .filter((row) =>
          Object.entries(row).some(([field, v]) => field !== key && v !== 0),
        )
        .map(idOf),
    );
    let policy = "all";
    if (contributors.size > 1)
      policy = ask(
        [key, "loads", pattern.id, ...ids],
        `Cargas em ${named(pattern)} para ${named(items.get(keep)!)}`,
        [
          { value: "all", label: "Somar as ações globais de todas as origens" },
          ...ids.map((id) => sourceOption(items.get(id)!)),
        ],
      );
    for (const row of values) {
      const destination = !policy
        ? "aguarda decisão"
        : policy === "all" || policy === "use:" + idOf(row)
          ? named(items.get(keep)!)
          : "descartar";
      notes.push(
        `${named(pattern)} · ${named(items.get(idOf(row))!)} → ${destination} · ${formatLoad(row)}`,
      );
    }
    return rows.flatMap((row) =>
      !inGroup.has(idOf(row))
        ? [row]
        : policy === "all" || policy === "use:" + idOf(row)
          ? [{ ...row, [key]: keep }]
          : [],
    );
  }
  for (const [keep, ids] of mergeGroups(changedNode)) {
    const dst = nodeDraft.get(keep)!,
      label = named(dst),
      supports = ids.map((id) => nodes.get(id)!);
    for (const n of supports)
      notes.push(`Apoio · ${named(n)} → ${label} · ${supportText(n)}`);
    const restrained = supports.filter(hasSupport);
    const elasticCount = restrained.filter(hasElasticSupport).length;
    const targetFrame = (hasSupport(dst) ? dst : restrained[0])?.supportFrame;
    const hasFoundation = restrained.some((n) => n.foundation);
    const canUnion =
      !hasFoundation &&
      restrained.every((n) => sameSupportAxes(n.supportFrame, targetFrame));
    if (
      !canUnion ||
      elasticCount > 1 ||
      supports.some((n) =>
        dofs.some(
          (k) =>
            n.restraints[k] !== dst.restraints[k] ||
            (n.springs?.[k] ?? 0) !== (dst.springs?.[k] ?? 0),
        ),
      )
    ) {
      const value = ask(
        ["supports", ...ids],
        `Vínculos diferentes em ${label}`,
        [
          ...(canUnion
            ? [
                {
                  value: "union",
                  label: elasticCount
                    ? "Unir vínculos e somar molas em paralelo"
                    : "Unir os graus de liberdade restringidos",
                },
              ]
            : []),
          ...supports.map(sourceOption),
        ],
      );
      if (value === "union") {
        if (targetFrame) dst.supportFrame = targetFrame;
        else delete dst.supportFrame;
        for (const k of dofs)
          dst.restraints[k] = supports.some((n) => n.restraints[k]);
        delete dst.springs;
        for (const n of supports) combineSupport(dst, n);
      } else if (value) {
        const chosen = nodes.get(value.slice(4))!;
        dst.restraints = { ...chosen.restraints };
        if (chosen.foundation)
          dst.foundation = structuredClone(chosen.foundation);
        else delete dst.foundation;
        if (chosen.springs) dst.springs = { ...chosen.springs };
        else delete dst.springs;
        if (chosen.supportFrame) dst.supportFrame = chosen.supportFrame;
        else delete dst.supportFrame;
      }
      if (value) notes.push(`Apoio final · ${label} · ${supportText(dst)}`);
    }
    for (const pat of p.loadPatterns) {
      pat.nodal = resolveRows(pat.nodal, ids, nodes, "nodeId", pat);
      const original = pat.prescribed?.filter((r) => ids.includes(r.nodeId));
      if (!original?.length) continue;
      pat.prescribed = pat.prescribed!.filter((r) => !ids.includes(r.nodeId));
      const contributions = supports.flatMap((n) => {
        const rows = original.filter((r) => r.nodeId === n.id);
        if (rows.length && !sameSupportAxes(n.supportFrame, dst.supportFrame)) {
          blocking.push(
            `${pat.name} · ${n.name}: alinhe os eixos dos apoios antes de unir nós com movimentos prescritos.`,
          );
          return [];
        }
        return transformMotions(
          rows,
          keep,
          n.supportFrame,
          dst.supportFrame,
          (v) => v,
          1,
        ).map((r) => ({ ...r, source: n.id }));
      });
      for (const dof of dofs) {
        const rows = contributions.filter((r) => r.dof === dof);
        if (!rows.length) continue;
        if (!dst.restraints[dof]) {
          blocking.push(
            `${label} · ${dof.toUpperCase()}: a união precisa conservar a restrição do movimento prescrito em ${pat.name}.`,
          );
          continue;
        }
        let selected = rows[0];
        if (rows.some((r) => r.value !== selected.value)) {
          const choice = ask(
            ["motion", pat.id, dof, ...ids],
            `Movimentos ${dof.toUpperCase()} diferentes em ${pat.name} para ${label}`,
            rows.map((r) => sourceOption(nodes.get(r.source)!)),
          );
          if (!choice) continue;
          selected = rows.find((r) => choice === "use:" + r.source)!;
        }
        setPrescribedMotion(pat, { nodeId: keep, dof, value: selected.value });
      }
    }
  }
  for (const m of stage.members) {
    const old = members.get(m.id)!;
    if (m.start !== old.start || m.end !== old.end) {
      const span = distance(nodes.get(m.start)!, nodes.get(m.end)!);
      notes.push(
        `Incidência · ${named(m)} · ${old.start} → ${old.end} passa a ${m.start} → ${m.end} · ${span.toPrecision(6)} m`,
      );
      if (
        !removed.has(m.id) &&
        !changedMember.has(m.id) &&
        !choices.members.some((pair) => pair.keep === m.id)
      ) {
        for (const pat of source.loadPatterns)
          for (const l of pat.uniform.filter((row) => row.memberId === m.id))
            notes.push(
              `${named(pat)} · mantida em ${named(m)} na nova extensão · ${formatLoad(l)}`,
            );
      }
    }
  }
  for (const [keep, ids] of mergeGroups(changedMember)) {
    const dst = members.get(keep)!;
    notes.push(
      ...ids.map((id) => `Barra · ${named(members.get(id)!)} → ${named(dst)}`),
    );
    if (
      ids.some((id) => {
        const m = members.get(id)!;
        return (
          m.sectionId !== dst.sectionId ||
          m.roll !== dst.roll ||
          (m.roll !== 0 &&
            candidate.get(id)!.start !== candidate.get(keep)!.start)
        );
      })
    ) {
      ask(
        ["section", ...ids],
        `Conservar a seção ${dst.sectionId}, a rotação de ${dst.roll}° e o sentido de ${named(dst)}`,
        acknowledge,
      );
    }
    const ends = dst.offsets ?? centeredOffsets;
    if (ids.some((id) => !sameStiffness(members.get(id)!, dst, source.mode))) {
      ask(
        ["stiffness", ...ids],
        `Conservar os modificadores de rigidez de ${named(dst)}`,
        acknowledge,
      );
    }
    if (
      ids.some((id) => {
        const source = members.get(id)!.offsets ?? centeredOffsets;
        const same = candidate.get(id)!.start === candidate.get(keep)!.start;
        return (["i", "j"] as const).some((side) => {
          const other = source[same ? side : side === "i" ? "j" : "i"];
          return (
            ends[side].rigidLength !== other.rigidLength ||
            distance(ends[side].eccentricity, other.eccentricity) > 0
          );
        });
      })
    )
      ask(
        ["offsets", ...ids],
        `Conservar as excentricidades e os trechos rígidos de ${named(dst)}`,
        acknowledge,
      );
    for (const pat of p.loadPatterns) {
      pat.uniform = resolveRows(pat.uniform, ids, members, "memberId", pat);
      function mergeActions<T extends { memberId: string }>(
        actions: T[],
        key: string,
        label: string,
        rebase: (l: T, from: LoadFrame, to: LoadFrame, id: string) => T,
      ) {
        const owners = new Set(
          actions
            .filter((l) => ids.includes(l.memberId))
            .map((l) => l.memberId),
        );
        if (!owners.size) return actions;
        const policy =
          owners.size === 1
            ? "all"
            : ask(
                [key, pat.id, ...ids],
                `${label} de ${pat.name} em ${dst.name}`,
                [
                  { value: "all", label: "Manter as ações de todas as barras" },
                  ...ids.map((id) => sourceOption(members.get(id)!)),
                ],
              );
        const target = pointLoadFrame(
          survivingMembers.get(keep)!,
          nodeDraft,
          p.mode,
        );
        const result = actions.flatMap((l) => {
          if (!owners.has(l.memberId)) return [l];
          if (policy !== "all" && policy !== "use:" + l.memberId) return [];
          return [
            rebase(
              l,
              pointLoadFrame(members.get(l.memberId)!, nodes, p.mode),
              target,
              keep,
            ),
          ];
        });
        notes.push(`${pat.name}: ${label} na união de ${dst.name}.`);
        return result;
      }
      if (pat.thermal?.some((f) => ids.includes(f.memberId))) {
        const target = pointLoadFrame(
          survivingMembers.get(keep)!,
          nodeDraft,
          p.mode,
        );
        const destSection = p.sections.find((s) => s.id === dst.sectionId)!;
        const fields = pat.thermal
          .filter((f) => ids.includes(f.memberId))
          .map((f) => {
            const m = members.get(f.memberId)!;
            const from = pointLoadFrame(m, nodes, p.mode);
            const section = p.sections.find((s) => s.id === m.sectionId)!;
            return {
              source: m,
              field: rebaseThermal(
                f,
                from.axes,
                target.axes,
                keep,
                section,
                destSection,
              ),
            };
          });
        let selected = fields[0];
        if (!fields.every((row) => sameThermal(row.field, selected.field))) {
          const choice = ask(
            ["thermal", pat.id, ...ids],
            `Ação térmica de ${pat.name} em ${dst.name}`,
            fields.map((row) => sourceOption(row.source)),
          );
          selected =
            fields.find((row) => choice === "use:" + row.source.id) ?? selected;
        }
        pat.thermal = pat.thermal.filter((f) => !ids.includes(f.memberId));
        setThermalField(pat, selected.field);
        notes.push(
          `${pat.name}: conservar a ação térmica de ${named(selected.source)}.`,
        );
      }
      if (pat.points)
        pat.points = mergeActions(
          pat.points,
          "points",
          "Cargas concentradas",
          rebasePointLoad,
        );
      if (pat.distributed)
        pat.distributed = mergeActions(
          pat.distributed,
          "distributed",
          "Cargas por trecho",
          (load, from, to, id) => rebaseDistributedLoad(load, from, to, id),
        );
    }
  }
  for (const id of stage.nulls) {
    const m = members.get(id)!;
    if (removed.has(id)) {
      notes.push(`Excluir barra nula · ${named(m)}`);
      for (const pat of p.loadPatterns) {
        for (const l of pat.uniform.filter((l) => l.memberId === id))
          notes.push(
            `${named(pat)} · excluir carga de ${named(m)} · ${formatLoad(l)}`,
          );
        pat.uniform = pat.uniform.filter((l) => l.memberId !== id);
        if (pat.thermal?.some((f) => f.memberId === id)) {
          notes.push(`${pat.name}: excluir a ação térmica de ${named(m)}.`);
          pat.thermal = pat.thermal.filter((f) => f.memberId !== id);
        }
        if (pat.distributed?.some((l) => l.memberId === id)) {
          notes.push(
            `${pat.name}: excluir as cargas por trecho de ${named(m)}.`,
          );
          pat.distributed = pat.distributed.filter((l) => l.memberId !== id);
        }
        if (pat.points?.some((l) => l.memberId === id)) {
          notes.push(
            `${pat.name}: excluir as cargas concentradas de ${named(m)}.`,
          );
          pat.points = pat.points.filter((l) => l.memberId !== id);
        }
      }
    } else if (distance(nodes.get(m.start)!, nodes.get(m.end)!) >= tolerance)
      blocking.push(
        `${named(m)} ficaria com comprimento nulo. Confirme sua exclusão com as referências listadas ou retire a união de nós.`,
      );
  }
  for (const peers of stage.byEnds.values()) {
    const remaining = peers.filter((m) => !changedMember.has(m.id));
    if (new Set(remaining.map((m) => endpoints(members.get(m.id)!))).size > 1) {
      ask(
        ["duplicates", ...remaining.map((m) => m.id)],
        `A união cria barras duplicadas: ${remaining.map(named).join(", ")}. Una as duplicatas ou escolha mantê-las independentes.`,
        [{ value: "confirm", label: "Manter essas barras independentes" }],
      );
    }
  }
  if (changedNode.size) {
    const checked = new Set<string>();
    const span = (m: Member, other: Member) =>
      overlapLength(
        nodes.get(m.start)!,
        nodes.get(m.end)!,
        nodes.get(other.start)!,
        nodes.get(other.end)!,
      );
    for (const m of p.members) {
      const original = members.get(m.id)!;
      if (m.start === original.start && m.end === original.end) continue;
      for (const other of p.members) {
        const key = pairKey(m.id, other.id);
        if (
          m.id === other.id ||
          checked.has(key) ||
          endpoints(m) === endpoints(other)
        )
          continue;
        checked.add(key);
        const overlap = span(m, other);
        if (
          overlap > tolerance &&
          Math.abs(span(original, members.get(other.id)!) - overlap) > 1e-12
        ) {
          ask(
            ["overlap", key],
            `Sobreposição de ${overlap.toPrecision(5)} m entre ${named(m)} e ${named(other)}. Retire a união para corrigir a extensão ou confirme a sobreposição.`,
            [{ value: "confirm", label: "Manter ambas as barras sobrepostas" }],
          );
        }
      }
    }
  }
  const index = (map: Map<string, string>) =>
    new Map([...map].map(([from, to]) => [from, [to]]));
  const nodeRefs = index(changedNode),
    memberRefs = index(changedMember);
  for (const id of removed) memberRefs.set(id, []);
  for (const group of source.selectionGroups)
    for (const obj of group.objects) {
      const ids =
        obj.kind === "member"
          ? memberRefs.get(obj.id)
          : obj.kind === "node"
            ? nodeRefs.get(obj.id)
            : undefined;
      if (ids)
        notes.push(
          `Grupo ${named(group)} · ${obj.id} → ${ids[0] ?? "removido"}`,
        );
    }
  for (const pattern of p.loadPatterns)
    for (const strip of pattern.wind ?? []) {
      strip.bottomId = changedNode.get(strip.bottomId) ?? strip.bottomId;
      strip.topId = changedNode.get(strip.topId) ?? strip.topId;
    }
  remapDiaphragmNodes(p, nodeRefs);
  for (const panel of p.loadPanels ?? [])
    for (const k of ["a", "b", "d"] as const)
      panel[k] = nodeRefs.get(panel[k])?.[0] ?? panel[k];
  remapGroups(p, "node", nodeRefs);
  remapGroups(p, "member", memberRefs);
  const changes = changedNode.size + changedMember.size + removed.size;
  if (changes) {
    if (!projectSchema.safeParse(p).success)
      blocking.push("A correção excede os limites do projeto.");
    blocking.push(...referenceErrors(p));
  }
  const ready =
    changes > 0 && !blocking.length && questions.every((q) => q.value);
  return {
    source,
    project: ready ? p : null,
    questions,
    notes,
    blocking,
    changes,
  };
}
