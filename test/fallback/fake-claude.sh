#!/bin/sh
cat > /dev/null
case "$FAKE_MODE" in
  version)
    echo 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.50 does not support this model; version 2.1.280 or newer is required."}}' >&2
    exit 1 ;;
  result)
    echo "{\"type\":\"result\",\"is_error\":true,\"subtype\":\"error_during_execution\",\"result\":\"Claude AI usage limit reached|$(( $(date +%s) + 3600 ))\"}"
    exit 1 ;;
  pizza)
    echo 'Sorry, you are all out of pizza for today' >&2
    exit 1 ;;
  ok)
    echo '{"type":"result","result":"정상 답변입니다"}'
    exit 0 ;;
  *)
    echo "Claude AI usage limit reached|$(( $(date +%s) + 7200 ))" >&2
    exit 1 ;;
esac
