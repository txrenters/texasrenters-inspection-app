#!/usr/bin/env bash
#
# Holds a release's images until CI has passed on the release's commit.
#
# Publishing started the moment a release was published and waited on nothing:
# 6 of the 8 releases v2.5.364 to v2.5.371 had images on the server before
# main's tests had finished (whole-project review, finding 7, 2026-12-18).
#
#   0  CI passed on this commit, or never ran on it (see below)
#   1  CI failed or was cancelled on this commit, or did not finish in time
#
# Reads the CI workflow's `push` runs for the commit. A pull request's run is
# not accepted in its place: it tested the branch, and main is what ships.
#
# Needs: gh, GH_TOKEN, REPOSITORY (owner/name), COMMIT (the release's commit).
# Optional: CI_WORKFLOW (ci.yml), WAIT_SECONDS (2700), POLL_SECONDS (30),
#           NO_RUN_GRACE_SECONDS (180).
set -euo pipefail

: "${REPOSITORY:?}" "${COMMIT:?}"
workflow="${CI_WORKFLOW:-ci.yml}"
wait_seconds="${WAIT_SECONDS:-2700}"
poll_seconds="${POLL_SECONDS:-30}"
# CI only runs on a push that touches what it tests. A commit that changes
# nothing but, say, a document never gets a run, and waiting 45 minutes for one
# would hold every such release for nothing. A run is listed within seconds of
# the push, and a release is published after it, so three minutes without one
# means there will not be one.
no_run_grace="${NO_RUN_GRACE_SECONDS:-180}"

waited=0
while :; do
  # Newest first. A re-run keeps its run and moves it back to `in_progress`.
  if ! run="$(gh api "repos/${REPOSITORY}/actions/workflows/${workflow}/runs?head_sha=${COMMIT}&event=push&per_page=1" \
    --jq '.workflow_runs[0] // {} | [.status // "none", .conclusion // "none", .html_url // ""] | @tsv')"; then
    # Not a verdict either way: asked again until the time runs out.
    run=$'unreadable\tnone\t'
  fi
  IFS=$'\t' read -r status conclusion url <<<"${run}"

  case "${status}" in
    completed)
      if [ "${conclusion}" = "success" ]; then
        echo "CI passed on ${COMMIT}: ${url}"
        exit 0
      fi
      echo "::error title=Images not published::CI ended '${conclusion}' on ${COMMIT} (${url}). Re-run it; when it passes, re-run this workflow."
      exit 1
      ;;
    none)
      if [ "${waited}" -ge "${no_run_grace}" ]; then
        echo "::warning title=No CI run for this commit::${COMMIT} has no CI run on main after ${waited}s: it changed nothing CI tests. Publishing."
        exit 0
      fi
      ;;
  esac

  if [ "${waited}" -ge "${wait_seconds}" ]; then
    echo "::error title=Images not published::CI on ${COMMIT} is still '${status}' after ${waited}s. When it passes, re-run this workflow."
    exit 1
  fi
  echo "CI on ${COMMIT} is '${status}' after ${waited}s; asking again in ${poll_seconds}s."
  sleep "${poll_seconds}"
  waited=$((waited + poll_seconds))
done
