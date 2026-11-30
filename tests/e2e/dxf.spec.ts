import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addPoint,
  appendMember,
  beamExample,
  createProject,
  parseProject,
  serializeProject,
} from "../../src/domain/model";
import { analyzeInBrowser } from "../fixtures/analyze-in-browser";
import { openProjectInBrowser } from "../fixtures/open-project";

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../examples/${name}`, import.meta.url));
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Referência DXF" });
const draft = async (page: Page) =>
  parseProject(
    await page.evaluate(() => localStorage.getItem("kstruct.draft.v33")!),
  );

test("pede unidade, informa DXF inválido e permite cancelar", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Referência DXF").click();
  const ui = dialog(page);
  const input = ui.getByLabel("Arquivo DXF");
  await input.setInputFiles({
    name: "invalido.dxf",
    mimeType: "application/dxf",
    buffer: Buffer.from("0\nMALFORMADO\n"),
  });
  await expect(ui.getByRole("alert")).toContainText(
    "Estrutura de seções DXF inválida",
  );
  await input.setInputFiles(fixture("referencia-sem-unidade.dxf"));
  await expect(ui.getByRole("status")).toContainText(
    "O DXF não declara uma unidade",
  );
  const apply = ui.getByRole("button", { name: "Aplicar referência" });
  await expect(apply).toBeDisabled();
  await ui
    .getByRole("combobox", { name: /Unidade do desenho/ })
    .selectOption("m");
  await expect(apply).toBeEnabled();
  await ui.getByRole("button", { name: "Cancelar" }).click();
  await expect(ui).toHaveCount(0);
  await expect(button(page, "Desfazer")).toBeDisabled();
  expect((await draft(page)).dxfReferences).toEqual([]);
});

test("mede, converte a seleção em um passo e reabre a referência em outro diretório", async ({
  page,
}) => {
  const p = createProject("spatial");
  const a = addPoint(p, { x: -3, y: 6, z: 3 });
  const b = addPoint(p, { x: -3, y: 4, z: 3 });
  const existing = appendMember(p, {
    start: a.id,
    end: b.id,
    sectionId: p.sections[0].id,
    roll: 0,
  });
  await page.goto("/");
  await openProjectInBrowser(page, "base.kstruct.json", serializeProject(p));
  await button(page, "Referência DXF").click();
  const ui = dialog(page);
  await ui
    .getByLabel("Arquivo DXF")
    .setInputFiles(fixture("referencia-mm.dxf"));
  await expect(
    ui.getByRole("combobox", { name: /Unidade do desenho/ }),
  ).toHaveValue("mm");
  await expect(ui).toContainText("ARC · 1");
  await expect(ui).toContainText("INSERT · 1");
  await expect(ui).toContainText("LWPOLYLINE (arco/bulge) · 1");
  await expect(
    ui.getByRole("checkbox", { name: "OCULTA", exact: true }),
  ).not.toBeChecked();
  expect(await ui.getByRole("row").filter({ hasText: "OCULTA" }).count()).toBe(
    0,
  );
  await ui.getByLabel("Plano de destino").selectOption("XY");
  await ui.getByLabel("Pavimento").selectOption("3");
  await ui.getByLabel("Rotação").fill("90");
  const row = ui.getByRole("row").filter({ hasText: "(0; 0) → (0; 4) · 4 m" });
  await expect(row).toBeVisible();
  await ui.getByLabel("Medir entre pontos").check();
  await ui.getByLabel("Ponto de medição 1").selectOption({ index: 1 });
  await ui.getByLabel("Ponto de medição 2").selectOption({ index: 2 });
  await expect(ui.getByLabel("Distância medida")).toHaveText("4 m");
  await ui
    .getByRole("row")
    .filter({ hasText: "VIGAS" })
    .getByRole("checkbox")
    .all()
    .then(async (boxes) => {
      for (const box of boxes) await box.check();
    });
  await expect(ui).toContainText("Coincide com B1");
  await expect(ui).toContainText(
    "2 nós novos · 1 nó reutilizado · 2 barras novas · 1 barra coincidente",
  );
  await ui.getByRole("button", { name: "Converter selecionados" }).click();
  await expect(ui).toHaveCount(0);
  await expect(page.locator(".model-count")).toHaveText("4 nós · 3 barras");
  const converted = await draft(page);
  expect(converted.nodes.slice(2).map(({ x, y, z }) => [x, y, z])).toEqual([
    [0, 0, 3],
    [0, 4, 3],
  ]);
  expect(converted.members.at(0)?.id).toBe(existing.id);
  expect(
    converted.members.slice(1).map(({ start, end }) => [start, end]),
  ).toEqual([
    [converted.nodes[2].id, converted.nodes[3].id],
    [converted.nodes[3].id, b.id],
  ]);
  await button(page, "Desfazer").click();
  await expect(page.locator(".model-count")).toHaveText("2 nós · 1 barras");
  await expect(button(page, "Desfazer")).toBeDisabled();
  expect((await draft(page)).dxfReferences).toEqual([]);
  await button(page, "Refazer").click();
  await expect(page.locator(".model-count")).toHaveText("4 nós · 3 barras");
  expect(await draft(page)).toEqual(converted);

  const destination = await mkdtemp(join(tmpdir(), "kstruct-dxf-"));
  try {
    const location = join(destination, "reabertura.kstruct.json");
    const downloading = page.waitForEvent("download");
    await button(page, "Salvar projeto").click();
    await (await downloading).saveAs(location);
    const contents = await readFile(location, "utf8");
    expect(parseProject(contents)).toEqual(converted);
    await openProjectInBrowser(page, "reabertura.kstruct.json", contents);
    await button(page, "Referência DXF").click();
    await ui
      .getByLabel("Referência no projeto")
      .selectOption(converted.dxfReferences[0].id);
    await expect(ui.getByLabel("Rotação")).toHaveValue("90");
    await expect(ui.getByLabel("Origem DXF X")).toHaveValue("100000");
    await expect(row).toBeVisible();
    await ui.getByRole("button", { name: "Aplicar referência" }).click();
    await expect(page.locator(".dxf-overlay")).toBeVisible();
    await button(page, "Referência DXF").click();
    await ui
      .getByLabel("Referência no projeto")
      .selectOption(converted.dxfReferences[0].id);
    await ui.getByLabel("Mostrar referência").uncheck();
    await ui.getByLabel("Capturar extremidades e pontos médios").uncheck();
    await ui.getByRole("button", { name: "Aplicar referência" }).click();
    await expect(page.locator(".dxf-overlay")).toHaveCount(0);
    const hidden = await draft(page);
    expect(hidden.nodes).toEqual(converted.nodes);
    expect(hidden.members).toEqual(converted.members);
    expect(hidden.dxfReferences[0]).toMatchObject({
      visible: false,
      snap: false,
    });
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test("captura um ponto médio DXF no editor e permite desligar a captura", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Referência DXF").click();
  const ui = dialog(page);
  await ui
    .getByLabel("Arquivo DXF")
    .setInputFiles(fixture("referencia-sem-unidade.dxf"));
  await ui
    .getByRole("combobox", { name: /Unidade do desenho/ })
    .selectOption("m");
  await ui.getByLabel("Origem no projeto X").fill("1.23");
  const apply = ui.getByRole("button", { name: "Aplicar referência" });
  await apply.click();
  const saved = await draft(page);
  expect(saved.nodes).toHaveLength(0);
  const drawing = page.getByRole("application", {
    name: "Área de lançamento XZ",
  });
  const path = drawing.locator(".dxf-overlay path");
  await button(page, "Nó N").click();
  const hover = async () => {
    const [, x1, y1, , x2, y2] = (await path.getAttribute("d"))!.split(" ");
    await drawing.hover({
      position: {
        x: (Number(x1) + Number(x2)) / 2,
        y: (Number(y1) + Number(y2)) / 2,
      },
    });
  };
  const indicator = drawing.locator(".snap-indicator");
  await hover();
  await expect(indicator).toHaveAttribute("data-snap-kind", "dxf");
  await expect(indicator).toHaveAttribute("data-snap-u", "3.23");

  await button(page, "Referência DXF").click();
  await ui
    .getByLabel("Referência no projeto")
    .selectOption(saved.dxfReferences[0].id);
  await ui.getByLabel("Capturar extremidades e pontos médios").uncheck();
  await apply.click();
  await hover();
  await expect(indicator).toHaveAttribute("data-snap-kind", "grid");
  expect((await draft(page)).nodes).toHaveLength(0);
});

test("preserva os resultados OOFEM ao aplicar, ocultar e desfazer a ocultação da referência", async ({
  page,
}) => {
  const executable = process.env.OOFEM_BIN;
  test.skip(
    !executable,
    "Requer OOFEM_BIN para resolver a viga de referência.",
  );
  const project = beamExample();
  await page.goto("/");
  await openProjectInBrowser(
    page,
    "viga.kstruct.json",
    serializeProject(project),
  );
  await analyzeInBrowser(page, project, executable!);
  const results = page.getByLabel("Visualização dos resultados");
  await results.selectOption("deformed");
  const drawing = page.getByRole("application", {
    name: "Área de lançamento XZ",
  });
  const shape = drawing.locator("polyline");
  const before = await shape.getAttribute("points");
  await button(page, "Modelo").click();
  await button(page, "Referência DXF").click();
  const ui = dialog(page);
  await ui
    .getByLabel("Arquivo DXF")
    .setInputFiles(fixture("referencia-mm.dxf"));
  const apply = ui.getByRole("button", { name: "Aplicar referência" });
  await apply.click();
  await expect(results).toHaveValue("deformed");
  await expect(shape).toHaveAttribute("points", before!);
  const id = (await draft(page)).dxfReferences[0].id;

  await button(page, "Referência DXF").click();
  await ui.getByLabel("Referência no projeto").selectOption(id);
  await ui.getByLabel("Mostrar referência").uncheck();
  await apply.click();
  await expect(drawing.locator(".dxf-overlay")).toHaveCount(0);
  await expect(shape).toHaveAttribute("points", before!);
  await button(page, "Desfazer").click();
  await expect(drawing.locator(".dxf-overlay")).toHaveCount(1);
  await expect(shape).toHaveAttribute("points", before!);
});
