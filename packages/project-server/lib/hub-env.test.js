const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { hubOnlyVarNames, stripHubEnv, stripHubEnvFromTmux } = require('./hub-env');

test('stripHubEnv removes the hub Next.js internals and NODE_ENV, nothing else', () => {
  const env = {
    __NEXT_PRIVATE_STANDALONE_CONFIG: '{"turbopack":{"root":"/hub"}}',
    __NEXT_PRIVATE_ORIGIN: 'http://127.0.0.1:18080',
    TURBOPACK: '1',
    NEXT_DEPLOYMENT_ID: '',
    NODE_ENV: 'production',
    PATH: '/usr/bin',
    HOME: '/Users/x',
    NEXT_PUBLIC_BUILD_ID: 'abc',
    DATABASE_URL: 'postgresql://localhost/test',
  };
  const removed = stripHubEnv(env);
  assert.deepEqual(removed.sort(), ['NEXT_DEPLOYMENT_ID', 'NODE_ENV', 'TURBOPACK', '__NEXT_PRIVATE_ORIGIN', '__NEXT_PRIVATE_STANDALONE_CONFIG']);
  assert.deepEqual(Object.keys(env).sort(), ['DATABASE_URL', 'HOME', 'NEXT_PUBLIC_BUILD_ID', 'PATH']);
});

test('stripHubEnv on a clean environment removes nothing', () => {
  const env = { PATH: '/usr/bin' };
  assert.deepEqual(stripHubEnv(env), []);
  assert.deepEqual(env, { PATH: '/usr/bin' });
});

test('hubOnlyVarNames keeps project NEXT_ variables', () => {
  assert.deepEqual(hubOnlyVarNames({ NEXT_PUBLIC_X: '1', NEXT_TELEMETRY_DISABLED: '1' }), []);
});

test('stripHubEnvFromTmux unsets each hub variable found in the tmux global environment', () => {
  const calls = [];
  const runTmux = (args) => {
    calls.push(args);
    if (args[0] === 'show-environment') {
      return [
        'PATH=/usr/bin',
        'TURBOPACK=1',
        '__NEXT_PRIVATE_STANDALONE_CONFIG={"a":1}',
        'NODE_ENV=production',
        '-DISPLAY',
        'HOME=/Users/x',
      ].join('\n');
    }
    return '';
  };
  const removed = stripHubEnvFromTmux(runTmux);
  assert.deepEqual(removed.sort(), ['NODE_ENV', 'TURBOPACK', '__NEXT_PRIVATE_STANDALONE_CONFIG']);
  const unsets = calls.filter((a) => a[0] === 'set-environment');
  assert.equal(unsets.length, 3);
  for (const a of unsets) assert.deepEqual(a.slice(0, 3), ['set-environment', '-g', '-u']);
});

test('stripHubEnvFromTmux with no tmux server running does nothing', () => {
  const calls = [];
  const removed = stripHubEnvFromTmux((args) => { calls.push(args); throw new Error('no server running'); });
  assert.deepEqual(removed, []);
  assert.equal(calls.length, 1);
});

test('stripHubEnvFromTmux on a clean tmux server issues no unsets', () => {
  const calls = [];
  stripHubEnvFromTmux((args) => { calls.push(args); return 'PATH=/usr/bin\nHOME=/x'; });
  assert.deepEqual(calls, [['show-environment', '-g']]);
});

test('index.js strips the hub environment before loading the server', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const strip = src.indexOf('stripHubEnv(process.env)');
  const tmux = src.indexOf('stripHubEnvFromTmux(');
  const start = src.indexOf("require('./lib/server')");
  assert.ok(strip > 0 && tmux > 0, 'index.js calls both strip functions');
  assert.ok(strip < start && tmux < start, 'stripping happens before the server module loads');
});
