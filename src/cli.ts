#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { preferredPort, startHarness, type Harness } from './server.js';
import { normalizeUrl } from './settings.js';

const help = `UI harness — inspect a running site at multiple viewport sizes.

Usage: ui-harness [URL] [options]
       ui-harness setup [--proxy-port PORT]
       ui-harness hosts sync [--proxy-port PORT]

  --config PATH  Settings file (default: ./ui-harness.config.json)
  --port PORT    Workspace port (default: stable port derived from the settings file)
  --same-origin  Serve the workspace at /__ui-harness/ and proxy other paths to the target origin
  --allow-framing  With --same-origin: rewrite target X-Frame-Options and CSP frame-ancestors (development only)
  --no-open      Print the workspace URL without opening a browser
  --help         Show this help
  --version      Print the package version

Portless HTTPS (opt-in):
  --portless     Serve the workspace at a named HTTPS URL through Portless
  --name NAME    With --portless: workspace name (default: stable name derived from the project)
  --proxy-port PORT  With --portless: HTTPS proxy port (overrides PORTLESS_PORT and saved setup port; default: 8443)

Examples:
  ui-harness http://localhost:3000
  ui-harness https://myapp.localhost --same-origin --no-open
  ui-harness https://myapp.localhost --portless --name harness.myapp

The workspace serves plain HTTP on localhost; no setup is required.
With --portless, run "ui-harness setup" once in a terminal first: certificate
trust may require an administrator prompt. Workspace launches never prompt.
Start your target application's development server separately.
`;

function showServer(harness: Harness, open: boolean) {
  if (open) {
    const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const browser = spawn(command, [harness.workspaceUrl], { stdio: 'ignore', detached: true });
    browser.on('error', () => process.stderr.write(`Open ${harness.workspaceUrl} in your browser.\n`));
    browser.unref();
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) {
      return;
    }
    stopping = true;
    await harness.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

function workspacePort(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('Port must be a whole number between 1 and 65535.');
  }
  return Number(value);
}

/**
 * 0.2.x served through Portless on 443 by default, keeping proxy state directly in
 * ~/.portless. Setup for the 8443 default keeps it in a subdirectory instead, so a
 * fresh setup does not trigger the hint; ui-harness.port is written by both versions.
 */
function hasPortlessSetup(env: NodeJS.ProcessEnv): Promise<boolean> {
  const directory = env.PORTLESS_STATE_DIR || join(homedir(), '.portless');
  return access(join(directory, 'proxy.port')).then(() => true, () => false);
}

try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24 or newer is required.');
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    config: { type: 'string' }, name: { type: 'string' }, port: { type: 'string' }, portless: { type: 'boolean' }, 'proxy-port': { type: 'string' },
    'no-open': { type: 'boolean' }, 'same-origin': { type: 'boolean' }, 'allow-framing': { type: 'boolean' }, help: { type: 'boolean' }, version: { type: 'boolean' },
  } });
  if (values.help) process.stdout.write(help);
  else if (values.version) {
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${version}\n`);
  } else if (positionals[0] === 'setup' || positionals[0] === 'hosts') {
    const { selectedProxyPort, setupProxy, requireProxy, runPortless } = await import('./portless.js');
    const port = await selectedProxyPort(values['proxy-port']);
    const proxyEnv = { ...process.env, PORTLESS_PORT: String(port) };
    if (positionals[0] === 'setup') {
      if (positionals.length !== 1 || Object.keys(values).some(key => key !== 'proxy-port')) throw new Error('Usage: ui-harness setup [--proxy-port PORT]');
      await setupProxy(proxyEnv);
      process.stdout.write(`HTTPS proxy ready on port ${port}. Saved for future --portless launches.\n`);
    } else {
      if (positionals.length !== 2 || positionals[1] !== 'sync' || Object.keys(values).some(key => key !== 'proxy-port')) {
        throw new Error('Usage: ui-harness hosts sync [--proxy-port PORT]');
      }
      await requireProxy(proxyEnv);
      process.exitCode = await runPortless(['hosts', 'sync'], proxyEnv);
    }
  } else {
    if (positionals.length > 1) {
      throw new Error('Pass one development URL. Use --help for usage.');
    }
    if (values['allow-framing'] && !values['same-origin']) {
      throw new Error('--allow-framing requires --same-origin.');
    }
    if (values.portless && values.port !== undefined) {
      throw new Error('--port does not apply to --portless; use --proxy-port to choose the HTTPS proxy port.');
    }
    if (!values.portless && (values.name !== undefined || values['proxy-port'] !== undefined)) {
      throw new Error(`--${values.name !== undefined ? 'name' : 'proxy-port'} requires --portless.`);
    }
    const explicitPort = workspacePort(values.port);
    const configPath = resolve(values.config || 'ui-harness.config.json');
    const options ={ url: positionals[0], configPath, sameOrigin: values['same-origin'], allowFraming: values['allow-framing'] };
    if (process.env.UI_HARNESS_PORTLESS_CHILD !== '1') {
      // Validate the target before starting a server or checking proxy readiness.
      const url = positionals[0] ?? JSON.parse(await readFile(configPath, 'utf8').catch(error => {
        if (error.code === 'ENOENT') {
          throw new Error('Pass a development URL or use a saved workspace.', { cause: error });
        }
        throw error;
      })).url;
      normalizeUrl(url);
    }
    if (!values.portless) {
      if (await hasPortlessSetup(process.env)) {
        process.stderr.write('Serving over HTTP. For the previous HTTPS workspace, pass --portless (add --proxy-port 443 if your old URL had no port).\n');
      }
      const harness = await startHarness({ ...options, localhost: true,
        port: explicitPort ?? preferredPort(configPath), portFallback: explicitPort === undefined }).catch(error => {
        if (error.code === 'EADDRINUSE' && explicitPort !== undefined) {
          throw new Error(`Port ${explicitPort} is in use. Choose another with --port, or omit it to pick one automatically.`, { cause: error });
        }
        throw error;
      });
      process.stdout.write(`UI harness: ${harness.workspaceUrl}\nSettings: ${configPath}\nPress Ctrl+C to stop.\n`);
      showServer(harness, !values['no-open']);
    } else {
      const { workspaceName, portlessConnection, runPortless, requireProxy, selectedProxyPort, waitForRoute } = await import('./portless.js');
      const port = await selectedProxyPort(values['proxy-port']);
      const proxyEnv = { ...process.env, PORTLESS_PORT: String(port) };
      const name = workspaceName(configPath, values.name);
      if (process.env.UI_HARNESS_PORTLESS_CHILD !== '1') {
        await requireProxy(proxyEnv);
        process.exitCode = await runPortless([
          name, process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2),
        ], { ...proxyEnv, UI_HARNESS_PORTLESS_CHILD: '1', CI: '1' });
      } else {
        const connection = portlessConnection(proxyEnv);
        const harness = await startHarness({ ...options, ...connection });
        // Print the URL only once the proxy serves this workspace at it.
        try {
          await waitForRoute(new URL('api/workspace', `${harness.workspaceUrl.replace(/\/$/, '')}/`).href, port,
            body => { try { return JSON.parse(body).token === harness.token; } catch { return false; } });
        } catch (error) {
          await harness.close();
          throw error;
        }
        process.stdout.write(`UI harness: ${harness.workspaceUrl}\nSettings: ${configPath}\nPress Ctrl+C to stop.\n`);
        showServer(harness, !values['no-open']);
      }
    }
  }
} catch (error) {
  process.stderr.write(`UI harness: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
