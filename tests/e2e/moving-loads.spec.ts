import { expect, test, type Page } from "@playwright/test";
import { serializeProject } from "../../src/domain/model";
import { movingBeam } from "../fixtures/moving";
import { runDeck } from "../fixtures/solve-oofem";

async function openMoving(page: Page, exe?: string) {
  if (exe)
    await page.exposeFunction("solveMovingDeck", (deck: string) =>
      runDeck(deck, exe),
    );
  await page.addInitScript(
    ({ draft, solve }) => {
      type Invocation = {
        runId: string;
        runContext: Record<string, string>;
        response: { onmessage: (payload: unknown) => void };
        deck: string;
      };
      const w = window as unknown as {
        isTauri: boolean;
        solveMovingDeck: (deck: string) => Promise<string>;
        __TAURI_INTERNALS__: {
          transformCallback: () => number;
          invoke: (command: string, args: Invocation) => Promise<unknown>;
        };
      };
      w.isTauri = true;
      localStorage.setItem("kstruct.draft.v32", draft);
      let callbackId = 0;
      let pending: Invocation | null = null;
      const finish = (args: Invocation, output: string | null) => {
        args.response.onmessage({
          output,
          log: {
            summary: {
              ...args.runContext,
              status: output ? "completed" : "cancelled",
              message: output ? "OOFEM concluído." : "Execução cancelada.",
            },
            stdout: "",
            stderr: "",
          },
          historyError: null,
        });
      };
      w.__TAURI_INTERNALS__ = {
        transformCallback: () => ++callbackId,
        invoke: async (command, args) => {
          if (command === "start_oofem") {
            if (solve) finish(args, await w.solveMovingDeck(args.deck));
            else pending = args;
          } else if (
            command === "cancel_oofem" &&
            pending?.runContext.runId === args.runId
          ) {
            finish(pending, null);
            pending = null;
            return true;
          } else {
            throw new Error(`Mensagem de teste inesperada: ${command}`);
          }
        },
      };
    },
    { draft: serializeProject(movingBeam(Boolean(exe))), solve: Boolean(exe) },
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page
    .getByRole("button", { name: "Cargas móveis", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Cargas móveis" });
}

test("cancela a varredura pelo ID do cenário nativo", async ({ page }) => {
  const dialog = await openMoving(page);
  const run = dialog.getByRole("button", { name: "Calcular cargas móveis" });
  await run.click();
  await expect(dialog.getByRole("status")).toContainText("cenário 1 de");
  await dialog.getByRole("button", { name: "Cancelar varredura" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Varredura cancelada.");
  await expect(run).toBeEnabled();
});

test("consulta os 210 kN·m e mostra os eixos em uma rota com barra invertida", async ({
  page,
}) => {
  test.setTimeout(65000);
  const exe = process.env.OOFEM_BIN;
  test.skip(!exe, "Requer OOFEM_BIN");
  const dialog = await openMoving(page, exe);
  const original = await page.evaluate(() =>
    localStorage.getItem("kstruct.draft.v32"),
  );
  await dialog.getByRole("button", { name: "Adicionar barra à rota" }).click();
  await expect(dialog.getByRole("combobox", { name: "Sentido 2" })).toHaveValue(
    "j-i",
  );
  await dialog.getByLabel("Posição da seção x/L").fill("1");
  await dialog.getByLabel(/Passo de varredura/).fill("2,5");
  await dialog.getByRole("button", { name: "Calcular cargas móveis" }).click();
  await expect(
    dialog.getByRole("img", { name: "Gráfico da linha de influência" }),
  ).toBeVisible();
  const maximum = dialog
    .getByRole("table", { name: "Extremos do veículo" })
    .getByRole("row", { name: /^Máximo / });
  await expect(maximum.getByRole("cell").last()).toHaveText("210");
  const axles = dialog.getByRole("table", {
    name: "Posições simultâneas dos eixos",
  });
  await expect(axles.getByRole("row").nth(1)).toContainText("N3");
  await dialog.getByRole("button", { name: "Ver veículo no modelo" }).click();
  await expect(page.getByRole("img", { name: "Eixo 1 · 60 kN" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Eixo 2 · 40 kN" })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("kstruct.draft.v32")),
  ).toBe(original);
  await expect(page.getByLabel("Estado simultâneo do veículo")).toContainText(
    "primeiro eixo em 5 m",
  );
  await page.locator(".explorer").getByRole("button", { name: /^N1/ }).click();
  await page.getByLabel("Restringir ry").check();
  await expect(page.getByLabel("Estado simultâneo do veículo")).toHaveCount(0);
});
