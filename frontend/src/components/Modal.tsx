import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

/** A pop-up that takes the keyboard focus, keeps it inside, closes on Escape and gives the focus back afterwards. */
export default function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-back">
          <Dialog.Content className="modal" aria-describedby={undefined}>
            <header><Dialog.Title asChild><h3>{title}</h3></Dialog.Title><Dialog.Close className="icon" aria-label="Close"><X size={18} /></Dialog.Close></header>
            <div className="modal-body">{children}</div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
