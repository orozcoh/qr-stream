const module = await import('../dist/gif-export.js');

if (typeof module.encodeGif !== 'function' || typeof module.encodeQrStreamGif !== 'function') {
  throw new Error('the built /gif-export entry does not expose its encoder functions');
}
