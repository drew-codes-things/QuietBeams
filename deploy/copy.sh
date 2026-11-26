#!/bin/sh
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: deploy/copy.sh DESTINATION_DIRECTORY [FILE_LIST]" >&2
  exit 2
fi
here=$(cd "$(dirname "$0")/.." && pwd)
destination=$1
list=${2:-$here/deploy/files.txt}
mkdir -p "$destination"
while IFS= read -r file; do
  mkdir -p "$destination/$(dirname "$file")"
  cp "$here/$file" "$destination/$file"
done < "$list"
echo "copied $(wc -l < "$list") files to $destination"
