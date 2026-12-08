#!/bin/sh
# Reload an Admin gateway whose nginx still points at old container addresses (rest/auth recreated): 502 on its REST route.
for pair in prod:55544 staging:55444; do
  env=${pair%%:*}; port=${pair##*:}; gw=lipidomic-admin-$env-gateway-1
  code=$(curl -s -o /dev/null -m 10 -w "%{http_code}" "http://127.0.0.1:$port/rest/v1/")
  if [ "$code" = 502 ] || [ "$code" = 000 ]; then
    echo "$env gateway answered $code; reloading nginx"
    docker exec "$gw" nginx -s reload
  fi
done
