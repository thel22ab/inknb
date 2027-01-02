import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Form, Input, Label, TextField } from "react-aria-components";
import { Check } from "lucide-react";
import { z } from "zod";
import { PanelBody, PanelModal } from "./PanelPopover";
import { spaceSchema } from "./spaces";
import { workspace } from "./window-workspace";
import "./space-dialog.css";

const spacesListingSchema = z.object({
  documents: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
    }),
  ),
});

interface AvailableDocument {
  id: string;
  title: string;
}

export default function CreateSpaceDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [title, setTitle] = useState("");
  const [documents, setDocuments] = useState<AvailableDocument[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setTitle("");
    setSelectedIds([]);
    setError(null);
    setLoading(true);
    void workspace
      .request({ kind: "spaces" })
      .then((result) => {
        if (!active) return;
        const parsed = spacesListingSchema.parse(result);
        setDocuments(parsed.documents);
      })
      .catch((reason) => {
        if (!active) return;
        setDocuments([]);
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const close = () => {
    if (busy) return;
    const view = workspace.active?.view;
    flushSync(() => onOpenChange(false));
    if (view && workspace.active?.view === view) view.focus();
  };

  const toggleDocument = (identity: string) => {
    setSelectedIds((current) =>
      current.includes(identity)
        ? current.filter((item) => item !== identity)
        : [...current, identity],
    );
  };

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = spaceSchema.parse(
        await workspace.request({
          kind: "create-space",
          title: trimmed,
          documentIds: selectedIds,
          homeId: null,
        }),
      );
      flushSync(() => onOpenChange(false));
      await workspace.request({
        kind: "open-space",
        spaceId: created.id,
        newWindow: false,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelModal
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      className="space-dialog"
      title="New space"
      placement="top"
      agentControl="space.create"
      closeControl="space.create.close"
    >
      <PanelBody>
        <Form
          className="space-dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextField
            className="space-dialog-field"
            value={title}
            onChange={(value) => {
              setTitle(value);
              if (error) setError(null);
            }}
            isDisabled={busy}
          >
            <Label className="space-dialog-label">Name</Label>
            <Input
              autoFocus
              className="space-dialog-input"
              placeholder="Space name…"
              data-inknb-control="space.create.title"
            />
          </TextField>

          <div className="space-dialog-field">
            <div className="space-dialog-label-row">
              <span className="space-dialog-label">Documents</span>
              <span className="space-dialog-count">
                {selectedIds.length
                  ? `${selectedIds.length} selected`
                  : "Optional"}
              </span>
            </div>
            {loading ? (
              <p className="space-dialog-note">Loading documents…</p>
            ) : documents.length > 0 ? (
              <div
                className="space-dialog-documents"
                role="group"
                aria-label="Documents to include"
              >
                {documents.map((entry) => {
                  const selected = selectedIds.includes(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      disabled={busy}
                      className="space-dialog-document"
                      data-inknb-control={`space.create.document:${entry.id}`}
                      onClick={() => toggleDocument(entry.id)}
                    >
                      <span>{entry.title || "Untitled"}</span>
                      {selected && <Check size={15} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="space-dialog-note">
                You can add documents to this space later.
              </p>
            )}
          </div>

          {error && (
            <p className="space-dialog-error" role="alert">
              {error}
            </p>
          )}

          <div className="space-dialog-actions">
            <Button
              className="text-button"
              isDisabled={busy}
              onPress={close}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="text-button space-dialog-primary"
              isDisabled={!title.trim() || busy}
              data-inknb-control="space.create.submit"
            >
              {busy ? "Creating…" : "Create space"}
            </Button>
          </div>
        </Form>
      </PanelBody>
    </PanelModal>
  );
}
