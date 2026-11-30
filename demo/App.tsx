import { useEffect, useRef, useState, type ReactNode } from 'react';
import zxingUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { GifExport } from './GifExport';
import { createZXingDecoder } from '@orozcoh/qr-stream/browser/zxing';
import { QrStreamReceiver, QrStreamSender, type QrStreamSenderHandle } from '@orozcoh/qr-stream/react';

// Stable identity: a new factory every render would restart the camera.
const zxingDecoder = () => createZXingDecoder({ wasmUrl: zxingUrl });

type Panel = 'send' | 'receive';

/**
 * Native `<dialog>`: focus trapping, Escape-to-close and a real backdrop come
 * with the platform, so there is no custom focus management to get wrong.
 */
function Modal({ open, onClose, children }: { open: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // The native dialog focuses its first focusable child. Focus the
      // container instead; no field in either modal is required.
      dialog.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="app-modal"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        // A click that lands on the dialog itself is a backdrop click.
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="app-modal__body">{children}</div>
    </dialog>
  );
}

export function App() {
  const [panel, setPanel] = useState<Panel | null>(null);
  const senderRef = useRef<QrStreamSenderHandle | null>(null);

  return (
    <main className="app">
      <div className="app__actions">
        <button
          type="button"
          className="app__button app__button--primary"
          data-testid="send"
          onClick={() => setPanel('send')}
        >
          Send
        </button>
        <button type="button" className="app__button" data-testid="receive" onClick={() => setPanel('receive')}>
          Receive
        </button>
      </div>

      {/* Kept mounted so a backdrop click does not wipe the form. The active /
          enabled props stop the stream and camera while the modal is closed. */}
      <Modal open={panel === 'send'} onClose={() => setPanel(null)}>
        <QrStreamSender ref={senderRef} active={panel === 'send'} art={{ clamp: 0.6, duotone: true }} />
        <GifExport senderRef={senderRef} />
      </Modal>

      <Modal open={panel === 'receive'} onClose={() => setPanel(null)}>
        <QrStreamReceiver decoder={zxingDecoder} enabled={panel === 'receive'} />
      </Modal>
    </main>
  );
}
