import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine } from "lucide-react";

type Snapshot = {
  revision: number;
  currentVersion: string;
  mode: "managed" | "appimage" | "nsis" | "system" | "development";
  status:
    | "idle"
    | "checking"
    | "available"
    | "current"
    | "error"
    | "offline"
    | "unsupported";
  message: string;
  offer: { version: string; notes: string; size: number; kind: string } | null;
  phase:
    | "idle"
    | "downloading"
    | "verifying"
    | "ready"
    | "armed"
    | "handoff"
    | "cancelled"
    | "failed";
  received: number;
  total: number;
  receipt: string | null;
};

export default function DesktopUpdates({
  dirty,
  running,
  protectRestart,
}: {
  dirty: boolean;
  running: boolean;
  protectRestart: () => Promise<() => void>;
}) {
  const [state, setState] = useState<Snapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState("");
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [working, setWorking] = useState<"download" | "install" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const checkPending = useRef(false);
  const operation = useRef(false);
  const downloadCancelled = useRef(false);
  const update = (snapshot: Snapshot) => {
    setState((previous) =>
      !previous || snapshot.revision >= previous.revision ? snapshot : previous,
    );
  };

  async function check(manual: boolean) {
    if (checkPending.current || operation.current) return;
    checkPending.current = true;
    setChecking(true);
    setError("");
    try {
      update(await invoke<Snapshot>("updates_check", { manual }));
    } catch (err) {
      setError(String(err));
    } finally {
      checkPending.current = false;
      setChecking(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void check(false), 500);
    return () => window.clearTimeout(timer);
  }, []);

  useLayoutEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  useEffect(() => {
    if (working !== "download") return;
    const timer = window.setInterval(() => {
      void invoke<Snapshot>("updates_snapshot")
        .then(update)
        .catch(() => {});
    }, 350);
    return () => window.clearInterval(timer);
  }, [working]);

  const offer = state?.offer;
  const ready = state?.phase === "ready" || state?.phase === "armed";
  const installable =
    state?.mode === "appimage" ||
    state?.mode === "nsis" ||
    state?.mode === "managed";

  function dismiss() {
    if (offer) setDismissedVersion(offer.version);
    setNoticeDismissed(true);
    setOpen(false);
  }

  async function download() {
    if (!offer || operation.current || !installable) return;
    operation.current = true;
    downloadCancelled.current = false;
    setWorking("download");
    setError("");
    try {
      update(
        await invoke<Snapshot>("updates_prepare", { version: offer.version }),
      );
    } catch (err) {
      if (!downloadCancelled.current) setError(String(err));
    } finally {
      operation.current = false;
      setWorking(null);
      setCancelling(false);
    }
  }

  async function cancelDownload() {
    setCancelling(true);
    downloadCancelled.current = true;
    try {
      update(await invoke<Snapshot>("updates_cancel"));
    } catch (err) {
      downloadCancelled.current = false;
      setError(String(err));
      setCancelling(false);
    }
  }

  async function install() {
    if (!offer || !ready || operation.current || running) return;
    operation.current = true;
    setWorking("install");
    setError("");
    try {
      const verifyReady = await protectRestart();
      if (state.phase === "ready")
        update(
          await invoke<Snapshot>("updates_arm", { version: offer.version }),
        );
      verifyReady();
      await invoke("updates_finish", { version: offer.version });
      // The native process exits only after the helper acknowledges handoff.
    } catch (err) {
      setError(String(err));
      operation.current = false;
      setWorking(null);
    }
  }

  function openUpdates() {
    setOpen(true);
    if (!offer && !checking) void check(true);
  }

  const errorStatus =
    state && ["offline", "error", "unsupported"].includes(state.status);
  return (
    <>
      <button
        type="button"
        className="desktop-updates-trigger"
        aria-label="Verificar atualizações"
        title="Verificar atualizações"
        onClick={openUpdates}
      >
        <ArrowDownToLine size={14} />
        {offer
          ? "Atualização disponível"
          : errorStatus || error
            ? "Atualizações não verificadas"
            : "Atualizações"}
      </button>
      {!open && offer && dismissedVersion !== offer.version && (
        <aside
          className="desktop-update-offer"
          aria-label="Atualização disponível"
        >
          <div>
            <strong>KStruct {offer.version} disponível</strong>
            <p>
              Em execução {state.currentVersion} ·{" "}
              {offer.kind === "nsis" ? "Windows NSIS" : "Linux AppImage"}
            </p>
          </div>
          <button type="button" className="primary" onClick={openUpdates}>
            {installable ? "Atualizar agora" : "Ver detalhes"}
          </button>
          <button type="button" onClick={dismiss}>
            Agora não
          </button>
        </aside>
      )}
      {!open && !offer && state?.receipt && !noticeDismissed && (
        <aside
          className="desktop-update-offer"
          aria-label="Resultado da atualização"
        >
          <p role="status">{state.receipt}</p>
          <button type="button" onClick={dismiss}>
            Fechar
          </button>
        </aside>
      )}
      {open && (
        <dialog
          ref={dialog}
          className="modal desktop-updates-dialog"
          aria-labelledby="updates-title"
          onCancel={(event) => {
            event.preventDefault();
            if (!working) dismiss();
          }}
        >
          <h2 id="updates-title">Atualizações do KStruct</h2>
          {state && (
            <p>
              Versão em execução <strong>{state.currentVersion}</strong>
            </p>
          )}
          {checking ? (
            <p role="status">Consultando o catálogo oficial…</p>
          ) : (
            state && (
              <p role={errorStatus ? "alert" : "status"}>{state.message}</p>
            )
          )}
          {state?.receipt && <p>{state.receipt}</p>}
          {offer && (
            <>
              <h3>Versão {offer.version}</h3>
              {offer.notes && (
                <div className="desktop-update-notes">{offer.notes}</div>
              )}
              {working === "download" && (
                <div className="desktop-update-progress">
                  <label htmlFor="download-update-progress">
                    {state.phase === "verifying"
                      ? "Verificando pacote"
                      : "Baixando atualização"}
                  </label>
                  <progress
                    id="download-update-progress"
                    max={state.total || 1}
                    value={state.total ? state.received : undefined}
                  />
                </div>
              )}
              {ready && (
                <p>
                  O pacote foi verificado. A instalação fecha e reabre o
                  KStruct.
                </p>
              )}
              {running && (
                <p>Aguarde o fim da análise ou da fila para instalar.</p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="desktop-update-error">
              {error}
            </p>
          )}
          <div className="modal-actions">
            {working === "download" ? (
              <button
                type="button"
                disabled={
                  cancelling ||
                  (state?.phase !== "downloading" &&
                    state?.phase !== "verifying")
                }
                onClick={() => void cancelDownload()}
              >
                {cancelling ? "Cancelando…" : "Cancelar download"}
              </button>
            ) : (
              <button
                type="button"
                disabled={working === "install"}
                onClick={dismiss}
              >
                {offer ? "Agora não" : "Fechar"}
              </button>
            )}
            {!working && !ready && (
              <button
                type="button"
                disabled={checking}
                onClick={() => void check(true)}
              >
                Verificar novamente
              </button>
            )}
            {offer && installable && !ready && !working && (
              <button
                type="button"
                className="primary"
                disabled={checking || state.status !== "available"}
                onClick={() => void download()}
              >
                Baixar atualização
              </button>
            )}
            {ready && (
              <button
                type="button"
                className="primary"
                disabled={!!working || running}
                onClick={() => void install()}
              >
                {working
                  ? "Preparando reinício…"
                  : dirty
                    ? "Salvar, instalar e reiniciar"
                    : "Instalar e reiniciar"}
              </button>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
