#!/usr/bin/env bash

load_dotenv() {
  local root_dir="$1"
  local env_file="${2:-$root_dir/.env}"

  if [[ ! -f "$env_file" ]]; then
    return 0
  fi

  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    export "$line"
  done < <(
    node -e '
      const fs = require("node:fs");
      const dotenv = require("dotenv");
      const envFile = process.argv[1];
      const parsed = dotenv.parse(fs.readFileSync(envFile));

      for (const [key, value] of Object.entries(parsed)) {
        process.stdout.write(`${key}=${value}\n`);
      }
    ' "$env_file"
  )
}
