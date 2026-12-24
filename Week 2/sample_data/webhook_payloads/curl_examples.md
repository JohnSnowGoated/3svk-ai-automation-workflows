# Sample `curl` Commands for `doPost(e)` / `doGet(e)` Testing

Replace `<WEB_APP_URL>` with your deployed Google Apps Script Web App URL (`Deploy -> New deployment -> Web app`) and `<WEBHOOK_SHARED_TOKEN>` with the secret stored in `Project Settings -> Script Properties`.

Note: Apps Script Web Apps do not expose custom HTTP headers inside `doPost(e)`, so pass the shared secret via `payload.webhook_token` or `?token=<WEBHOOK_SHARED_TOKEN>`.

## 1. Health check (`doGet`)
```bash
curl -L "<WEB_APP_URL>"
```

## 2. Partner reply (`SYN-01`: `DISPATCHED` -> `REPLIED`)
```bash
curl -L -X POST "<WEB_APP_URL>" \
  -H "Content-Type: application/json" \
  -d @sample_data/webhook_payloads/partner_reply.json
```

## 3. Meeting booked (`SYN-03`: `DISPATCHED` -> `MEETING_BOOKED`)
```bash
curl -L -X POST "<WEB_APP_URL>" \
  -H "Content-Type: application/json" \
  -d @sample_data/webhook_payloads/meeting_booked.json
```

## 4. Hard bounce (`SYN-04`: `DISPATCHED` -> `BOUNCED`)
```bash
curl -L -X POST "<WEB_APP_URL>" \
  -H "Content-Type: application/json" \
  -d @sample_data/webhook_payloads/bounce.json
```

## 5. Replay test (re-send `EVT-20261224-0001` -> expects `DUPLICATE_IGNORED`)
```bash
curl -L -X POST "<WEB_APP_URL>" \
  -H "Content-Type: application/json" \
  -d @sample_data/webhook_payloads/partner_reply.json
```

## 6. Unauthorized token test (expects `http_status: 401`)
```bash
curl -L -X POST "<WEB_APP_URL>" \
  -H "Content-Type: application/json" \
  -d '{"webhook_token":"wrong-token","event_id":"EVT-BAD","event_type":"partner_reply","source_lead_id":"SYN-01"}'
```
