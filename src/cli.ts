#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { help } from './help.ts';

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      name: { type: 'string' },
      port: { type: 'string' },
      portless: { type: 'boolean' },
      'proxy-port': { type: 'string' },
      'no-open': { type: 'boolean' },
      'same-origin': { type: 'boolean' },
      'allow-framing': { type: 'boolean' },
      help: { type: 'boolean' },
      version: { type: 'boolean' }
    }
  });
  if (values.help) {
    process.stdout.write(help);
  } else if (values.version) {
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${version}\n`);
  } else if (positionals[0] === 'setup') {
    const { runSetup } = await import('./portless-commands.ts');
    await runSetup(positionals, values);
  } else if (positionals[0] === 'hosts') {
    const { runHostsSync } = await import('./portless-commands.ts');
    process.exitCode = await runHostsSync(positionals, values);
  } else {
    const { launchWorkspace } = await import('./launch.ts');
    await launchWorkspace(positionals, values, fileURLToPath(import.meta.url));
  }
} catch (error) {
  process.stderr.write(`UI harness: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
