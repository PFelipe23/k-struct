import { readFileSync } from "node:fs";
import { parseProject } from "../../src/domain/model";
import type { MovingOptions, MovingProbe } from "../../src/domain/movingLoads";

export function movingBeam(split = false) {
  const file = split ? "cargas-moveis-duas-barras" : "cargas-moveis-viga";
  return parseProject(
    readFileSync(
      new URL(`../../examples/${file}.kstruct.json`, import.meta.url),
      "utf8",
    ),
  );
}

export function movingOptions(
  split = false,
  probe?: MovingProbe,
): MovingOptions {
  return {
    route: split
      ? [
          { memberId: "V1", forward: true },
          { memberId: "V2", forward: false },
        ]
      : [{ memberId: "V1", forward: true }],
    probe: probe ?? {
      kind: "section",
      memberId: "V1",
      t: split ? 1 : 0.5,
      side: "left",
      component: "m",
    },
    step: 2.5,
    direction: "-Z",
    axles: [
      { offset: 0, force: 60000 },
      { offset: 2, force: 40000 },
    ],
  };
}
