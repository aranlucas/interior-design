#!/bin/sh
case "$1" in
exhaustive_matcher|matches_importer) exec colmap "$@" --SiftMatching.cpu_brute_force_matcher 1 ;;
*) exec colmap "$@" ;;
esac
