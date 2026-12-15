# Editor shell sandbox server

`run_shell`, `write_shell_file`, `copy_media_to_shell` and `import_shell_file` in /video/editor run here first, through the Worker's
`/api/video-editor-shell/*` routes; the browser WebContainer takes over when this server is unavailable.

Each signed-in user gets a Docker container (`tabshell-<hash of Authgear sub>`) from `tab-audio-shell`
(Node 22, FFmpeg, Python 3, Open Slide starter) running as uid 1000 with no capabilities, 512 MiB memory,
1 CPU, 256 PIDs and its own 2 GiB ext4 image (`/srv/tab-shell/images`) loop-mounted at `/srv/tab-shell/users/<user>`. `firewall.sh` blocks the host, private
networks and the cloud metadata service. Idle containers stop after 20 minutes; at most 3 run at once.

Deploy on the host (root): copy this directory, write the starter with
`node sandbox/write-starter.mjs <dir>/starter` from the repo, then `sh setup.sh`.
Setup creates `SANDBOX_TOKEN` in `/etc/tab-shell.env`; store the same value as the Worker secret
`SHELL_SANDBOX_TOKEN`. `SHELL_SANDBOX_URL` in wrangler.jsonc points at the Caddy HTTPS front.
