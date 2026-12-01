import { expect, test, type Page } from "@playwright/test";

type Probe = {
  calls: string[];
  status: "available" | "offline" | "current";
  savePath: string | null;
  saveFails: boolean;
  holdExport: boolean;
  holdDownload?: boolean;
  clearDownload?: () => void;
  finishExport?: () => void;
};
type TestWindow = Window & { updateProbe: Probe };

async function installBridge(
  page: Page,
  status: Probe["status"] = "available",
) {
  await page.addInitScript((initial) => {
    let revision = 0;
    let callbackId = 0;
    let phase = "idle";
    const probe: Probe = {
      calls: [],
      status: initial,
      savePath: null,
      saveFails: false,
      holdExport: false,
    };
    const snapshot = () => ({
      revision: ++revision,
      currentVersion: "0.3.0",
      mode: "nsis",
      status: probe.status,
      message:
        probe.status === "offline"
          ? "Não foi possível consultar o catálogo."
          : probe.status === "current"
            ? "A versão em execução está atualizada no canal estável."
            : "Instalação NSIS por usuário.",
      offer:
        probe.status === "available"
          ? {
              version: "0.4.0",
              notes: "Correções <b>no editor</b>.",
              size: 100,
              kind: "nsis",
            }
          : null,
      phase,
      received: 100,
      total: 100,
      receipt: null,
    });
    if (!sessionStorage.getItem("updates-started")) {
      localStorage.setItem(
        "kstruct.oofem.path",
        "C:/Engenharia/OOFEM/oofem.exe",
      );
      sessionStorage.setItem("updates-started", "true");
    }
    Object.assign(window, {
      isTauri: true,
      updateProbe: probe,
      __TAURI_INTERNALS__: {
        transformCallback: () => ++callbackId,
        invoke: async (
          command: string,
          args?: {
            manual?: boolean;
            version?: string;
            options?: { title?: string };
          },
        ) => {
          probe.calls.push(
            command === "updates_check"
              ? `${command}:${args?.manual ? "manual" : "start"}`
              : command,
          );
          switch (command) {
            case "updates_check":
            case "updates_snapshot":
              return snapshot();
            case "updates_prepare":
              if (args?.version !== "0.4.0")
                throw new Error("Versão incorreta");
              if (probe.holdDownload) {
                phase = "downloading";
                await new Promise<void>((_, reject) => {
                  probe.clearDownload = () =>
                    reject(new Error("Download cancelado"));
                });
              }
              phase = "ready";
              return snapshot();
            case "updates_cancel":
              phase = "cancelled";
              probe.clearDownload?.();
              return snapshot();
            case "updates_arm":
              phase = "armed";
              return snapshot();
            case "updates_finish":
              phase = "handoff";
              return;
            case "plugin:dialog|save":
              return probe.savePath;
            case "plugin:fs|write_text_file":
              if (probe.saveFails) throw new Error("Disco cheio");
              if (probe.holdExport) {
                await new Promise<void>((resolve) => {
                  probe.finishExport = resolve;
                });
              }
              return;
            case "start_oofem":
              // Pending native run until the end of this browser test.
              return;
            default:
              throw new Error(`IPC inesperado: ${command}`);
          }
        },
      },
    });
  }, status);
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const modal = (page: Page) =>
  page.getByRole("dialog", { name: "Atualizações do KStruct" });
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as TestWindow).updateProbe.calls);

test("consulta ao iniciar, adia sem transferir e mantém a oferta acessível", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  const offer = page.getByRole("complementary", {
    name: "Atualização disponível",
  });
  await expect(offer).toContainText("KStruct 0.4.0");
  await expect(offer).toContainText("Em execução 0.3.0");
  await button(page, "Agora não").click();
  await expect(offer).toHaveCount(0);
  expect(await calls(page)).toEqual(["updates_check:start"]);
  await button(page, "Verificar atualizações").click();
  await expect(modal(page)).toContainText("Correções <b>no editor</b>.");
  await expect(modal(page).locator("b")).toHaveCount(0);
  await expect(button(page, "Baixar atualização")).toBeEnabled();
  expect(await calls(page)).toEqual(["updates_check:start"]);
  await page.reload();
  await expect(offer).toContainText("KStruct 0.4.0");
  expect(await calls(page)).toEqual(["updates_check:start"]);
});

test("offline mantém o editor disponível e permite nova consulta manual", async ({
  page,
}) => {
  await installBridge(page, "offline");
  await page.goto("/");
  const trigger = button(page, "Verificar atualizações");
  await expect(trigger).toHaveText("Atualizações não verificadas");
  await page
    .getByRole("textbox", { name: "Nome do projeto" })
    .fill("Edição offline");
  await trigger.click();
  await expect(modal(page).getByRole("alert")).toContainText(
    "Não foi possível consultar",
  );
  await expect(button(page, "Baixar atualização")).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as TestWindow).updateProbe.status = "current";
  });
  await button(page, "Verificar novamente").click();
  await expect(modal(page)).toContainText(
    "A versão em execução está atualizada",
  );
  expect(
    (await calls(page)).filter((call) => call === "updates_check:start"),
  ).toHaveLength(1);
});

test("só entrega o reinício depois de salvar e preservar o projeto e o caminho do OOFEM", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Nome do projeto" })
    .fill("Viga guardada");
  await button(page, "Atualizar agora").click();
  await button(page, "Baixar atualização").click();
  const restart = button(page, "Salvar, instalar e reiniciar");
  await restart.click();
  await expect(modal(page).getByRole("alert")).toContainText(
    "Salvamento cancelado",
  );
  expect(await calls(page)).not.toContain("updates_arm");
  await page.evaluate(() => {
    const probe = (window as unknown as TestWindow).updateProbe;
    probe.savePath = "C:/projetos/Viga.kstruct.json";
    probe.saveFails = true;
  });
  await restart.click();
  await expect(modal(page).getByRole("alert")).toContainText("Disco cheio");
  expect(await calls(page)).not.toContain("updates_finish");
  await page.evaluate(() => {
    (window as unknown as TestWindow).updateProbe.saveFails = false;
  });
  await restart.click();
  await expect.poll(() => calls(page)).toContain("updates_finish");
  expect((await calls(page)).slice(-4)).toEqual([
    "plugin:dialog|save",
    "plugin:fs|write_text_file",
    "updates_arm",
    "updates_finish",
  ]);
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Nome do projeto" }),
  ).toHaveValue("Viga guardada");
  await button(page, "Configurar OOFEM").click();
  await expect(
    page.getByRole("textbox", { name: "Caminho do OOFEM" }),
  ).toHaveValue("C:/Engenharia/OOFEM/oofem.exe");
});

test("bloqueia o reinício durante exportação e análise", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: /Viga de referência/ }).click();
  await expect(button(page, "Atualizar agora")).toBeVisible();
  await page.evaluate(() => {
    const probe = (window as unknown as TestWindow).updateProbe;
    probe.savePath = "C:/projetos/analise.in";
    probe.holdExport = true;
  });
  await button(page, "Análise").click();
  await button(page, "Entrada OOFEM").click();
  await expect.poll(() => calls(page)).toContain("plugin:fs|write_text_file");
  await button(page, "Atualizar agora").click();
  await button(page, "Baixar atualização").click();
  await button(page, "Instalar e reiniciar").click();
  await expect(modal(page).getByRole("alert")).toContainText(
    "gravação em andamento",
  );
  expect(await calls(page)).not.toContain("updates_arm");
  await page.evaluate(() =>
    (window as unknown as TestWindow).updateProbe.finishExport!(),
  );
  await button(page, "Agora não").click();
  await button(page, "Analisar").click();
  await expect.poll(() => calls(page)).toContain("start_oofem");
  await button(page, "Verificar atualizações").click();
  await expect(button(page, "Instalar e reiniciar")).toBeDisabled();
  expect(await calls(page)).not.toContain("updates_finish");
});

test("cancela a transferência sem preparar a instalação", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await button(page, "Atualizar agora").click();
  await page.evaluate(() => {
    (window as unknown as TestWindow).updateProbe.holdDownload = true;
  });
  await button(page, "Baixar atualização").click();
  await expect(modal(page).getByRole("progressbar")).toBeVisible();
  await button(page, "Cancelar download").click();
  await expect(button(page, "Baixar atualização")).toBeEnabled();
  expect(await calls(page)).toContain("updates_cancel");
  expect(await calls(page)).not.toContain("updates_arm");
  expect(await calls(page)).not.toContain("updates_finish");
});
