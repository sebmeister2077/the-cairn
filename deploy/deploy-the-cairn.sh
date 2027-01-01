#!/usr/bin/env bash
# Build and start one commit of the ingest API.
# Installed root-owned as /usr/local/sbin/deploy-the-cairn; the `deploy` user may
# run it through sudo and nothing else.
#
# Trust boundary: the caller only chooses a commit, which must already be on
# main. Repository code runs inside the image build and the container, never on
# the host, which is why compose.yaml is read from /etc/the-cairn and not from
# the checkout.
#
# GitHub Actions logs are public, so application logs must never be printed here.
set -euo pipefail

readonly REPO_URL=https://github.com/sebmeister2077/extract-VS-waypoints.git
readonly CONFIG_DIR=/etc/the-cairn
readonly STATE_DIR=/var/lib/the-cairn
readonly SOURCE_DIR=$STATE_DIR/source
readonly IMAGE=the-cairn-api
readonly CONTAINER=the-cairn-ingest

die() {
    echo "deploy-the-cairn: $*" >&2
    exit 1
}

start_version() {
    IMAGE_TAG=$1 docker compose \
        --project-directory "$CONFIG_DIR" \
        --file "$CONFIG_DIR/compose.yaml" \
        up --detach --wait --wait-timeout 240
}

fetch_source() {
    local sha=$1

    # Full history is >2 GB; fetch file contents only for backend/ at this commit.
    if [[ ! -d $SOURCE_DIR/.git ]]; then
        git clone --quiet --filter=blob:none --no-checkout --single-branch \
            --branch main "$REPO_URL" "$SOURCE_DIR"
    fi
    cd "$SOURCE_DIR"
    git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main
    git merge-base --is-ancestor "$sha" refs/remotes/origin/main 2>/dev/null \
        || die "$sha is not a commit on main"
    git sparse-checkout set --cone backend
    git checkout --quiet --force --detach "$sha"
    git clean -ffdqx
}

main() {
    local sha=${1:-} previous tag

    [[ $EUID -eq 0 ]] || die "must run as root"
    [[ $# -eq 1 && $sha =~ ^[0-9a-f]{40}$ ]] || die "usage: deploy-the-cairn <full commit sha>"
    [[ -f $CONFIG_DIR/compose.yaml ]] || die "$CONFIG_DIR/compose.yaml is missing"
    [[ -f $CONFIG_DIR/ingest.env ]] || die "$CONFIG_DIR/ingest.env is missing"

    install -d -m 700 "$STATE_DIR"
    exec 9>"$STATE_DIR/deploy.lock"
    flock --wait 900 9 || die "another deployment is still running"

    echo "Fetching $sha"
    fetch_source "$sha"

    echo "Building $IMAGE:$sha"
    docker build --pull --file "$SOURCE_DIR/backend/Dockerfile.server" \
        --tag "$IMAGE:$sha" "$SOURCE_DIR/backend"

    previous=$(docker inspect --format '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || true)
    previous=${previous##*:}

    echo "Starting $sha"
    if ! start_version "$sha"; then
        (umask 077; docker logs "$CONTAINER" >"$STATE_DIR/failed-deploy.log" 2>&1) || true
        echo "New version did not become healthy; its log is in $STATE_DIR/failed-deploy.log on the server" >&2
        if [[ -n $previous && $previous != "$sha" ]]; then
            echo "Rolling back to $previous" >&2
            start_version "$previous" || die "rollback failed as well: the ingest API is DOWN"
            die "deployment failed, rolled back to $previous"
        fi
        die "deployment failed, no earlier version to roll back to"
    fi

    # Lets a plain `docker compose` in $CONFIG_DIR act on the running version.
    printf 'IMAGE_TAG=%s\n' "$sha" >"$CONFIG_DIR/.env"

    # Keep this image and the previous one for rollback.
    while read -r tag; do
        [[ $tag == "$sha" || $tag == "$previous" ]] && continue
        docker image rm "$IMAGE:$tag" >/dev/null || true
    done < <(docker image ls "$IMAGE" --format '{{.Tag}}')

    echo "Deployed $sha"
}

main "$@"
