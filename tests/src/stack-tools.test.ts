// A stack can expect a tool in the project whose skills come with it (Laravel expects Laravel Boost): the
// Skills card names a missing one and the commands a person runs, and says when the app is not there yet.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { emptyStack, missingStackTools } from '@deir/core';
import { sandbox, writeFiles, type Sandbox } from './helpers.js';

describe('tools a stack expects in the project', () => {
  let sb: Sandbox;
  before(() => {
    sb = sandbox();
  });
  after(() => sb.cleanup());

  const laravel = { ...emptyStack(), backend: ['laravel'] };
  const repo = (name: string, files: Record<string, string>) => {
    const dir = path.join(sb.dir, name);
    writeFiles(dir, files);
    return dir;
  };

  it('names Laravel Boost and its commands for a Laravel app without it, not ready before the app exists, and nothing otherwise', () => {
    const old = repo('old-app', { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^10.0' } }) });
    const [tool, ...rest] = missingStackTools(old, laravel);
    assert.equal(rest.length, 0);
    assert.equal(tool?.name, 'Laravel Boost');
    assert.equal(tool?.ready, true);
    assert.deepEqual(tool?.commands, ['composer require laravel/boost --dev', 'php artisan boost:install']);
    assert.equal(missingStackTools(repo('empty', { 'README.md': '# Willow Studio\n' }), laravel)[0]?.ready, false, 'no Laravel app yet');
    const none: [string, Record<string, string>, typeof laravel][] = [
      ['with-boost', { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^13.0' }, 'require-dev': { 'laravel/boost': '^2.0' } }) }, laravel],
      ['next', { 'package.json': JSON.stringify({ dependencies: { next: '^16' } }) }, { ...emptyStack(), frontend: ['nextjs'] }],
    ];
    for (const [name, files, stack] of none) assert.deepEqual(missingStackTools(repo(name, files), stack), [], name);
  });
});
