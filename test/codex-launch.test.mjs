import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCommand } from '../src/config.mjs';
import { CodexClient } from '../src/codex.mjs';

async function npmFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-launch-test-'));
  t.after(async () => {
    // 只清理本用例创建的临时目录。
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith('codex-launch-test-'));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const pkg = path.join(root, 'node_modules', '@openai', 'codex');
  await fs.mkdir(path.join(pkg, 'bin'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'bin', 'codex.js'), String.raw`
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') process.stdout.write(JSON.stringify({ id: message.id, result: {
    registeredCore: process.env.CODEX_WINDOWS_REGISTERED_CORE,
    child: process.env.CODEX_BRIDGE_CHILD,
    witness: process.env.CODEX_BRIDGE_LAUNCH_WITNESS,
  } }) + '\n');
});
`);
  return { root, pkg, command: path.join(root, 'codex.cmd') };
}

test('npm 子进程不继承桌面端注册身份标记，并保留其他环境', async t => {
  const fixture = await npmFixture(t);
  const keys = ['CODEX_WINDOWS_REGISTERED_CORE', 'CODEX_BRIDGE_LAUNCH_WITNESS'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const key of keys) { if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; } });
  process.env.CODEX_WINDOWS_REGISTERED_CORE = '1';
  process.env.CODEX_BRIDGE_LAUNCH_WITNESS = 'preserved';
  const client = new CodexClient({ command: fixture.command, commandArgs: [], requestTimeout: 2000 });
  try {
    const handshake = await client.start();
    assert.equal(handshake.registeredCore, '0');
    assert.equal(handshake.child, '1');
    assert.equal(handshake.witness, 'preserved');
    assert.equal(process.env.CODEX_WINDOWS_REGISTERED_CORE, '1');
  } finally { client.close(); }
});

test('npm 原生程序与旧版 JS 入口使用相同的独立运行时环境', async t => {
  const fixture = await npmFixture(t);
  const fallback = resolveCommand(fixture.command, ['app-server']);
  assert.equal(fallback.command, process.execPath);
  assert.equal(fallback.env?.CODEX_WINDOWS_REGISTERED_CORE, '0');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const nativePkg = path.join(fixture.root, 'node_modules', '@openai', 'codex-win32-' + arch);
  const binary = path.join(nativePkg, 'vendor', triple, 'bin', 'codex.exe');
  await fs.mkdir(path.dirname(binary), { recursive: true });
  await fs.writeFile(path.join(nativePkg, 'package.json'), '{}');
  await fs.writeFile(binary, '');
  const native = resolveCommand(fixture.command, ['app-server']);
  assert.equal(native.command, binary);
  assert.deepEqual(native.args, ['app-server']);
  assert.equal(native.env?.CODEX_WINDOWS_REGISTERED_CORE, '0');
});

test('显式指定的其他可执行文件不被强制切换运行时', () => {
  const command = path.resolve('custom-codex.exe');
  assert.deepEqual(resolveCommand(command, ['app-server']), { command, args: ['app-server'] });
});
