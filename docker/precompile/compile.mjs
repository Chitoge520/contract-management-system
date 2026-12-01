// Docker build step: turn every `template: `...`` in app.js into a precompiled render function and switch the page
// to Vue's runtime-only build. The browser then never evaluates strings as code, so the page works under
// Content-Security-Policy "default-src 'self'" without 'unsafe-eval'. The Windows version (start.bat) keeps the
// original files and compiles templates in the browser as before.
//
//   node compile.mjs <static dir in> <static dir out>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as acorn from 'acorn';
import { compile } from '@vue/compiler-dom';

const require = createRequire(import.meta.url);
const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('usage: node compile.mjs <static in> <static out>'); process.exit(2); }

fs.cpSync(src, out, { recursive: true });

// ---- app.js: templates -> render functions
const file = path.join(out, 'app.js');
const code = fs.readFileSync(file, 'utf8');
const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
const found = [];
(function walk(node) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'Property' && !node.computed && (node.key.name === 'template' || node.key.value === 'template')) {
    if (node.value.type !== 'TemplateLiteral' || node.value.expressions.length) {
      throw new Error('template at ' + node.start + ' is not a plain template literal');
    }
    found.push(node);
  }
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v);
  }
})(ast);

let result = code;
for (const node of found.sort((a, b) => b.start - a.start)) {
  const tpl = node.value.quasis[0].value.cooked;
  const errors = [];
  const { code: render } = compile(tpl, {
    mode: 'function', prefixIdentifiers: true, hoistStatic: true, cacheHandlers: true,
    onError: e => errors.push(e), onWarn: () => {},
  });
  if (errors.length) throw new Error('template compile error near offset ' + node.start + ': ' + errors[0].message);
  result = result.slice(0, node.start) + 'render: (function () {\n' + render + '\n})()' + result.slice(node.end);
}
fs.writeFileSync(file, result);

// ---- index.html: runtime-only Vue
const vueRuntime = require.resolve('vue/dist/vue.runtime.global.prod.js');
fs.copyFileSync(vueRuntime, path.join(out, 'vendor', 'vue.runtime.global.prod.js'));
fs.rmSync(path.join(out, 'vendor', 'vue.global.prod.js'), { force: true });
const index = path.join(out, 'index.html');
const html = fs.readFileSync(index, 'utf8');
if (!html.includes('/static/vendor/vue.global.prod.js')) throw new Error('index.html: Vue script tag not found');
fs.writeFileSync(index, html.replace('/static/vendor/vue.global.prod.js', '/static/vendor/vue.runtime.global.prod.js'));

console.log(`precompiled ${found.length} templates`);
