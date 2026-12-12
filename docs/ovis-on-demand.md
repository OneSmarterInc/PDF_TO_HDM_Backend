# Ovis on-demand loading

Rebuild and redeploy the **Ovis container image** from `deploy/ovis`. Restarting
the existing image or redeploying only the portal backend will not apply this change.
The existing eager Ovis container must be replaced, not left running alongside it.

The gateway listens on loopback port 8085, as before. The llama-server child uses
loopback port 8086, which must be free. It starts only on a valid inference request.
`/health` and `/v1/models` describe gateway availability and never load weights.
`/health` includes `modelLoaded` to distinguish idle from loaded state.

`OVIS_IDLE_SECONDS` defaults to **60** in the Ovis container (allowed: 1–3600).
No new environment variable is required. A shorter value releases idle memory
sooner but increases cold starts. Active and queued requests prevent idle unload.
The child process exits on idle unload so native CPU/GPU allocations are released.
One inference is served at a time to limit concurrent context memory.

The gateway supports the portal's non-streaming `/v1/chat/completions` requests.
Model weights, projector, prompt and extraction settings are unchanged. Allow
up to 120 seconds for a cold model load plus 60 seconds for inference; callers
and infrastructure timeouts must accommodate that if local Ovis is used.
The default local Ovis client timeout is 180 seconds; explicit caller overrides
still take precedence. External API client timeouts are unchanged.

**RapidOCR is unchanged**, including persistent model reuse. This change reduces
idle Ovis memory, not the RAM required by active inference. An OOM kill is still
possible if active workloads exceed the task limit.

The production portal currently bypasses local Ovis (`ovisDeployment` returns no
local origin in production). This change does not enable it or change two-reader
mode. If no other client uses Ovis, the gateway will stay idle without weights.

Validation: `python -m unittest discover -s test -p test_ovis_lifecycle.py` uses a
small HTTP subprocess to verify lazy startup, health checks, reuse, unload,
reload, shutdown and error forwarding. Real weight loading and AWS peak memory
must be verified after deploying the rebuilt image.
