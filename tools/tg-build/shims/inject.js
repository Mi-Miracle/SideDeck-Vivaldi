import { Buffer } from 'buffer';
export { Buffer };
export const process = { env: {}, browser: true, nextTick: (f, ...a) => queueMicrotask(() => f(...a)), version: '', versions: {}, platform: 'browser' };
