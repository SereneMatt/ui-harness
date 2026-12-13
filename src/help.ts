export const help = `Inspect a running site at multiple viewport sizes.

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

Commands:
  setup          Start the Portless HTTPS proxy and trust its certificate. Run once.
  hosts sync     Write each running Portless workspace name to /etc/hosts. Use it when
                 a browser (for example Safari) cannot find a --portless workspace URL.

Examples:
  ui-harness http://localhost:3000
  ui-harness https://myapp.localhost --same-origin --no-open
  ui-harness https://myapp.localhost --portless --name harness.myapp

The workspace serves plain HTTP on localhost; no setup is required.
With --portless, run "ui-harness setup" once in a terminal first: certificate
trust may require an administrator prompt. Workspace launches never prompt.
Start your target application's development server separately.
`;
