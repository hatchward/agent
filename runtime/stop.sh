#!/bin/sh
# hatchward/stop: kill the agent's processes before the learn step (stop.py).
# Never resolve privileged executables through the writable agent home.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset PYTHONPATH PYTHONHOME ENV BASH_ENV
set -eu
[ -f /run/hatchward/ready ]
# As the agent's user: the kernel then lets it signal the agent's processes only.
exec /usr/bin/setpriv --reuid=1000 --regid=1000 --clear-groups --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs /usr/bin/python3 -I /usr/local/lib/hatchward/runtime/stop.py
