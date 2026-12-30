import { useLayoutEffect, useRef, useState } from "react";

/** A robot photo. Clicking it shows it as large as the screen allows. */
export function RobotPhoto({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="photo-open" aria-label={`${alt}: view larger`} onClick={() => setOpen(true)}>
        <img className="robot-photo" src={src} alt={alt} />
      </button>
      {open && <Viewer src={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

function Viewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  // Close before React removes the dialog so the browser restores focus.
  const close = () => {
    ref.current?.close();
    onClose();
  };
  return (
    <dialog ref={ref} className="photo-viewer" aria-label={alt} onCancel={close} onClick={close}>
      <img src={src} alt={alt} />
      <button type="button" className="btn btn-secondary">
        Close
      </button>
    </dialog>
  );
}
