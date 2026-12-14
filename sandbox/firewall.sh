#!/bin/sh
# Sandboxes reach the internet (npm, pip) but not this host, the cloud metadata service or private networks.
set -e
docker network inspect tabshell >/dev/null 2>&1 || docker network create --driver bridge \
  --subnet 172.30.0.0/24 -o com.docker.network.bridge.name=tabshell0 -o com.docker.network.bridge.enable_icc=false tabshell
iptables -N TABSHELL 2>/dev/null || iptables -F TABSHELL
for net in 100.64.0.0/10 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16; do
  iptables -A TABSHELL -d "$net" -j DROP
done
iptables -A TABSHELL -j RETURN
iptables -C DOCKER-USER -i tabshell0 -j TABSHELL 2>/dev/null || iptables -I DOCKER-USER -i tabshell0 -j TABSHELL
iptables -C INPUT -i tabshell0 -j DROP 2>/dev/null || iptables -I INPUT -i tabshell0 -j DROP
