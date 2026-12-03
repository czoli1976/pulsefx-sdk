// The test page is ES modules. A stray backtick in a template (prototype/js/app.js) is a SyntaxError and the page
// never loads. Node only accepts --input-type with string input, so each file is checked through stdin.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../prototype/js');

test('prototype/js/*.js parses as a module', () => {
  const files = readdirSync(dir).filter(name => name.endsWith('.js')).sort();
  assert.ok(files.includes('app.js'), 'app.js is in prototype/js');
  for (const name of files) {
    execFileSync(process.execPath, ['--input-type=module', '--check'], {input: readFileSync(join(dir, name))});
  }
});
