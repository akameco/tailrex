# Security Policy

`rex-web` gives anyone who can reach it access to terminal sessions on your Mac.

## Supported Deployment

- Always bind to `127.0.0.1` (the default) and expose only to your private tailnet via `tailscale serve`.
- Never expose the server to the public internet (do not use `tailscale funnel` or port forwarding).
- Keep `REX_WEB_FRAME_ORIGINS` empty unless you explicitly trust an embedding origin such as your own browser extension.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories on this repository rather than opening a public issue. Include steps to reproduce and the impact.
