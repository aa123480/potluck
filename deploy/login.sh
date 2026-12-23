#!/bin/sh
# Run once inside the tailscale container: prints a link and waits until you approve it.
# (The container's normal start gives up on an unapproved link after a minute.)
mkdir -p /var/run/tailscale
tailscaled --tun=userspace-networking --statedir=/var/lib/tailscale >/dev/null 2>&1 &
sleep 2
tailscale up --hostname=potluck && echo "Approved."
kill $!
wait
