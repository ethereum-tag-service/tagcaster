#!/usr/bin/env bash
# tc-metrics.sh - Live Prometheus metrics from tagcaster-processor
# Fetches metrics from port 9092

set -euo pipefail

METRICS_PORT="${TAGCASTER_METRICS_PORT:-9092}"
METRICS_URL="http://localhost:$METRICS_PORT/metrics"

show_help() {
    cat << EOF
tc-metrics.sh - View Prometheus metrics from tagcaster-processor

Usage: $(basename "$0") [OPTIONS] [FILTER]

Options:
    --raw           Show raw Prometheus output
    --watch         Refresh every 2 seconds
    --help, -h      Show this help

Filter:
    Optional grep pattern to filter metrics (e.g., "jobs_pending", "batch")

Examples:
    $(basename "$0")                    # Show formatted metrics
    $(basename "$0") --raw              # Show raw Prometheus format
    $(basename "$0") jobs               # Filter metrics containing "jobs"
    $(basename "$0") --watch batch      # Watch batch-related metrics
EOF
}

format_metrics() {
    local filter="${1:-}"

    echo "=== Tagcaster Metrics (port $METRICS_PORT) ==="
    echo ""

    local metrics
    if ! metrics=$(curl -s "$METRICS_URL" 2>/dev/null); then
        echo "Error: Cannot connect to metrics endpoint"
        echo "Is tagcaster-processor running?"
        exit 1
    fi

    if [[ -n "$filter" ]]; then
        metrics=$(echo "$metrics" | grep -i "$filter" || true)
    fi

    # Filter out comments and empty lines, format nicely
    echo "$metrics" | grep -v '^#' | grep -v '^$' | while read -r line; do
        # Split metric name and value
        local name value
        name=$(echo "$line" | sed 's/{.*//' | sed 's/ .*//')
        value=$(echo "$line" | awk '{print $NF}')

        # Format labels if present
        if [[ "$line" == *"{"* ]]; then
            local labels
            labels=$(echo "$line" | sed 's/.*{\(.*\)}.*/\1/')
            printf "%-50s %s {%s}\n" "$name" "$value" "$labels"
        else
            printf "%-50s %s\n" "$name" "$value"
        fi
    done
}

raw_metrics() {
    local filter="${1:-}"

    if ! curl -s "$METRICS_URL" 2>/dev/null; then
        echo "Error: Cannot connect to metrics endpoint" >&2
        exit 1
    fi | if [[ -n "$filter" ]]; then
        grep -i "$filter" || true
    else
        cat
    fi
}

# Parse arguments
RAW=false
WATCH=false
FILTER=""

while [[ $# -gt 0 ]]; do
    case $1 in
        --raw)
            RAW=true
            shift
            ;;
        --watch|-w)
            WATCH=true
            shift
            ;;
        --help|-h)
            show_help
            exit 0
            ;;
        *)
            FILTER="$1"
            shift
            ;;
    esac
done

# Execute
if $WATCH; then
    while true; do
        clear
        if $RAW; then
            raw_metrics "$FILTER"
        else
            format_metrics "$FILTER"
        fi
        echo ""
        echo "Refreshing every 2s... (Ctrl+C to stop)"
        sleep 2
    done
else
    if $RAW; then
        raw_metrics "$FILTER"
    else
        format_metrics "$FILTER"
    fi
fi
