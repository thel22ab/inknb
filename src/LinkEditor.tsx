import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Form, Input, TextField } from "react-aria-components";
import { Link } from "lucide-react";
import { editLinkEvent, linkRange, setLink } from "./editor-commands";
import type { NativeEditor } from "./native-editor";
import { PanelBody, PanelModal } from "./PanelPopover";
import { workspace } from "./window-workspace";
import "./link-editor.css";

interface LinkTarget {
  view: NativeEditor;
  linked: boolean;
}

export default function LinkEditor() {
  const [target, setTarget] = useState<LinkTarget | null>(null);
  const [address, setAddress] = useState("");
  useEffect(() => {
    const open = () => {
      const view = workspace.active?.view;
      if (!view) return;
      const href = linkRange(view.editor.state)?.href ?? "";
      setAddress(href);
      setTarget({ view, linked: Boolean(href) });
    };
    window.addEventListener(editLinkEvent, open);
    return () => window.removeEventListener(editLinkEvent, open);
  }, []);
  const close = () => {
    const view = target?.view;
    flushSync(() => setTarget(null));
    if (view && workspace.active?.view === view) view.focus();
  };
  const apply = (value: string) => {
    const view = target?.view;
    close();
    if (view && workspace.active?.view === view)
      setLink(value)(view.editor.state, view.editor.dispatch);
  };
  return <PanelModal open={target !== null} onOpenChange={open => { if (!open) close(); }} className="link-editor" title="Link" placement="top" agentControl="link.editor" closeControl="link.close">
    <PanelBody>
      <Form onSubmit={event => { event.preventDefault(); if (address.trim()) apply(address); }}>
        <TextField className="link-address" aria-label="Link address" value={address} onChange={setAddress}>
          <Link size={17} aria-hidden="true" />
          <Input autoFocus placeholder="Paste or type a link…" data-inknb-control="link.address" onFocus={event => event.currentTarget.select()} />
        </TextField>
        <div className="link-actions">
          {target?.linked && <Button className="text-button" onPress={() => apply("")}>Remove link</Button>}
          <Button type="submit" className="text-button" isDisabled={!address.trim()}>Apply</Button>
        </div>
      </Form>
    </PanelBody>
  </PanelModal>;
}
