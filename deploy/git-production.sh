#!/usr/bin/env bash
# 从独立的 master 检出目录更新现有正式站。用法见 docs/docker-release.md。
set -euo pipefail
umask 077
case "${1:-}" in
  check|publish) action=$1 ;;
  *) echo '用法：bash deploy/git-production.sh check|publish' >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."
if [[ $(git symbolic-ref --short HEAD) != master ]]; then
  echo '请在正式站专用的 master 源码目录中运行。' >&2
  exit 1
fi
# 锁覆盖拉取、构建与切换；release.py 另有正式站发布/回退锁。
exec 9>"$(git rev-parse --git-dir)/production-update.lock"
flock -n 9 || { echo '已有 Git 更新进行中。' >&2; exit 1; }
if [[ -n $(git status --porcelain --untracked-files=normal) ]]; then
  echo '源码目录有本地改动，请先检查 git status。' >&2
  exit 1
fi
git pull --ff-only origin master
commit=$(git rev-parse HEAD)
if [[ $commit != "$(git rev-parse FETCH_HEAD)" ]]; then
  echo '本地有未推送提交，不能作为远端 master 发布。' >&2
  exit 1
fi

container=my-order
backups=/www/backup/my-order/releases
if [[ $action == publish ]]; then
  running=$(docker inspect --type container --format '{{.State.Running}}' "$container")
  label=$(docker inspect --type container --format '{{index .Config.Labels "com.my-order.release"}}' "$container")
  if [[ $running == true && $label =~ ^[0-9]{17}-[a-f0-9]{6}$ && -f $backups/$label/git-commit ]] &&
     [[ $(cat "$backups/$label/git-commit") == "$commit" ]]; then
    echo "正式站已运行 $commit"
    exit 0
  fi
fi

build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT
git archive "$commit" | tar -x -C "$build"
image=$(docker inspect --type container --format '{{.Image}}' "$container")
echo "构建 Git 提交 $commit"
docker run --rm --mount "type=bind,src=$build,dst=/work" -w /work \
  --entrypoint sh "$image" -ec 'npm ci --include=dev --no-audit --no-fund && npm run release:pack'
archives=("$build"/releases/my-order-*.tar.gz)
if [[ ${#archives[@]} != 1 || ! -f ${archives[0]} ]]; then
  echo '未找到唯一发布包。' >&2
  exit 1
fi
archive=${archives[0]}
digest=$(cut -d ' ' -f1 "$archive.sha256")
python3 "$build/deploy/release.py" --project /www/wwwroot/my-order --container "$container" \
  --database my_order --backups "$backups" "$action" "$archive" --sha256 "$digest"
if [[ $action == publish ]]; then
  release_id=${archive##*/my-order-}
  release_id=${release_id%.tar.gz}
  printf '%s\n' "$commit" > "$backups/$release_id/git-commit.tmp"
  mv "$backups/$release_id/git-commit.tmp" "$backups/$release_id/git-commit"
fi
