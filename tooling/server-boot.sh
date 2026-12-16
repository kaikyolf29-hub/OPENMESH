#!/bin/bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$RUNNER_ENVIRONMENT" == github-hosted ]]
sudo useradd --system --user-group --home-dir /var/lib/openmesh --shell /usr/sbin/nologin openmesh
sudo install -d /opt/openmesh
sudo cp -a "$RUNNER_TEMP/pkg/." /opt/openmesh/
sudo chown -R root:root /opt/openmesh
sudo install -m 0755 "$(command -v node)" /opt/openmesh/node
sudo install -m 0644 /opt/openmesh/support/openmesh.service /etc/systemd/system/openmesh.service
sudo install -d /etc/systemd/system/openmesh.service.d
echo -e "[Service]\nEnvironment=PATH=/opt/openmesh:/usr/bin:/bin" | sudo tee /etc/systemd/system/openmesh.service.d/node.conf >/dev/null
sudo systemctl daemon-reload
trap 'sudo systemctl disable --now openmesh' EXIT
sudo systemctl enable --now openmesh
sudo systemctl is-enabled openmesh
admin(){ sudo -u openmesh env OPENMESH_HOME=/var/lib/openmesh /opt/openmesh/node /opt/openmesh/bin.mjs server "$@"; }
wait_ready(){
  for attempt in {1..60}; do if admin grants 2>/dev/null; then return; fi; sleep 1; done
  return 1
}
wait_ready >/dev/null
grant=$(admin publish all-local)
id=$(jq -er .id <<<"$grant")
sudo systemctl restart openmesh
wait_ready | jq -e --arg id "$id" 'any(.[]; .id == $id)' >/dev/null
jq -er .key <<<"$grant" | /opt/openmesh/node --input-type=module -e '
 import {readFileSync} from "node:fs";
 const key=readFileSync(0,"utf8").trim();
 const res=await fetch("http://127.0.0.1:11473/v1/models",{headers:{authorization:"Bearer "+key},redirect:"error"});
 if (!res.ok || !Array.isArray((await res.json()).data)) process.exit(1);
'
admin revoke "$id" >/dev/null
