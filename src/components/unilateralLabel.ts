import type { UnilateralLink } from "../domain/model";
import { unilateralStateLabel } from "../domain/unilateral";
import type { UnilateralState } from "../solver/unilateral";
import { formatQuantity, type UnitPreferences } from "../units";

export function unilateralLabel(
  link: UnilateralLink,
  state: UnilateralState | undefined,
  units: UnitPreferences,
) {
  if (!state) return link.name;
  const status = unilateralStateLabel(link.kind, state.active);
  const force = formatQuantity(state.force, "force", units);
  const gap = formatQuantity(state.gap, "displacement", units);
  return `${link.name} · ${status} · ${force} ${units.force} · folga ${gap} ${units.displacement}`;
}
