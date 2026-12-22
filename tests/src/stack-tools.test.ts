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

  it('names Laravel Boost and its commands for a Laravel app without it', () => {
    const dir = repo('old-app', { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^10.0' } }) });
    const [tool, ...rest] = missingStackTools(dir, laravel);
    assert.equal(rest.length, 0);
    assert.equal(tool?.name, 'Laravel Boost');
    assert.equal(tool?.ready, true);
    assert.deepEqual(tool?.commands, ['composer require laravel/boost --dev', 'php artisan boost:install']);
  });

  it('says nothing once the app has it', () => {
    const dir = repo('with-boost', { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^13.0' }, 'require-dev': { 'laravel/boost': '^2.0' } }) });
    assert.deepEqual(missingStackTools(dir, laravel), []);
  });

  it('marks it not ready while the repository has no Laravel app yet', () => {
    const dir = repo('empty', { 'README.md': '# Willow Studio\n' });
    assert.equal(missingStackTools(dir, laravel)[0]?.ready, false);
  });

  it('asks nothing of a stack that expects no tool', () => {
    const dir = repo('next', { 'package.json': JSON.stringify({ dependencies: { next: '^16' } }) });
    assert.deepEqual(missingStackTools(dir, { ...emptyStack(), frontend: ['nextjs'] }), []);
  });
});
