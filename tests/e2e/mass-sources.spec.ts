import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page.getByRole("button", { name: "Fontes de massa" }).click();
});

test("cria, salva e reabre uma fonte nomeada com resumo por pavimento", async ({ page }) => {
  test.setTimeout(60000);
  const dialog = page.getByRole("dialog", { name: "Fontes de massa" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Nova fonte" }).click();
  await dialog.getByLabel("Nome da fonte").fill("Massa dinâmica");
  await dialog.getByLabel("Gravidade (m/s²)").fill("9.81");
  await dialog.getByRole("button", { name: "Nova fonte" }).click();
  await dialog.getByLabel("Nome da fonte").fill("Massa alternativa");
  await dialog.getByRole("button", { name: "Massa dinâmica", exact: true }).click();
  await expect(dialog.getByLabel("Gravidade (m/s²)")).toHaveValue("9.81");
  await expect(dialog.getByRole("heading", { name: "Resumo por pavimento" })).toBeVisible();
  await dialog.getByRole("button", { name: "Salvar fontes" }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page.getByRole("button", { name: "Fontes de massa" }).click();
  const reopened = page.getByRole("dialog", { name: "Fontes de massa" });
  await expect(reopened.getByRole("button", { name: "Massa dinâmica" })).toBeVisible();
  await expect(reopened.getByRole("button", { name: "Massa alternativa" })).toBeVisible();
  await expect(reopened.getByText(/Total: X 0 · Y 0 · Z 0 kg/)).toBeVisible();
});

test("cancelar uma fonte nova não altera o projeto", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Fontes de massa" });
  await dialog.getByRole("button", { name: "Nova fonte" }).click();
  await dialog.getByLabel("Nome da fonte").fill("Fonte descartada");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Fontes de massa" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Fonte descartada" })).toHaveCount(0);
});
