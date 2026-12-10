import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { parseProject, serializeProject } from "../../src/domain/model";
import { openProjectInBrowser } from "../fixtures/open-project";
import { oscillator, shearFrame } from "../fixtures/modal";
import { runDeckWithLog } from "../fixtures/solve-oofem";

type BrowserWithModal = Window & {
  completeModal?: () => Promise<void>;
  isTauri: boolean;
};

async function nativeModal(page: Page, frame = false, recover = false) {
  const fixture = await readFile(
    new URL("../fixtures/modal-oofem.txt", import.meta.url),
    "utf8",
  );
  await page.exposeFunction("runModalFixture", (deck: string) => {
    if (recover && deck.includes("recuperacao de resposta modal")) {
      expect(deck).toContain("StaticStructural");
      expect(deck).toContain("NodalLoad ");
      return runDeckWithLog(deck, process.env.OOFEM_BIN!);
    }
    expect(deck).toMatch(/EigenValueDynamic nroot [12]/);
    if (frame) expect(deck).toContain("Beam3d ");
    else
      expect(deck).toMatch(
        /LumpedMass \d+ nodes 1 1 crossSect 1 dofs 2 1 3 components 2 1000 0/,
      );
    return process.env.OOFEM_BIN
      ? runDeckWithLog(deck, process.env.OOFEM_BIN)
      : {
          output: fixture,
          stdout:
            "SubspaceIteration :: solveYourselfAt: Convergence reached for RTOL=0.000000000100000",
        };
  });
  await page.addInitScript(() => {
    let callbacks = 0;
    let pending: ((cancelled: boolean) => Promise<void>) | null = null;
    let activeId = "";
    const w = window as unknown as BrowserWithModal & {
      runModalFixture: (
        deck: string,
      ) => Promise<{ output: string; stdout: string }>;
    };
    Object.assign(w, {
      isTauri: true,
      completeModal: async () => {
        await pending?.(false);
      },
      __TAURI_INTERNALS__: {
        transformCallback: () => ++callbacks,
        invoke: async (
          command: string,
          args: {
            deck: string;
            runId: string;
            runContext: Record<string, string>;
            response: { onmessage: (value: unknown) => void };
          },
        ) => {
          if (command === "start_oofem") {
            activeId = args.runContext.runId;
            pending = async (cancelled) => {
              pending = null;
              const solved = cancelled
                ? { output: null, stdout: "" }
                : await w.runModalFixture(args.deck);
              args.response.onmessage({
                output: solved.output,
                historyError: null,
                log: {
                  summary: {
                    ...args.runContext,
                    startedAt: Date.now(),
                    durationMs: 1,
                    status: cancelled ? "cancelled" : "completed",
                    message: "OOFEM concluído.",
                  },
                  stdout: solved.stdout,
                  stderr: "",
                  logTruncated: false,
                },
              });
            };
            return;
          }
          if (command === "cancel_oofem" && args.runId === activeId) {
            await pending?.(true);
            return true;
          }
          throw new Error(`Comando IPC inesperado: ${command}`);
        },
      },
    });
  });
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Análise modal" });

async function openModal(page: Page) {
  await button(page, "Análise").click();
  await button(page, "Análise modal").click();
  await expect(dialog(page)).toBeVisible();
}

test("salva, reabre e aplica o amortecimento modal com revisão rastreada", async ({
  page,
}) => {
  test.slow();
  await nativeModal(page);
  await page.goto("/");
  await openProjectInBrowser(
    page,
    "oscilador.kstruct.json",
    serializeProject(oscillator()),
  );
  await openModal(page);
  const ui = dialog(page);
  const section = ui.locator(".modal-damping");
  await section.locator("summary").click();
  await section
    .getByLabel("Definição de amortecimento")
    .selectOption("rayleigh");
  const frequency = (index: number, unit: string) =>
    section.getByLabel(`Frequência do ponto ${index} (${unit})`);
  await frequency(1, "rad/s").fill("0");
  await section.getByLabel("ζ do ponto 1 (%)").fill("5");
  await section.getByLabel("ζ do ponto 2 (%)").fill("5");
  await frequency(2, "rad/s").fill("16");
  await expect(section.getByRole("alert")).toContainText("maiores que zero");
  await frequency(1, "rad/s").fill("16");
  await expect(section.getByRole("alert")).toContainText("coincidentes");
  await frequency(1, "rad/s").fill("4");
  const coefficients = section.getByText(/α = 0,32 s⁻¹ · β = 0,005 s/);
  await expect(coefficients).toBeVisible();
  await expect(
    section.getByRole("img", { name: /Curva de Rayleigh/ }),
  ).toBeVisible();
  await section.getByLabel("Unidade de frequência").selectOption("Hz");
  await frequency(1, "Hz").fill("0,6366197723675814");
  await frequency(2, "Hz").fill("2,5464790894703255");
  await expect(coefficients).toBeVisible();
  const saveDamping = button(page, "Salvar amortecimento");
  const apply = button(page, "Aplicar aos modos calculados");
  await saveDamping.click();
  await expect(apply).toBeDisabled();

  await button(page, "Calcular modos").click();
  await page.evaluate(async () =>
    (window as unknown as BrowserWithModal).completeModal?.(),
  );
  await expect(
    section.getByRole("table", { name: "Amortecimento nos modos calculados" }),
  ).toContainText("Calibrado");
  await apply.click();
  const rayleighRevision = await section
    .getByRole("status")
    .getAttribute("title");
  expect(rayleighRevision).toBeTruthy();
  await expect(section.getByRole("status")).toContainText(
    "Amortecimento aplicado · Rayleigh",
  );

  await section.getByLabel("Definição de amortecimento").selectOption("direct");
  await expect(section.getByRole("alert")).toContainText(
    "modos solicitados: 1",
  );
  await section.getByLabel("ζ do modo 1 (%)").fill("0");
  await saveDamping.click();
  await expect(section.getByRole("status")).toContainText(
    "Amortecimento aplicado desatualizado",
  );
  await expect(section.getByRole("status")).toHaveAttribute(
    "title",
    rayleighRevision!,
  );
  await apply.click();
  await expect(section.getByRole("status")).toContainText(
    "Amortecimento aplicado · Por modo",
  );
  const directRevision = await section
    .getByRole("status")
    .getAttribute("title");
  expect(directRevision).not.toBe(rayleighRevision);

  await button(page, "Fechar análise modal").click();
  await page.evaluate(() => {
    (window as unknown as BrowserWithModal).isTauri = false;
  });
  const download = page.waitForEvent("download");
  await button(page, "Salvar projeto").click();
  const data = await readFile((await (await download).path())!, "utf8");
  expect(parseProject(data).modalCases?.[0].damping).toEqual({
    kind: "direct",
    revision: directRevision,
    ratios: [0],
  });
  await openProjectInBrowser(page, "reaberto.kstruct.json", data);
  await openModal(page);
  await expect(section.getByLabel("Definição de amortecimento")).toHaveValue(
    "direct",
  );
  await expect(section.getByLabel("ζ do modo 1 (%)")).toHaveValue("0");
  await expect(section.getByRole("status")).toHaveCount(0);
  await expect(apply).toBeDisabled();
});

test("cadastra, calcula e reabre o caso modal com a fonte e a forma rastreadas", async ({
  page,
}) => {
  await nativeModal(page);
  await page.goto("/");
  const project = oscillator();
  delete project.modalCases;
  await openProjectInBrowser(
    page,
    "oscilador.kstruct.json",
    serializeProject(project),
  );
  await openModal(page);
  const ui = dialog(page);
  await ui.getByLabel("Nome do caso modal").fill("Vibração livre");
  await expect(ui.getByText(/1000 kg em X/)).toBeVisible();
  await button(page, "Salvar caso modal").click();
  await button(page, "Calcular modos").click();
  await expect(button(page, "Cancelar análise modal")).toBeEnabled();
  await page.evaluate(async () =>
    (window as unknown as BrowserWithModal).completeModal?.(),
  );
  await expect(ui.getByRole("status")).toHaveText("Análise modal concluída.");
  const results = ui.getByRole("region", { name: "Resultados modais" });
  await expect(results).toContainText("1 de 3 modos");
  await expect(results).toContainText("Massas de referência (MASSA)");
  await expect(results).toContainText("1,0065842");
  await expect(results).toContainText("0,99345883");
  await expect(
    results.getByRole("img", { name: "Forma modal 1 no plano XZ" }),
  ).toBeVisible();
  await expect(results).toContainText("Cobertura em X · 100%");
  const direction = results.getByRole("combobox", {
    name: "Direção de excitação",
  });
  await direction.selectOption("z");
  await expect(results).toContainText(
    "Massa ativa nula em Z. A cobertura é indefinida.",
  );
  await direction.selectOption("x");
  await results.getByText("Componentes normalizadas por nó físico").click();
  await expect(
    results.getByRole("row").filter({ hasText: "(M1)" }),
  ).toContainText("1");
  await button(page, "Fechar análise modal").click();

  await page.evaluate(() => {
    (window as unknown as BrowserWithModal).isTauri = false;
  });
  const download = page.waitForEvent("download");
  await button(page, "Salvar projeto").click();
  const contents = await readFile((await (await download).path())!, "utf8");
  expect(parseProject(contents).modalCases).toMatchObject([
    { name: "Vibração livre", massSourceId: "MASSA", modes: 3 },
  ]);
  await openProjectInBrowser(page, "outro-diretorio.kstruct.json", contents);
  await button(page, "Análise modal").click();
  await expect(ui.getByLabel("Nome do caso modal")).toHaveValue(
    "Vibração livre",
  );
  await expect(ui.getByLabel("Modos solicitados")).toHaveValue("3");
  await expect(
    ui.getByRole("region", { name: "Resultados modais" }),
  ).toHaveCount(0);
});

test("cancela pelo runner e descarta uma resposta após editar a fonte de massa", async ({
  page,
}) => {
  await nativeModal(page);
  await page.goto("/");
  const project = oscillator();
  await openProjectInBrowser(
    page,
    "oscilador.kstruct.json",
    serializeProject(project),
  );
  await openModal(page);
  const ui = dialog(page);
  const calculate = button(page, "Calcular modos");
  const cancel = button(page, "Cancelar análise modal");
  await calculate.click();
  await cancel.click();
  await expect(ui.getByRole("status")).toHaveText("Análise modal cancelada.");
  await expect(
    ui.getByRole("region", { name: "Resultados modais" }),
  ).toHaveCount(0);

  await calculate.click();
  await expect(cancel).toBeEnabled();
  await button(page, "Fechar análise modal").click();
  await button(page, "Fontes de massa").click();
  const source = page.getByRole("dialog", { name: "Fontes de massa" });
  await source.getByLabel("Massa X").fill("4000");
  await button(page, "Salvar fontes").click();
  await expect(source).toHaveCount(0);
  await page.evaluate(async () =>
    (window as unknown as BrowserWithModal).completeModal?.(),
  );
  await button(page, "Análise modal").click();
  await expect(ui.getByRole("status")).toContainText(
    "Resultado modal descartado",
  );
  await expect(ui.getByText(/4000 kg em X/)).toBeVisible();
  await expect(
    ui.getByRole("region", { name: "Resultados modais" }),
  ).toHaveCount(0);
});

test("anima o modo selecionado em perspectiva e aponta déficit de cobertura", async ({
  page,
}) => {
  test.skip(
    !process.env.OOFEM_BIN,
    "Configure OOFEM_BIN para o pórtico modal real.",
  );
  await nativeModal(page, true);
  await page.goto("/");
  const project = shearFrame();
  project.mode = "spatial";
  for (const node of project.nodes)
    node.restraints.uy = node.restraints.rx = node.restraints.rz = true;
  await openProjectInBrowser(
    page,
    "portico.kstruct.json",
    serializeProject(project),
  );
  await openModal(page);
  const ui = dialog(page);
  const result = ui.getByRole("region", { name: "Resultados modais" });
  const calculate = button(page, "Calcular modos");
  const run = async () => {
    await calculate.click();
    await expect(button(page, "Cancelar análise modal")).toBeEnabled();
    await page.evaluate(async () =>
      (window as unknown as BrowserWithModal).completeModal?.(),
    );
    await expect(ui.getByRole("status")).toHaveText("Análise modal concluída.");
  };
  await run();
  const mode = button(page, "Modo 2");
  await mode.click();
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  const projection = result.getByRole("combobox", { name: "Vista da forma" });
  await projection.selectOption("XY");
  await expect(
    result.getByRole("img", { name: "Forma modal 2 no plano XY" }),
  ).toBeVisible();
  await projection.selectOption("3D");
  const shape = result.getByRole("img", {
    name: "Forma modal 2 em perspectiva",
  });
  const lens = result.getByRole("slider", { name: "Azimute" });
  await lens.press("ArrowRight");
  const cameraBefore = await lens.inputValue();
  const moving = shape.locator(".modal-shape-displacement circle").last();
  const position = await moving.getAttribute("cx");
  await expect.poll(() => moving.getAttribute("cx")).not.toBe(position);
  await button(page, "Pausar animação").click();
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await expect(projection).toHaveValue("3D");
  await expect(lens).toHaveValue(cameraBefore);
  const paused = await moving.getAttribute("cx");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(moving).toHaveAttribute("cx", paused!);
  const reference = shape.locator("path.modal-shape-reference");
  const x = await reference.getAttribute("d");
  await result.getByRole("slider", { name: "Ampliação gráfica" }).press("End");
  await expect.poll(() => moving.getAttribute("cx")).not.toBe(paused);
  await expect(reference).toHaveAttribute("d", x!);

  await ui.getByLabel("Modos solicitados").fill("1");
  await button(page, "Salvar caso modal").click();
  await expect(result).toHaveCount(0);
  await run();
  const deficit = result.getByRole("alert");
  await expect(deficit).toContainText("Cobertura insuficiente");
  await result
    .getByRole("spinbutton", { name: "Cobertura desejada (%)" })
    .fill("94");
  await expect(deficit).toHaveCount(0);
});

test("calcula e exporta máximos espectrais separados dos resultados simultâneos", async ({
  page,
}) => {
  test.skip(
    !process.env.OOFEM_BIN,
    "Configure OOFEM_BIN para recuperar as respostas modais.",
  );
  test.slow();
  await nativeModal(page, false, true);
  await page.goto("/");
  const project = oscillator();
  project.responseSpectra = [
    {
      id: "R",
      name: "Patamar elástico",
      source: "Referência de 2 m/s²",
      ordinateKind: "pseudo-acceleration",
      ordinateUnit: "m/s²",
      dampingRatio: 0.05,
      scaleFactor: 1,
      gravity: 9.80665,
      points: [
        { period: 0, ordinate: 2 },
        { period: 2, ordinate: 2 },
      ],
    },
  ];
  await openProjectInBrowser(
    page,
    "espectral.kstruct.json",
    serializeProject(project),
  );
  await button(page, "Análise").click();
  await button(page, "Resposta espectral").click();
  const ui = page.getByRole("dialog", { name: "Resposta espectral" });
  await expect(
    ui.getByRole("img", { name: /Curva de pseudoaceleração espectral/ }),
  ).toBeVisible();
  await ui.getByLabel("Combinação modal").selectOption("CQC");
  await button(page, "Salvar caso espectral").click();
  await button(page, "Calcular modos do caso").click();
  await expect(button(page, "Cancelar execução espectral")).toBeEnabled();
  await page.evaluate(async () =>
    (window as unknown as BrowserWithModal).completeModal?.(),
  );
  await expect(ui.getByRole("checkbox", { name: "Modo 1" })).toBeChecked();
  await button(page, "Calcular resposta espectral").click();
  await expect(button(page, "Cancelar execução espectral")).toBeEnabled();
  await page.evaluate(async () =>
    (window as unknown as BrowserWithModal).completeModal?.(),
  );
  await expect(ui.getByRole("status")).toHaveText(
    "Resposta espectral concluída.",
  );
  const results = ui.getByRole("region", { name: "Resultados espectrais" });
  await expect(results).toContainText("CQC · excitação X");
  await expect(results).toContainText("cobertura dos modos usados 100%");
  await expect(results).toContainText("podem ocorrer em instantes distintos");
  await expect(
    results.getByRole("table", { name: "Deslocamentos máximos globais" }),
  ).toContainText("50");
  await results.getByLabel("Grandeza espectral").selectOption("reactions");
  await expect(
    results
      .getByRole("table", { name: "Reações máximas globais" })
      .getByRole("cell", { name: "2", exact: true }),
  ).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as BrowserWithModal).isTauri = false;
  });
  const exported = page.waitForEvent("download");
  await button(page, "Exportar resposta espectral (CSV em SI)").click();
  const file = await exported;
  expect(file.suggestedFilename()).toBe("kstruct-resposta-espectral.csv");
  const csv = await readFile((await file.path())!, "utf8");
  expect(csv).toContain('"resposta_espectral";"Espectral 1";"CQC";"X"');
  expect(csv).toContain('"amortecimento_modal";1;"";"";"ζ";5;"%"');
  const force = csv.match(/"reacao";"M1";"";"";"FX";([^;]+);"N"/)?.[1];
  expect(Number(force)).toBeCloseTo(2000, 6);
  expect(csv).toContain("sem simultaneidade");

  await button(page, "Fechar resposta espectral").click();
  const downloaded = page.waitForEvent("download");
  await button(page, "Salvar projeto").click();
  const data = await readFile((await (await downloaded).path())!, "utf8");
  expect(parseProject(data).spectrumCases?.[0]).toMatchObject({
    method: "CQC",
    direction: "x",
    spectrumId: "R",
  });
  await openProjectInBrowser(page, "espectral-reaberto.kstruct.json", data);
  await button(page, "Resposta espectral").click();
  await expect(ui.getByLabel("Combinação modal")).toHaveValue("CQC");
  await expect(results).toHaveCount(0);
});
