#!/usr/bin/env bash
# tc-queue-depth.sh - Show tag job and signed request counts by status
# Queries the Tagcaster database directly: tag_jobs by status, and the direct
# submitter's signed_requests by status (prefixed "req:").

set -euo pipefail

# Database connection: the same DB_* variables and defaults as the processor
DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5434}"
DB_NAME="${DB_NAME:-tagcaster}"
DB_USER="${DB_USER:-tagcaster}"
if [[ -n "${DB_PASSWORD:-}" ]]; then
    export PGPASSWORD="$DB_PASSWORD"
fi

show_help() {
    cat << EOF
tc-queue-depth.sh - Show tag job and signed request counts by status

Usage: $(basename "$0") [OPTIONS]

Options:
    --watch         Refresh every 5 seconds
    --json          Output as JSON
    --help, -h      Show this help

Environment Variables (same as the processor):
    DB_HOST         Database host (default: localhost)
    DB_PORT         Database port (default: 5434)
    DB_NAME         Database name (default: tagcaster)
    DB_USER         Database user (default: tagcaster)
    DB_PASSWORD     Database password

Examples:
    $(basename "$0")              # Show current queue depth
    $(basename "$0") --watch      # Watch queue depth
    $(basename "$0") --json       # Output as JSON
EOF
}

query_depth() {
    local query="
        SELECT label, count, oldest, newest FROM (
            SELECT
                status AS label,
                COUNT(*) AS count,
                MIN(created_at) AS oldest,
                MAX(created_at) AS newest,
                CASE status
                    WHEN 'PENDING' THEN 1
                    WHEN 'SUBMITTED' THEN 2
                    WHEN 'CONFIRMED' THEN 3
                    WHEN 'FAILED_RETRY' THEN 4
                    WHEN 'FAILED_FINAL' THEN 5
                    WHEN 'SKIPPED' THEN 6
                    ELSE 7
                END AS ord
            FROM tag_jobs
            GROUP BY status
            UNION ALL
            SELECT
                'req:' || status AS label,
                COUNT(*) AS count,
                MIN(created_at) AS oldest,
                MAX(created_at) AS newest,
                10 + CASE status
                    WHEN 'SIGNED' THEN 1
                    WHEN 'BROADCAST' THEN 2
                    WHEN 'PARKED' THEN 3
                    WHEN 'CONFIRMED' THEN 4
                    WHEN 'EXPIRED' THEN 5
                    ELSE 6
                END AS ord
            FROM signed_requests
            GROUP BY status
        ) depth
        ORDER BY ord
    "

    local result
    local stderr_file
    stderr_file=$(mktemp)
    trap "rm -f '$stderr_file'" RETURN

    if ! result=$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -t -A -F '|' -c "$query" 2>"$stderr_file"); then
        echo "DB_ERROR" >&2
        cat "$stderr_file" >&2
        return 1
    fi

    echo "$result"
}

format_output() {
    echo "=== Tag Job Queue Depth ==="
    echo ""
    printf "%-14s %8s %20s %20s\n" "STATUS" "COUNT" "OLDEST" "NEWEST"
    printf "%-14s %8s %20s %20s\n" "------" "-----" "------" "------"

    local total=0
    while IFS='|' read -r status count oldest newest; do
        if [[ -n "$status" ]]; then
            printf "%-14s %8s %20s %20s\n" "$status" "$count" "${oldest:0:19}" "${newest:0:19}"
            if [[ "$status" != req:* ]]; then
                total=$((total + count))
            fi
        fi
    done

    echo ""
    printf "%-14s %8s\n" "TOTAL JOBS" "$total"
}

json_output() {
    echo "{"
    echo '  "timestamp": "'$(date -u +%Y-%m-%dT%H:%M:%SZ)'",'
    echo '  "queues": {'

    local first=true
    while IFS='|' read -r status count oldest newest; do
        if [[ -n "$status" ]]; then
            if ! $first; then echo ","; fi
            first=false
            echo -n "    \"$status\": {\"count\": $count, \"oldest\": \"${oldest:-null}\", \"newest\": \"${newest:-null}\"}"
        fi
    done

    echo ""
    echo "  }"
    echo "}"
}

# Parse arguments
WATCH=false
JSON=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --watch|-w)
            WATCH=true
            shift
            ;;
        --json|-j)
            JSON=true
            shift
            ;;
        --help|-h)
            show_help
            exit 0
            ;;
        *)
            shift
            ;;
    esac
done

# Execute
if $WATCH; then
    while true; do
        clear
        if result=$(query_depth 2>&1); then
            if $JSON; then
                echo "$result" | json_output
            else
                echo "$result" | format_output
            fi
        else
            echo "Error: Cannot connect to database" >&2
            echo "$result" >&2
        fi
        echo ""
        echo "Refreshing every 5s... (Ctrl+C to stop)"
        sleep 5
    done
else
    if ! result=$(query_depth 2>&1); then
        echo "Error: Cannot connect to database" >&2
        echo "Details: $result" >&2
        exit 1
    fi

    if [[ -z "$result" ]]; then
        echo "Queue is empty (0 jobs in any status)"
        exit 0
    fi

    if $JSON; then
        echo "$result" | json_output
    else
        echo "$result" | format_output
    fi
fi
