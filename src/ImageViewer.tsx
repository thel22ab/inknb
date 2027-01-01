import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Modal, ModalOverlay } from "react-aria-components";
import { X } from "lucide-react";
import IconButton from "./IconButton";
import "./image-viewer.css";

const clickMagnification = 2;
const magnificationStep = 1.25;
const maximumMagnification = 8;
const imagePadding = 32;

interface ZoomAnchor {
  horizontal: number;
  vertical: number;
  clientX: number;
  clientY: number;
}

interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

function isVectorImage(source: string): boolean {
  return /^data:image\/svg\+xml|\.svg(?:[?#]|$)/i.test(source);
}

export default function ImageViewer() {
  const [image, setImage] = useState<{ element: HTMLImageElement; source: string; description: string } | null>(null);
  const [magnification, setMagnification] = useState(1);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const picture = useRef<HTMLImageElement>(null);
  const anchor = useRef<ZoomAnchor | null>(null);
  const currentMagnification = useRef(1);
  currentMagnification.current = magnification;
  const zoomed = magnification > 1;
  const zoomTo = (target: number, point?: { clientX: number; clientY: number }) => {
    const next = Math.min(maximumMagnification, Math.max(1, target));
    const bounds = picture.current?.getBoundingClientRect();
    const frame = viewport?.getBoundingClientRect();
    if (bounds?.width && bounds.height && frame) {
      const clientX = point?.clientX ?? frame.left + frame.width / 2;
      const clientY = point?.clientY ?? frame.top + frame.height / 2;
      anchor.current = {
        horizontal: (clientX - bounds.left) / bounds.width,
        vertical: (clientY - bounds.top) / bounds.height,
        clientX,
        clientY,
      };
    }
    setMagnification(next);
  };
  const zoom = useRef(zoomTo);
  zoom.current = zoomTo;
  useLayoutEffect(() => {
    const target = anchor.current;
    const bounds = picture.current?.getBoundingClientRect();
    anchor.current = null;
    if (!target || !bounds || !viewport) return;
    viewport.scrollLeft += bounds.left + target.horizontal * bounds.width - target.clientX;
    viewport.scrollTop += bounds.top + target.vertical * bounds.height - target.clientY;
  }, [magnification, viewport]);
  useLayoutEffect(() => {
    if (!viewport) return;
    const measure = () => setAvailable({ width: viewport.offsetWidth, height: viewport.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    let initialMagnification = 1;
    const gestureStart = (event: Event) => {
      event.preventDefault();
      initialMagnification = currentMagnification.current;
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as WebKitGestureEvent;
      zoom.current(initialMagnification * gesture.scale, gesture);
    };
    const command = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      event.preventDefault();
      zoom.current(
        event.detail === "text-larger" ? currentMagnification.current * magnificationStep
          : event.detail === "text-smaller" ? currentMagnification.current / magnificationStep
          : 1,
      );
    };
    viewport.addEventListener("gesturestart", gestureStart);
    viewport.addEventListener("gesturechange", gestureChange);
    window.addEventListener("inknb-zoom-command", command);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("gesturestart", gestureStart);
      viewport.removeEventListener("gesturechange", gestureChange);
      window.removeEventListener("inknb-zoom-command", command);
    };
  }, [viewport]);
  useEffect(() => {
    const open = (event: Event) => {
      const target = event instanceof CustomEvent ? event.detail : event.target;
      if (!(target instanceof HTMLImageElement) || !target.matches(".native-content img, .attached-image img, .response-content img, .preview-capture")) return;
      if (!target.complete || !target.naturalWidth) return;
      event.preventDefault();
      event.stopPropagation();
      setMagnification(1);
      setImage({ element: target, source: target.currentSrc || target.src, description: target.alt });
    };
    document.addEventListener("dblclick", open, true);
    window.addEventListener("inknb-image-zoom", open);
    return () => {
      document.removeEventListener("dblclick", open, true);
      window.removeEventListener("inknb-image-zoom", open);
    };
  }, []);
  useEffect(() => {
    const element = image?.element;
    if (!element) return;
    const loaded = () => setImage(current => current?.element === element
      ? { ...current, source: element.currentSrc || element.src, description: element.alt }
      : current);
    element.addEventListener("load", loaded);
    return () => element.removeEventListener("load", loaded);
  }, [image?.element]);
  const natural = image ? { width: image.element.naturalWidth, height: image.element.naturalHeight } : null;
  const fit = natural?.width && natural.height
    ? Math.min(
        Math.max(1, available.width - imagePadding * 2) / natural.width,
        Math.max(1, available.height - imagePadding * 2) / natural.height,
        image && isVectorImage(image.source) ? Infinity : 1,
      )
    : 1;
  return (
    <ModalOverlay className="modal-overlay" isOpen={Boolean(image)} onOpenChange={open => { if (!open) setImage(null); }} isDismissable>
      <Modal className="image-viewer">
        <Dialog aria-label={image?.description || "Image preview"}>
          <div ref={setViewport} className="image-viewer-scroll" data-zoomed={zoomed}>
            <Button
              className="image-viewer-image"
              aria-label={zoomed ? "Fit image to window" : "Zoom in"}
              aria-pressed={zoomed}
              data-inknb-control="image.zoom"
              onPress={event => {
                const bounds = event.target.getBoundingClientRect();
                zoomTo(zoomed ? 1 : clickMagnification, { clientX: bounds.left + event.x, clientY: bounds.top + event.y });
              }}
            >
              {image && natural && <img ref={picture} width={natural.width * fit * magnification} height={natural.height * fit * magnification} src={image.source} alt={image.description} draggable={false} />}
            </Button>
          </div>
          <div className="image-viewer-close">
            <IconButton icon={X} appearance="glyph" label="Close image preview" agentControl="image.close" onPress={() => setImage(null)} />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
