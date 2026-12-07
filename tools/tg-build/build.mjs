import { build } from 'esbuild';
import path from 'path';
const T = path.resolve('node_modules/telegram');
const empty = path.resolve('shims/empty.js');
const map = {
  util: path.resolve('shims/util.js'), os: path.resolve('shims/os.js'), events: path.resolve('shims/events.js'),
  crypto: T + '/crypto/crypto.js', path: path.resolve('node_modules/path-browserify/index.js'),
  fs: empty, net: empty, stream: empty, socks: empty, 'node-localstorage': empty, constants: empty, assert: empty, tls: empty, http: empty, https: empty, url: empty, zlib: empty, child_process: empty
};
await build({
  entryPoints: ['src/entry.js'], bundle: true, format: 'iife', platform: 'browser', target: 'chrome116',
  minify: true, legalComments: 'none', outfile: '../../lib/tg-user.js', logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  banner: { js: '/* GramJS (MIT) bundled for SideDeck — build: tgbuild/ */' },
  inject: ['shims/inject.js'],
  plugins: [{ name: 'shim', setup(b) {
    b.onResolve({ filter: /^[a-z_-]+$/ }, a => map[a.path] ? { path: map[a.path] } : undefined);
    b.onResolve({ filter: /CryptoFile$/ }, () => ({ path: path.resolve('shims/cryptofile.js') }));
    b.onResolve({ filter: /^\.\/(os|net)$/ }, a => a.importer.includes('telegram') ? { path: a.path === './os' ? map.os : empty } : undefined);
  } }]
});
console.log('ok');
