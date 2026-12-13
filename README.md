# UI harness

Inspect a development website in interactive desktop, tablet, and mobile viewports
side by side. One screenshot of the workspace shows the layout at every viewport,
so an agent does not resize, reload, and capture once per size. Agents use their
existing browser tools; no agent skill installation is required.

![The avatars example in UI harness at five viewports from 390 to 1280 pixels wide](docs/images/Example_viewports.png)

## Install

Run it once with `pnpx @serenematt/ui-harness`, or pin it in the project:

```sh
pnpm add -D -E @serenematt/ui-harness
```

```json
{ "scripts": { "harness": "ui-harness https://myapp.localhost" } }
```

## Run

Start the target application's development server, then from its project directory:

```sh
pnpx @serenematt/ui-harness https://your-app --no-open
```

The CLI prints the workspace URL, `http://localhost:<port>`. The port stays the same
for a settings file unless it is busy; `--port` picks one. No setup is required.

## HTTPS with Portless

Pass `--portless` to serve the workspace at a named HTTPS URL such as
`https://harness.myapp.localhost:8443`. Run `pnpx @serenematt/ui-harness setup` once
in a terminal first; certificate trust may ask for administrator approval.

Upgrading from 0.2.x, where Portless was the default: add `--portless`, plus
`--proxy-port 443` if your workspace URL had no port.

## Blank previews

A blank preview means the target is down or forbids framing. Check that the target
server is running, then either:

- Relax its development-only `Content-Security-Policy: frame-ancestors` and
  `X-Frame-Options` for the workspace origin, or
- Pass `--same-origin` to proxy the target through the workspace origin. Add
  `--allow-framing` when the target sends `DENY` or `'none'`. Use it only with your
  own development server: the target's scripts can reach the workspace page.

Previews of an HTTPS target that relies on `SameSite=Lax` cookies lose those
cookies in Chromium when framed from the HTTP workspace. Use `--same-origin`.

With `--portless`, if Safari cannot resolve the workspace hostname, keep the
workspace running and run `pnpx @serenematt/ui-harness hosts sync` in another terminal.

## Reference

- [Workspace reference](docs/reference.md): settings file, viewport catalog, proxy
  ports, same-origin mode.

## Origin and license

MIT licensed; the Chromium-derived catalog retains its
upstream notice in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
