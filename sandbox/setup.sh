#!/bin/sh
# Run as root on the sandbox host from a copy of this directory: sh setup.sh
set -e
apt-get install -y -qq docker.io caddy >/dev/null
install -d /opt/tab-shell /srv/tab-shell/users
install -m 755 firewall.sh /opt/tab-shell/firewall.sh
install -m 644 server.py /opt/tab-shell/server.py
[ -f /etc/tab-shell.env ] || { umask 077; echo "SANDBOX_TOKEN=$(openssl rand -hex 32)" > /etc/tab-shell.env; }
docker build -q -t tab-audio-shell .
install -m 644 tab-shell.service /etc/systemd/system/tab-shell.service
install -m 644 Caddyfile /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now tab-shell
systemctl restart tab-shell caddy
