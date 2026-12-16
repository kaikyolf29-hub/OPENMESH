#!/bin/bash
set -euo pipefail
# Run in an ephemeral Linux CI VM with no host port mappings.
work=$(mktemp -d)
trap 'docker rm -f om-test om-tls >/dev/null 2>&1 || true; docker network rm om-private >/dev/null 2>&1 || true' EXIT
docker network create --internal --subnet 172.29.21.0/24 om-private
mkdir -p "$work/profile/ignis/dados/motores"
chmod 700 "$work/profile"
cp -r "$RUNNER_TEMP/fixture/motors" "$work/profile/ignis/dados/motores/b12271"
echo '{"host":"172.29.21.2","port":11473}' > "$work/profile/server.json"
docker run -d --name om-test --network om-private --ip 172.29.21.2 -e OPENMESH_HOME=/data \
  -v "$work/profile:/data" -v "$RUNNER_TEMP/pkg:/app:ro" -v "$RUNNER_TEMP/fixture:/models:ro" node:24-bookworm /app/om server start
admin(){ docker exec om-test /app/om server "$@"; }
for try in {1..40}; do if admin grants >/dev/null 2>&1; then break; fi; sleep 1; done
admin import /models/Qwen3-0.6B-Q8_0.gguf >/dev/null
admin engine linux-cpu >/dev/null
export OM_TEST_KEY
OM_TEST_KEY=$(admin publish all-local | jq -er .key)
echo "::add-mask::$OM_TEST_KEY"
printf 'https://om-tls {\n tls internal\n reverse_proxy 172.29.21.2:11473\n}\n' > "$work/Caddyfile"
docker run -d --name om-tls --network om-private -v "$work/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2
for try in {1..20}; do if docker cp om-tls:/data/caddy/pki/authorities/local/root.crt "$work/root.crt" 2>/dev/null; then break; fi; sleep 1; done
docker run --rm --network om-private -e OM_TEST_KEY -e NODE_EXTRA_CA_CERTS=/root.crt -v "$work/root.crt:/root.crt:ro" node:24-bookworm node --input-type=module -e '
 const base="https://om-tls/v1";
 const headers={authorization:"Bearer "+process.env.OM_TEST_KEY,"content-type":"application/json"};
 if((await fetch(base+"/models")).status!==401)throw Error("auth");
 const {data}=await (await fetch(base+"/models",{headers})).json();
 const reply=await fetch(base+"/chat/completions",{method:"POST",headers,body:JSON.stringify({model:data[0].id,messages:[{role:"user",content:"Hello /no_think"}],max_tokens:48})});
 if(!reply.ok||!(await reply.json()).choices[0].message.content)throw Error("chat");'
