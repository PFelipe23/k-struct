import { expect, test } from "@playwright/test";
import { parseProject } from "../../src/domain/model";

test("cadastra, importa, consulta, cancela e reabre espectros", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page.getByRole("button", { name: "Cargas e casos" }).click();
  const editor = page.getByRole("dialog", { name: "Padrões, casos, combinações e envelopes" });
  await editor.getByRole("button", { name: "Espectros" }).click();
  await editor.getByRole("button", { name: "Novo espectro" }).click();
  await editor.getByLabel("Nome do espectro").fill("NBR · solo");
  await editor.getByLabel("Origem do espectro").fill("Tabela de referência");
  await editor.getByLabel("Fator de escala do espectro").fill("1.5");
  await editor.getByLabel("Tabela CSV ou TSV do espectro").fill("T;Sa\n0,20;0,50\n0,40;0,30");
  await editor.getByLabel("Separador da importação").selectOption(";");
  await editor.getByLabel("Separador decimal da importação").selectOption(",");
  await editor.getByLabel("Cabeçalho da importação").selectOption("header");
  await editor.getByRole("button", { name: "Validar prévia" }).click();
  await expect(editor.getByRole("status").filter({ hasText: "Prévia válida" })).toBeVisible();
  await editor.getByRole("button", { name: "Aplicar prévia" }).click();
  await editor.getByLabel("Período para consulta").fill("0.3");
  await expect(editor.getByRole("status").filter({ hasText: "5,88399 m/s²" })).toBeVisible();

  await editor.getByRole("button", { name: "Aplicar definições" }).click();
  await expect(editor).not.toBeVisible();
  await page.getByRole("button", { name: "Desfazer" }).click();
  await page.getByRole("button", { name: "Refazer" }).click();

  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Salvar projeto" }).click();
  const file = await downloaded;
  const path = await file.path();
  expect(path).toBeTruthy();
  const { readFile } = await import("node:fs/promises");
  const saved = parseProject(await readFile(path!, "utf8"));
  expect(saved.responseSpectra).toHaveLength(1);
  expect(saved.responseSpectra[0].points).toEqual([
    { period: 0.2, ordinate: 0.5 }, { period: 0.4, ordinate: 0.3 },
  ]);
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "saved.kstruct.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
  await page.getByRole("button", { name: "Cargas e casos" }).click();
  await page.getByRole("button", { name: "Espectros" }).click();
  await expect(page.getByLabel("Espectro para editar")).toHaveValue(saved.responseSpectra[0].id);
  await page.getByRole("button", { name: "Novo espectro" }).click();
  await page.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Cargas e casos" }).click();
  await page.getByRole("button", { name: "Espectros" }).click();
  await expect(page.getByLabel("Espectro para editar").locator("option")).toHaveCount(1);
  expect(errors).toEqual([]);
});
