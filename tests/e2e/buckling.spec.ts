import { expect, test, type Page } from "@playwright/test";
import { serializeProject } from "../../src/domain/model";
import { eulerColumn } from "../fixtures/buckling";
import { runDeckWithLog } from "../fixtures/solve-oofem";

async function openBuckling(page: Page, executable?: string) {
  if (executable)
    await page.exposeFunction("solveBucklingDeck", (deck: string) =>
      runDeckWithLog(deck, executable),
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
        solveBucklingDeck: (
          deck: string,
        ) => Promise<{ output: string; log: string }>;
        __TAURI_INTERNALS__: {
          transformCallback: () => number;
          invoke: (command: string, args: Invocation) => Promise<unknown>;
        };
      };
      w.isTauri = true;
      localStorage.setItem("kstruct.draft.v32", draft);
      let callbackId = 0;
      let pending: Invocation | null = null;
      const finish = (
        args: Invocation,
        result: { output: string; log: string } | null,
      ) => {
        args.response.onmessage({
          output: result?.output ?? null,
          log: {
            summary: {
              ...args.runContext,
              status: result ? "completed" : "cancelled",
              message: result ? "OOFEM concluído." : "Execução cancelada.",
            },
            stdout: result?.log ?? "",
            stderr: "",
          },
          historyError: null,
        });
      };
      w.__TAURI_INTERNALS__ = {
        transformCallback: () => ++callbackId,
        invoke: async (command, args) => {
          if (
            command === "start_oofem" &&
            args.deck.includes("LinearStability")
          ) {
            if (solve) finish(args, await w.solveBucklingDeck(args.deck));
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
    { draft: serializeProject(eulerColumn()), solve: Boolean(executable) },
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page.getByRole("button", { name: "Flambagem", exact: true }).click();
  return page.getByRole("dialog", { name: "Flambagem linear" });
}

test("cancela a flambagem pelo ID da execução nativa", async ({ page }) => {
  const dialog = await openBuckling(page);
  const run = dialog.getByRole("button", { name: "Calcular flambagem" });
  await run.click();
  await expect(dialog.getByRole("status")).toContainText("autovalores");
  await dialog.getByRole("button", { name: "Cancelar flambagem" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Flambagem cancelada.");
  await expect(run).toBeEnabled();
  await expect(
    dialog.getByRole("table", { name: "Modos de flambagem" }),
  ).toHaveCount(0);
});

test("visualiza a forma real de Euler e invalida o modo quando mudam os apoios", async ({
  page,
}) => {
  const executable = process.env.OOFEM_BIN;
  test.skip(!executable, "Requer OOFEM_BIN");
  const dialog = await openBuckling(page, executable);
  await dialog.getByRole("button", { name: "Calcular flambagem" }).click();
  const table = dialog.getByRole("table", { name: "Modos de flambagem" });
  await expect(table).toContainText("17,5465383");
  await expect(table).toContainText("Z -1754,65383 kN");
  await dialog.getByRole("button", { name: "Ver modo 1", exact: true }).click();
  await expect(
    page.locator('polyline[aria-label="Forma de flambagem de Coluna"]'),
  ).toBeVisible();
  await expect(page.getByLabel("Forma de flambagem ativa")).toContainText(
    "amplitude gráfica",
  );
  await page
    .locator(".explorer")
    .getByRole("button", { name: /^Topo/ })
    .click();
  await page.getByLabel("Restringir ux").uncheck();
  await expect(page.getByLabel("Forma de flambagem ativa")).toHaveCount(0);
  await page.getByRole("button", { name: "Flambagem", exact: true }).click();
  await expect(
    dialog.getByRole("table", { name: "Modos de flambagem" }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Calcular flambagem" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    /apoios insuficientes/i,
  );
});
