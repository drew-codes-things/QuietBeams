#!/bin/sh
set -eu
if [ "$#" -ne 1 ]; then
  echo "usage: deploy/copy.sh DESTINATION_DIRECTORY" >&2
  exit 2
fi
here=$(cd "$(dirname "$0")/.." && pwd)
destination=$1
mkdir -p "$destination"
while IFS= read -r file; do
  mkdir -p "$destination/$(dirname "$file")"
  cp "$here/$file" "$destination/$file"
done < "$here/deploy/files.txt"
echo "copied $(wc -l < "$here/deploy/files.txt") files to $destination"
