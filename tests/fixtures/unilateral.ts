import { readFileSync } from "node:fs";
import { parseProject } from "../../src/domain/model";

export function unilateralExample(
  kind: "stop" | "tie" = "stop",
  subdivisions = 1,
) {
  const file = kind === "stop" ? "batente-com-folga" : "tirante-com-folga";
  const project = parseProject(
    readFileSync(
      new URL(`../../examples/${file}.kstruct.json`, import.meta.url),
      "utf8",
    ),
  );
  project.unilateralPath!.subdivisions = subdivisions;
  return project;
}
