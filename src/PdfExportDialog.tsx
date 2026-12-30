import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "react-aria-components";
import { FileDown, Printer } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { PanelBody, PanelModal } from "./PanelPopover";
import { workspace } from "./window-workspace";
import "./pdf-export.css";

export const exportPdfEvent = "inknb-export-pdf";

type ExportTheme = "light" | "dark";

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function defaultPdfFilename(): string {
  const snapshot = workspace.getSnapshot();
  const active = snapshot.documents.find((doc) => doc.id === snapshot.activeId);
  const cleaned = (active?.title ?? "document")
    .replace(/[\\/:*?"<>|]/g, "-")
    .trim();
  return `${cleaned || "document"}.pdf`;
}

export default function PdfExportDialog() {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ExportTheme>("light");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const handleOpen = () => {
      if (!workspace.active) return;
      const current =
        document.documentElement.dataset.theme === "dark" ? "dark" : "light";
      setTheme(current);
      setOpen(true);
    };
    window.addEventListener(exportPdfEvent, handleOpen);
    return () => window.removeEventListener(exportPdfEvent, handleOpen);
  }, []);

  const close = () => {
    if (busy) return;
    const view = workspace.active?.view;
    flushSync(() => setOpen(false));
    if (view) view.focus();
  };

  const run = async (mode: "pdf" | "print") => {
    if (busy) return;
    setBusy(true);
    const view = workspace.active?.view;
    let destination: string | null = null;
    try {
      if (mode === "pdf") {
        destination = await save({
          defaultPath: defaultPdfFilename(),
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        });
        if (!destination) {
          setBusy(false);
          return;
        }
      }

      flushSync(() => setOpen(false));
      const root = document.documentElement;
      const previousTheme = root.dataset.theme;
      root.dataset.theme = theme;
      root.dataset.pdfExport = theme;

      try {
        await nextFrame();
        await nextFrame();
        if (mode === "pdf" && destination) {
          const exported = await invoke<boolean>("export_pdf", { path: destination, dark: theme === "dark" });
          if (!exported) throw new Error("The PDF could not be exported.");
        } else {
          await invoke<boolean>("print_document", { dark: theme === "dark" });
        }
      } finally {
        if (previousTheme === undefined) {
          delete root.dataset.theme;
        } else {
          root.dataset.theme = previousTheme;
        }
        delete root.dataset.pdfExport;
      }
    } catch (error) {
      workspace.fail(error);
    } finally {
      setBusy(false);
      if (view && workspace.active?.view === view) view.focus();
    }
  };

  return (
    <PanelModal
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      className="pdf-export-modal"
      title="Export as PDF"
      placement="top"
      agentControl="pdf.export"
      closeControl="pdf.close"
    >
      <PanelBody>
        <div className="pdf-export-field">
          <div className="pdf-export-label">Appearance</div>
          <div className="pdf-theme-options" role="group" aria-label="PDF appearance">
            <Button
              className="pdf-theme-card"
              data-theme-choice="light"
              data-selected={theme === "light" || undefined}
              aria-pressed={theme === "light"}
              onPress={() => setTheme("light")}
            >
              <span className="pdf-theme-preview pdf-theme-preview-light" aria-hidden="true">
                <span className="pdf-preview-heading">Aa</span>
                <span className="pdf-preview-line" />
                <span className="pdf-preview-line short" />
              </span>
              <span className="pdf-theme-name">Light</span>
            </Button>
            <Button
              className="pdf-theme-card"
              data-theme-choice="dark"
              data-selected={theme === "dark" || undefined}
              aria-pressed={theme === "dark"}
              onPress={() => setTheme("dark")}
            >
              <span className="pdf-theme-preview pdf-theme-preview-dark" aria-hidden="true">
                <span className="pdf-preview-heading">Aa</span>
                <span className="pdf-preview-line" />
                <span className="pdf-preview-line short" />
              </span>
              <span className="pdf-theme-name">Dark</span>
            </Button>
          </div>
        </div>
        <div className="pdf-export-actions">
          <Button
            className="text-button"
            isDisabled={busy}
            onPress={() => void run("print")}
          >
            <Printer size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>Print…</span>
          </Button>
          <Button
            className="text-button pdf-export-primary"
            isDisabled={busy}
            onPress={() => void run("pdf")}
          >
            <FileDown size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>Export PDF…</span>
          </Button>
        </div>
      </PanelBody>
    </PanelModal>
  );
}
