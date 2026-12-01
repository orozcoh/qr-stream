/**
 * Default English copy for the packaged components.
 *
 * Every user-visible literal in `QrStreamSender` and `QrStreamReceiver` comes
 * from here, so a host can translate the whole UI by passing `strings`. Values
 * are `{placeholder}` templates resolved with `formatQrString`; a duration such
 * as `~34 s` is substituted for `{estimate}` rather than translated, because it
 * is a formatted value and not a label.
 */
import type { QrStreamError } from '../core/errors.js';

export interface QrStreamStrings {
  /** Accessible name for the sender's QR canvas. */
  qrCode: string;
  chooseFile: string;
  ready: string;
  start: string;
  stop: string;
  preparing: string;
  /** `{fps}` and `{estimate}`; the estimate already carries its `~` prefix. */
  speed: string;
  stopToChange: string;
  file: string;
  density: string;
  /** Optional public text carried in every frame. */
  frameText: string;
  /** Why the frame text exists and what it costs. */
  frameTextHint: string;
  passphrase: string;
  optional: string;
  /** Sender placeholder: the passphrase is spoken, not transferred. */
  passphraseHint: string;
  /** Receiver placeholder for the unlock input. */
  passphraseInput: string;
  /** Receiver prompt when an encrypted transfer needs a password. */
  enterPassword: string;
  /** Badge shown as soon as the first frame says the stream is encrypted. */
  encrypted: string;
  /** File hint appended to the picker label: `{types}` comes from `accept`. */
  accepts: string;
  /** Label of the custom file-picker button. */
  selectFile: string;
  fileTypeRejected: string;
  fileTooLarge: string;
  densityOption: string;
  /** Optional GIF art panel. */
  gifLabel: string;
  gifHint: string;
  gifLocked: string;
  gifRemove: string;
  gifTooLarge: string;
  artNeedsGif: string;
  artDecoding: string;
  artStatic: string;
  artTruncated: string;
  artClamp: string;
  artRisky: string;
  artDuotone: string;
  artKeepPatterns: string;
  cameraPreview: string;
  cameraUnavailable: string;
  /** Retry action for a camera failure the host can recover from. */
  tryAgain: string;
  camera: string;
  zoom: string;
  stale: string;
  switchToNew: string;
  /** Visible label for the receiver's unlock input. */
  passphraseLabel: string;
  unlock: string;
  verified: string;
  saveFile: string;
  receiveAnother: string;
  progress: string;
  progressAria: string;
  diagnostics: string;
  diagnosticsHint: string;
  rescan: string;
  scanning: string;
  tableNumber: string;
  tableLabel: string;
  tableFacing: string;
  tableGroup: string;
  activeCamera: string;
  unnamed: string;
  /** Shown when the transfer's passphrase does not unlock it. */
  wrongKey: string;
}

export const DEFAULT_QR_STREAM_STRINGS: Readonly<QrStreamStrings> = Object.freeze({
  qrCode: 'QR stream',
  chooseFile: 'Choose a file to begin',
  ready: 'Ready — press start',
  start: 'Start stream',
  stop: 'Stop stream',
  preparing: 'Preparing…',
  speed: 'Speed — {fps} fps · {estimate} to receive',
  stopToChange: 'Stop the stream to change the file, density, or passphrase.',
  file: 'File',
  density: 'Density',
  frameText: 'Public message',
  frameTextHint: 'visible to anyone who scans · up to 100 bytes',
  passphrase: 'Passphrase',
  optional: '— optional',
  passphraseHint: 'say it aloud, type it on both devices',
  passphraseInput: 'Passphrase (optional)',
  enterPassword: 'Enter file password',
  encrypted: 'Encrypted',
  accepts: '— {types}',
  selectFile: 'Choose file',
  fileTypeRejected: '{name} is not an accepted file type here.',
  fileTooLarge: 'That file is {kb} KB. The limit is {limit} KB.',
  densityOption: '{name} — v{version}',
  gifLabel: 'GIF art',
  gifHint: '— stays on this device',
  gifLocked: 'GIF locked while streaming — {name}',
  gifRemove: 'Remove GIF',
  gifTooLarge: 'That GIF is {kb} KB. The limit is {limit} KB.',
  artNeedsGif: 'Choose a GIF to enable these controls.',
  artDecoding: 'Decoding GIF…',
  artStatic: 'Static preview — animated GIF art needs a newer browser.',
  artTruncated: 'Using the first {frames} frames.',
  artClamp: 'Dark clamp — {percent}%',
  artRisky: 'risky',
  artDuotone: 'Duotone',
  artKeepPatterns: 'Black tracking patterns',
  cameraPreview: 'Camera preview',
  cameraUnavailable: 'Camera unavailable',
  tryAgain: 'Try again',
  camera: 'Camera',
  zoom: 'Zoom — {value}×',
  stale: 'A different transfer is being sent. This one cannot finish from it.',
  switchToNew: 'Switch to the new transfer',
  passphraseLabel: 'Passphrase',
  unlock: 'Unlock',
  verified: '{filename} — SHA-256 verified',
  saveFile: 'Save file',
  receiveAnother: 'Receive another',
  progress: '{solved} / {k} blocks solved · {received} / {k} blocks collected · {rate} new frames/s',
  progressAria: 'Scanning — {received} of {k} blocks collected, {percent} percent',
  diagnostics: 'Cameras reported by this browser ({count})',
  diagnosticsHint:
    'Some Android builds only list secondary rear cameras after the stream has been opened once. If your phone has more than the browser lists, that is a browser limit.',
  rescan: 'Rescan cameras',
  scanning: 'Scanning…',
  tableNumber: '#',
  tableLabel: 'Label',
  tableFacing: 'Facing',
  tableGroup: 'Group',
  activeCamera: 'Active: {label} · {width}×{height} @ {fps} fps · focus {focus}',
  unnamed: 'unnamed',
  wrongKey: 'That passphrase does not match. Try again — no need to rescan.',
});

const PLACEHOLDER = /\{([^{}]+)\}/g;

/**
 * Fill `{key}` placeholders from `values`.
 *
 * The replacement is a function, not a string: a value containing `$&` or `$1`
 * is copied literally instead of being interpreted as a replacement pattern.
 * Unknown placeholders stay visible — a missing translation shows up in the UI
 * rather than silently swallowing the word.
 */
export function formatQrString(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(PLACEHOLDER, (placeholder, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return placeholder;
    const value = values[key];
    return value === undefined ? placeholder : String(value);
  });
}

/** Default error presentation: the error's own message. */
export function defaultFormatError(error: QrStreamError): string {
  return error.message;
}

/**
 * Merge host overrides over the defaults, treating `undefined` as absent so
 * `{ start: undefined }` does not blank out "Start stream".
 *
 * @internal
 */
export function resolveQrStreamStrings(overrides?: Partial<QrStreamStrings>): QrStreamStrings {
  const resolved: QrStreamStrings = { ...DEFAULT_QR_STREAM_STRINGS };
  if (overrides === undefined) return resolved;

  for (const key of Object.keys(DEFAULT_QR_STREAM_STRINGS) as (keyof QrStreamStrings)[]) {
    const value = overrides[key];
    if (value !== undefined) resolved[key] = value;
  }
  return resolved;
}
