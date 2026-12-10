import { describe, expect, it } from "vitest";
import { createProject, parseProject, responseSpectrumSchema, serializeProject, type ResponseSpectrum } from "../src/domain/model";
import { parseSpectrumTable, querySpectrum } from "../src/domain/responseSpectrum";

const spectrum: ResponseSpectrum = {
  id: "RS1", name: "Elástico", source: "NBR", ordinateKind: "pseudo-acceleration",
  ordinateUnit: "g", dampingRatio: 0.05, scaleFactor: 2, gravity: 9.80665,
  points: [{ period: 0, ordinate: 0 }, { period: 1, ordinate: 1 }, { period: 2, ordinate: 0.5 }],
};

describe("response spectrum registry", () => {
  it("migrates v32 projects and round-trips the new registry", () => {
    const legacy = createProject();
    const value = { ...legacy, schemaVersion: 32 } as Record<string, unknown>;
    delete value.responseSpectra;
    const migrated = parseProject(JSON.stringify(value));
    expect(migrated.schemaVersion).toBe(36);
    expect(migrated.responseSpectra).toEqual([]);
    migrated.responseSpectra.push(spectrum);
    expect(parseProject(serializeProject(migrated)).responseSpectra).toEqual([spectrum]);
  });

  it("imports semicolon and tab tables with decimal comma, headers, sorting and duplicate rows", () => {
    expect(parseSpectrumTable("T;Sa\n1,0;0,5\n0;0\n1,0;0,5").points).toEqual([
      { period: 0, ordinate: 0 }, { period: 1, ordinate: 0.5 },
    ]);
    expect(parseSpectrumTable("period\tSa\n0\t0\n0.5\t1").points).toHaveLength(2);
  });

  it("rejects conflicting repeated periods and invalid rows without yielding a partial import", () => {
    expect(() => parseSpectrumTable("0;0\n1;0.5\n1;0.6")).toThrow(/repetido/);
    expect(() => parseSpectrumTable("0;0\ntexto;1")).toThrow(/Linha 2/);
  });

  it("rejects invalid damping and non-finite ordinate values", () => {
    expect(responseSpectrumSchema.safeParse({ ...spectrum, dampingRatio: 1 }).success).toBe(false);
    expect(() => parseSpectrumTable("0;0\n1;Infinity")).toThrow(/Linha 2/);
  });

  it("interpolates, converts g to m/s², applies scale, and does not extrapolate", () => {
    expect(querySpectrum(spectrum, 0.5)).toMatchObject({
      status: "ok", period: 0.5, ordinate: 0.5, scaledOrdinate: 1, acceleration: 9.80665,
    });
    expect(querySpectrum(spectrum, 3)).toEqual({ status: "out-of-range", minimum: 0, maximum: 2 });
  });

  it("matches the acceptance example in original and scaled units", () => {
    const points = parseSpectrumTable("T;Sa\n0,20;0,50\n0,40;0,30", { delimiter: ";", decimal: ",", header: true }).points;
    const accepted = { ...spectrum, ordinateUnit: "g" as const, scaleFactor: 1.5, points };
    const result = querySpectrum(accepted, 0.3);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.ordinate).toBeCloseTo(0.4, 10);
      expect(result.scaledOrdinate).toBeCloseTo(0.6, 10);
      expect(result.acceleration).toBeCloseTo(5.88399, 10);
    }
    const metricPoints = parseSpectrumTable("T;Sa\n0,20;4,903325\n0,40;2,941995", { delimiter: ";", decimal: ",", header: true }).points;
    const metric = { ...accepted, ordinateUnit: "m/s²" as const, scaleFactor: 1, points: metricPoints };
    const metricResult = querySpectrum(metric, 0.3);
    expect(metricResult.status).toBe("ok");
    if (metricResult.status === "ok") expect(metricResult.ordinate).toBeCloseTo(3.92266, 10);
    expect(querySpectrum(accepted, 0.2).status).toBe("ok");
    expect(querySpectrum(metric, 0.4).status).toBe("ok");
  });
});
