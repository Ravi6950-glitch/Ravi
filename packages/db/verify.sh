#!/usr/bin/env bash
# Checks the invariants the money path depends on, against a real Postgres.
#
# These are enforced in SQL rather than in application code, so they have to be
# tested against a server. This script covers the single-connection invariants
# and is handy for checking a freshly provisioned database from the shell.
#
# It deliberately does NOT test concurrency; see the note further down.
#
#   DATABASE_URL=postgres://... packages/db/verify.sh
#   packages/db/verify.sh --scratch      # make and drop a throwaway database
set -uo pipefail
cd "$(dirname "$0")/../.."

fails=0
ok()   { printf '  \033[32mok\033[0m   %s\n' "$1"; }
bad()  { printf '  \033[31mFAIL\033[0m %s\n' "$1"; fails=$((fails+1)); }
check(){ # check <description> <expected> <sql>
  local got; got=$(psql "$DB" -tAc "$3" 2>&1 | tr -d '[:space:]')
  if [ "$got" = "$2" ]; then ok "$1"; else bad "$1 (expected '$2', got '$got')"; fi
}

if [ "${1:-}" = "--scratch" ]; then
  : "${PGHOST:=/tmp}" ; : "${PGPORT:=55432}" ; : "${PGUSER:=postgres}"
  export PGHOST PGPORT PGUSER
  SCRATCH="ravi_verify_$$"
  psql -q -c "CREATE DATABASE $SCRATCH" || exit 1
  DB="postgresql:///$SCRATCH"
  trap 'psql -q -c "DROP DATABASE IF EXISTS $SCRATCH" >/dev/null 2>&1' EXIT
else
  DB="${DATABASE_URL:?set DATABASE_URL, or pass --scratch}"
fi

psql "$DB" -v ON_ERROR_STOP=1 -q -f packages/db/001_schema.sql     || exit 1
psql "$DB" -v ON_ERROR_STOP=1 -q -f packages/db/002_auth_demo.sql || exit 1
echo "schema loaded"

# A workspace to post against.
WS=$(psql "$DB" -tAc \
  "SELECT workspace_id FROM provision_workspace('+919000000001','Verify Co',2000)" | tr -d '[:space:]')
[ -n "$WS" ] || { bad "provision_workspace returned nothing"; exit 1; }

echo
echo "provisioning"
check "welcome coins land in the wallet"        "2000" \
  "SELECT balance_paise FROM wallet WHERE workspace_id='$WS'"
check "signing in again returns the same workspace" "f" \
  "SELECT created FROM provision_workspace('+919000000001','Verify Co',2000)"
check "the welcome bonus is granted exactly once" "1" \
  "SELECT count(*) FROM wallet_entry WHERE workspace_id='$WS' AND kind='welcome_bonus'"

echo
echo "ledger"
check "a top-up raises the balance"             "7000" \
  "SELECT post_wallet_entry('$WS','t1','recharge',5000)"
check "a debit lowers it"                       "6500" \
  "SELECT post_wallet_entry('$WS','d1','call_debit',-500)"
check "the ledger sums to the balance"          "t" \
  "SELECT (SELECT sum(amount_paise) FROM wallet_entry WHERE workspace_id='$WS')
        = (SELECT balance_paise FROM wallet WHERE workspace_id='$WS')"
check "a repeat of the same key is a no-op"     "6500" \
  "SELECT post_wallet_entry('$WS','t1','recharge',5000)"
check "and left only one entry for that key"    "1" \
  "SELECT count(*) FROM wallet_entry WHERE idempotency_key='t1'"

echo
echo "refusals"
got=$(psql "$DB" -tAc "SELECT post_wallet_entry('$WS','d3','call_debit',-999999)" 2>&1)
case "$got" in
  *INSUFFICIENT_BALANCE*) ok "an overdraft is refused by name, not by a constraint blowing up";;
  *ERROR*)                bad "an overdraft failed, but not cleanly: $got";;
  *)                      bad "an overdraft was ALLOWED (got '$got')";;
esac
check "the balance survived the refused debit"  "6500" \
  "SELECT balance_paise FROM wallet WHERE workspace_id='$WS'"

# A row-level trigger never fires if no row matches, so these must target a row
# that is definitely there, or the test passes without proving anything.
check "there is a row to try this against"      "1" \
  "SELECT count(*) FROM wallet_entry WHERE idempotency_key='t1'"
for op in "UPDATE wallet_entry SET amount_paise=1 WHERE idempotency_key='t1'" \
          "DELETE FROM wallet_entry WHERE idempotency_key='t1'"; do
  got=$(psql "$DB" -tAc "$op" 2>&1)
  case "$got" in
    *append-only*) ok "the ledger refuses ${op%% *}";;
    *)             bad "the ledger allowed ${op%% *} (got '$got')";;
  esac
done

echo
# Concurrency is NOT checked here. It was, with twenty parallel psql processes,
# and it passed against the broken check-before-lock ordering it was meant to
# catch: connection startup staggers the processes enough that each one sees the
# previous commit, so nothing ever overlaps. A check that passes against the bug
# is worse than no check, so it lives in packages/db/test/wallet.test.js
# instead, where the connections are opened and warmed before anything fires.
echo "concurrency: see packages/db/test/wallet.test.js (needs truly overlapping"
echo "             connections, which parallel psql processes do not give)"

echo
if [ "$fails" = "0" ]; then echo "all invariants hold"; else echo "$fails failed"; fi
exit $((fails > 0))
