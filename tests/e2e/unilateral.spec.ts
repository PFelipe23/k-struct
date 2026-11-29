import { expect, test, type Page } from "@playwright/test";
import { serializeProject } from "../../src/domain/model";
import { runDeck } from "../fixtures/solve-oofem";
import { unilateralExample } from "../fixtures/unilateral";

async function openUnilateral(page: Page, executable?: string) {
  if (executable)
    await page.exposeFunction("solveUnilateralDeck", (deck: string) =>
      runDeck(deck, executable),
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
        solveUnilateralDeck: (deck: string) => Promise<string>;
        __TAURI_INTERNALS__: {
          transformCallback: () => number;
          invoke: (command: string, args: Invocation) => Promise<unknown>;
        };
      };
      w.isTauri = true;
      localStorage.setItem("kstruct.draft.v33", draft);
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
            if (solve) finish(args, await w.solveUnilateralDeck(args.deck));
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
    {
      draft: serializeProject(unilateralExample()),
      solve: Boolean(executable),
    },
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Análise", exact: true }).click();
  await page
    .getByRole("button", { name: "Vínculos unilaterais", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Vínculos unilaterais" });
}

test("cancela a trajetória pelo ID da chamada nativa", async ({ page }) => {
  const dialog = await openUnilateral(page);
  await dialog.getByRole("button", { name: "Calcular trajetória" }).click();
  await expect(dialog.getByRole("status")).toContainText("Passo 1");
  await dialog.getByRole("button", { name: "Cancelar trajetória" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Passo 1");
  await expect(dialog.getByRole("alert")).toContainText("Trajetória cancelada");
  await expect(
    dialog.getByRole("button", { name: "Calcular trajetória" }),
  ).toBeEnabled();
});

test("consulta fechamento e reabertura reais e invalida após editar a folga", async ({
  page,
}) => {
  const executable = process.env.OOFEM_BIN;
  test.skip(!executable, "Requer OOFEM_BIN");
  const dialog = await openUnilateral(page, executable);
  await dialog.getByRole("button", { name: "Calcular trajetória" }).click();
  const table = dialog.getByRole("table", { name: "Estado dos vínculos" });
  await expect(table).toContainText("Fechado");
  await expect(table).toContainText("X 6");
  await dialog
    .getByText("Reações dos vínculos bilaterais", { exact: true })
    .click();
  await expect(
    dialog.getByRole("table", { name: "Reações bilaterais" }),
  ).toContainText("X 4");
  await dialog
    .getByRole("combobox", { name: "Passo exibido" })
    .selectOption("3");
  await expect(table).toContainText("Aberto");
  await dialog.getByRole("button", { name: "Ver passo no modelo" }).click();
  await expect(
    page.getByLabel(/Batente · Aberto · 0 kN · folga 1 mm/).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ver tabela da trajetória" }).click();
  await dialog.getByLabel(/Folga inicial/).fill("3");
  await dialog.getByRole("button", { name: "Aplicar vínculo" }).click();
  await expect(table).toHaveCount(0);
  await expect(page.getByLabel("Passo unilateral no modelo")).toHaveCount(0);
});
