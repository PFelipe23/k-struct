import { responseSpectrumSchema, type ResponseSpectrum } from "./model";

export type SpectrumImportOptions = {
  delimiter?: "auto" | "," | ";" | "\t";
  decimal?: "auto" | "." | ",";
  header?: "auto" | boolean;
};

export type SpectrumQuery =
  | { status: "ok"; period: number; ordinate: number; scaledOrdinate: number; acceleration: number }
  | { status: "out-of-range"; minimum: number; maximum: number };

function splitDelimited(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const character = line[i];
    if (character === '"') {
      if (quoted && line[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      cells.push(cell.trim()); cell = "";
    } else cell += character;
  }
  if (quoted) throw new Error("Há uma aspa sem fechamento na tabela.");
  cells.push(cell.trim());
  return cells;
}

function numberCell(value: string, decimal: "." | ","): number | null {
  const normalized = value.trim().replaceAll(" ", "");
  if (!normalized) return null;
  const canonical = decimal === "," ? normalized.replaceAll(".", "").replace(",", ".") : normalized.replaceAll(",", "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(canonical)) return null;
  const result = Number(canonical);
  return Number.isFinite(result) ? result : null;
}

export function parseSpectrumTable(
  source: string,
  options: SpectrumImportOptions = {},
): { points: Array<{ period: number; ordinate: number }>; delimiter: string; decimal: "." | "," } {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
  if (!lines.length) throw new Error("Cole ao menos duas linhas com período e aceleração.");
  const delimiter = options.delimiter && options.delimiter !== "auto"
    ? options.delimiter
    : lines[0].includes("\t") ? "\t" : lines[0].includes(";") ? ";" : ",";
  const rows = lines.map((line, index) => {
    try { return splitDelimited(line, delimiter); }
    catch (cause) { throw new Error(`Linha ${index + 1}: ${cause instanceof Error ? cause.message : String(cause)}`); }
  });
  if (rows.some((row) => row.length !== 2)) throw new Error("Cada linha deve conter exatamente duas colunas: período e aceleração.");
  const decimal: "." | "," = options.decimal && options.decimal !== "auto"
    ? options.decimal
    : delimiter !== "," && rows.some((row) => row.some((cell) => /^\s*\d+,\d+\s*$/.test(cell))) ? "," : ".";
  const firstNumeric = rows[0].every((cell) => numberCell(cell, decimal) !== null);
  const hasHeader = typeof options.header === "boolean" ? options.header : !firstNumeric;
  const points: Array<{ period: number; ordinate: number }> = [];
  const seen = new Map<number, number>();
  for (const [index, row] of rows.entries()) {
    if (index === 0 && hasHeader) continue;
    const period = numberCell(row[0], decimal), ordinate = numberCell(row[1], decimal);
    if (period === null || ordinate === null) throw new Error(`Linha ${index + 1}: informe dois números finitos.`);
    if (period < 0 || ordinate < 0) throw new Error(`Linha ${index + 1}: período e aceleração não podem ser negativos.`);
    if (seen.has(period)) {
      if (seen.get(period) !== ordinate) throw new Error(`Linha ${index + 1}: período repetido com aceleração diferente.`);
      continue;
    }
    seen.set(period, ordinate); points.push({ period, ordinate });
    if (points.length > 10000) throw new Error("O limite é de 10.000 pontos por espectro.");
  }
  points.sort((a, b) => a.period - b.period);
  if (points.length < 2) throw new Error("O espectro precisa de ao menos dois períodos distintos.");
  return { points, delimiter, decimal };
}

export function querySpectrum(spectrum: ResponseSpectrum, period: number): SpectrumQuery {
  const points = spectrum.points;
  const minimum = points[0].period, maximum = points[points.length - 1].period;
  if (!Number.isFinite(period) || period < minimum || period > maximum)
    return { status: "out-of-range", minimum, maximum };
  const exact = points.find((point) => point.period === period);
  let ordinate: number;
  if (exact) ordinate = exact.ordinate;
  else {
    let upper = points.findIndex((point) => point.period > period);
    if (upper < 1) upper = 1;
    const left = points[upper - 1], right = points[upper];
    const ratio = (period - left.period) / (right.period - left.period);
    ordinate = left.ordinate + ratio * (right.ordinate - left.ordinate);
  }
  const scaledOrdinate = ordinate * spectrum.scaleFactor;
  const base = spectrum.ordinateUnit === "g" ? scaledOrdinate * spectrum.gravity : scaledOrdinate;
  return { status: "ok", period, ordinate, scaledOrdinate, acceleration: base };
}

export function validateSpectrum(value: unknown): ResponseSpectrum {
  return responseSpectrumSchema.parse(value);
}
