#!/bin/bash
# shellcheck disable=SC2016 # scripts in single quotes run on the other Mac
# Gets a second Mac ready for Resolver, from this one. Made for the bash and rsync macOS brings.
set -euo pipefail

app='Resolver (Beta).app'
items=(CLAUDE.md settings.json settings.local.json keybindings.json hooks skills commands agents
  plugins docs rules output-styles workflows get-shit-done)

usage() {
  cat <<'E'
Usage: scripts/resolver-computer.sh <ssh-name> [check|rules|app|repos]

Gets another Mac ready for Resolver. Run it on the Mac that already works.

  check   (default) says what is there and what is missing. Only reads.
  rules   copies your Claude rules: CLAUDE.md, settings, hooks, skills, commands, agents, plugins,
          docs, rules, output styles, workflows. Deletes nothing; a file it replaces is kept there
          in ~/Backups/claude-rules. Never copied are sign-ins, chats, .bak and .mcp.json files, and
          what looks like a key in the env of the settings; it names what it leaves out. Any other
          file goes as it is, with a key too if you wrote one into it.
  app     copies Resolver itself. The old one is kept there in ~/Backups/resolver-app.
  repos   clones the projects of ~/Code that are missing there, from the same origin. Never
          touches a folder that exists, never copies an .env.

rules, app and repos show what they will do and wait for a typed yes, so they need a terminal of
your own.
The home folder must have the same path on both Macs: rules and hooks name full paths.
No password, token or file content is shown.

To try it: RESOLVER_COMPUTER_FROM and RESOLVER_COMPUTER_TO name two folders that stand for the two
homes. Then nothing goes over ssh, and Applications lies inside each.
E
}

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

name=${1:-}
what=${2:-check}
case "$name" in
  -h | --help) usage; exit 0 ;;
  '') usage >&2; exit 1 ;;
  check | rules | app | repos)
    [ $# -gt 1 ] || fail "Name the computer first: scripts/resolver-computer.sh <ssh-name> $name"
    ;;
  -* | *[!A-Za-z0-9@._-]*) fail "Not a computer's name: $name" ;;
esac
case "$what" in check | rules | app | repos) ;; *) usage >&2; exit 1 ;; esac

if [ -n "${RESOLVER_COMPUTER_FROM+x}${RESOLVER_COMPUTER_TO+x}" ]; then
  trying=1
  here=${RESOLVER_COMPUTER_FROM:-}
  there=${RESOLVER_COMPUTER_TO:-}
  [ -d "$here" ] && [ -d "$there" ] && [ "$here" != "$there" ] ||
    fail "Set both RESOLVER_COMPUTER_FROM and RESOLVER_COMPUTER_TO to a folder each."
  apps_here=$here/Applications
  apps_there=$there/Applications
  claude_there=$there/.claude/
else
  trying=
  here=$HOME
  apps_here=/Applications
  apps_there=/Applications
  claude_there=$name:.claude/
fi

# Runs a script there. ssh hands one line to a shell, so every word is quoted for that shell; a
# try-out takes the same way.
over_there() {
  local word command=
  for word in /bin/bash -c "$1" resolver "${@:2}"; do
    # This bash leaves a leading ~ as it is, and the shell there would replace it.
    case "$word" in '~'*) command="$command \\" ;; *) command="$command " ;; esac
    command=$command$(printf '%q' "$word")
  done
  if [ -n "$trying" ]; then
    env -i HOME="$there" PATH="$there/bin:/usr/bin:/bin:/usr/sbin:/sbin" /bin/zsh -c "$command"
  else
    ssh -- "$name" "$command"
  fi
}

line() { printf '%-8s %s\n' "$1" "$2"; }

if [ -z "$trying" ]; then
  there=$(over_there 'printf "\n%s\n" "$HOME"' </dev/null | tail -n 1) || true
  [ -n "$there" ] || fail "$name does not answer over ssh."
fi
if [ -n "$trying" ]; then
  # Two folders can't share a path, so their names stand for it.
  same_home=$([ "${here##*/}" = "${there##*/}" ] && echo 1 || true)
else
  same_home=$([ "$here" = "$there" ] && echo 1 || true)
fi

owner_only() {
  # Claude Code sets it in everything an agent runs.
  [ -t 0 ] && [ -z "${CLAUDECODE:-}" ] ||
    fail "$what changes $name. Run it yourself, in a terminal of your own."
  [ -n "$same_home" ] ||
    fail "The home folder is $here here and $there there. Rules and hooks name full paths, so both must be the same."
}

ask() {
  local answer=
  printf '\n%s Type yes: ' "$1"
  read -r answer || true
  [ "$answer" = yes ] || fail "Nothing was changed."
}

# The env of a settings file without what looks like a key. `names` prints the names of those,
# `without` the file as it is copied, `digest` what both sides must have in common; `keep` gives the
# file of the other side its own values back. A value is never printed.
settings_env='
import hashlib, json, re, sys
what, path, names = sys.argv[1], sys.argv[2], sys.argv[3:]
def read(path):
    settings = json.load(open(path, encoding="utf-8"))
    env = settings.get("env") if isinstance(settings, dict) else None
    return settings, env if isinstance(env, dict) else {}
def is_key(name, value):
    if not isinstance(value, str) or re.fullmatch(r"[\d.]*|true|false", value):
        return False
    if re.search(r"(?i)(key|token|secret|pass(word|wd|phrase)?|credentials?|auth|bearer|cookie)s?$|header|authorization", name):
        return True
    if re.search(r"(?i)\bbearer\s|\bsk-", value):
        return True
    if re.search(r"://[^/\s]*:[^/\s]*@|^(sk|pk|rk|gh[a-z]|github_pat|glpat|xox[a-z])[-_]|^(AKIA|eyJ)", value):
        return True
    return bool(re.fullmatch(r"[\w+=-]{24,}", value) and re.search(r"\d", value) and re.search(r"[A-Za-z]", value))
if what == "keep":
    old, names = names[0], names[1:]
settings, env = read(path)
if what == "names":
    print("\n".join(sorted(name for name, value in env.items() if is_key(name, value))))
    sys.exit()
for name in names:
    env.pop(name, None)
if what == "keep":
    env.update((name, value) for name, value in read(old)[1].items() if name in names)
    if env:
        settings["env"] = env
if not env and isinstance(settings, dict):
    settings.pop("env", None)
if what == "digest":
    print(hashlib.sha256(json.dumps(settings, sort_keys=True).encode()).hexdigest())
else:
    text = json.dumps(settings, indent=2, ensure_ascii=False) + "\n"
    if what == "without":
        print(text, end="")
    else:
        open(path, "w", encoding="utf-8").write(text)
'

env_file() {
  local what=$1 file=$2
  shift 2
  python3 -B -c "$settings_env" "$what" "$file" "$@"
}

# The settings files that go without a part of their env, and the names of that part.
held_files=()
held_names=()
staged=
hold_keys() {
  local file names
  [ -z "$staged" ] || return 0
  staged=$(mktemp -d)
  trap 'rm -rf "$staged"' EXIT
  for file in settings.json settings.local.json; do
    [ -f "$here/.claude/$file" ] || continue
    # Without python3, or as no JSON, nobody can say what is in it.
    names=$(env_file names "$here/.claude/$file" 2>/dev/null) ||
      fail "Your ~/.claude/$file can't be read here, so nothing is compared or copied."
    [ -n "$names" ] || continue
    names=$(printf '%s' "$names" | tr '\n' ' ')
    # shellcheck disable=SC2086 # a name in an env has no space
    env_file without "$here/.claude/$file" $names >"$staged/$file"
    # The other side's own keys go back into the copy there, and it keeps this mode.
    chmod 600 "$staged/$file"
    held_files+=("$file")
    held_names+=("$names")
  done
}

# rsync of the rules, by content and never deleting. The names above are all that can go; the
# patterns keep a sign-in or an old copy inside them from going along.
sync_rules() (
  local item held own=()
  cd "$here/.claude" 2>/dev/null || fail "There is no ~/.claude here."
  for item in "${items[@]}"; do
    # This bash calls an empty list unset.
    for held in ${held_files[@]+"${held_files[@]}"}; do [ "$item" != "$held" ] || continue 2; done
    if [ -e "$item" ] || [ -L "$item" ]; then own+=("$item"); fi
  done
  [ ${#own[@]} -gt 0 ] || [ ${#held_files[@]} -gt 0 ] || fail "There are no Claude rules here."
  [ ${#own[@]} -eq 0 ] || rsync_there "$@" "${own[@]}"
)
rsync_there() {
  /usr/bin/rsync --rsync-path=/usr/bin/rsync -rlptc --exclude='*credentials*' \
    --exclude='.device-keys*' --exclude='*.bak*' --exclude='.mcp.json' "$@" "$claude_there"
}

digest_there='[ -f "$HOME/.claude/$2" ] || { echo none; exit 0; }
  script=$1 file=$HOME/.claude/$2
  shift 2
  python3 -B -c "$script" digest "$file" "$@"'

# Names of the held files that are not there or differ in more than what is left out of them.
different_held() {
  local at file there_too
  for ((at = 0; at < ${#held_files[@]}; at++)); do
    file=${held_files[at]}
    # shellcheck disable=SC2086
    there_too=$(over_there "$digest_there" "$settings_env" "$file" ${held_names[at]} </dev/null 2>/dev/null) || there_too=
    # shellcheck disable=SC2086
    [ "$there_too" = "$(env_file digest "$here/.claude/$file" ${held_names[at]})" ] || echo "$file"
  done
}

# Names of the rule files that are not there or differ. A folder or a time alone is no difference.
different_rules() {
  hold_keys
  sync_rules --dry-run --itemize-changes |
    awk '$1 ~ /^.d/ || $1 ~ /^\.[fL][.t]*$/ { next } NF > 1 { sub(/^[^ ]+ +/, ""); print }' ||
    return 1
  different_held
}

keep_there='old=$HOME/Backups/claude-rules/$2/$3
  [ -f "$old" ] || exit 0
  script=$1 file=$HOME/.claude/$3
  shift 3
  python3 -B -c "$script" keep "$file" "$old" "$@"'

copy_held() {
  local at file stamp=$1 differ
  shift
  differ=$(different_held)
  for ((at = 0; at < ${#held_files[@]}; at++)); do
    file=${held_files[at]}
    printf '%s\n' "$differ" | grep -Fxq -- "$file" || continue
    (cd "$staged" && rsync_there "$@" "$file")
    # shellcheck disable=SC2086
    over_there "$keep_there" "$settings_env" "$stamp" "$file" ${held_names[at]} </dev/null ||
      echo "The keys $file had there are only in ~/Backups/claude-rules/$stamp now."
  done
}

# What is left out, in one line; nothing when that is nothing.
left_out() {
  local at name
  {
    for ((at = 0; at < ${#held_files[@]}; at++)); do
      for name in ${held_names[at]}; do echo "$name in ${held_files[at]}"; done
    done
    cd "$here/.claude" && find "${items[@]}" -name .mcp.json 2>/dev/null
  } | joined
}

joined() { awk 'NR > 1 { printf ", " } { printf "%s", $0 }'; }

# Links are copied as links, so they can lead to something that is only here.
dead_links() {
  over_there 'cd "$HOME/.claude" 2>/dev/null || exit 0
    for item; do
      if [ -e "$item" ] || [ -L "$item" ]; then
        find "$item" -type l ! -exec test -e {} \; -print
      fi
    done' "${items[@]}" </dev/null
}

app_version='plist="$1/Contents/Info.plist"
  [ -f "$plist" ] && /usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$plist" 2>/dev/null || true'

# The first word of every hook command: the program it starts. Never more of the command.
# Python runs with -B: Apple's writes its cache into the home folder otherwise.
hook_programs='
import json, re, shlex, sys
home, path = sys.argv[1:]
words = set()
for entries in json.load(open(path)).get("hooks", {}).values():
    for hook in [hook for entry in entries for hook in entry.get("hooks", [])]:
        command = hook.get("command")
        if not isinstance(command, str):
            continue
        if hook.get("args") is None:
            try:
                parts = shlex.split(command)
            except ValueError:
                parts = command.split()
        else:
            parts = [command]
        while parts and re.match(r"[A-Za-z_][A-Za-z0-9_]*=", parts[0]):
            parts.pop(0)
        if parts:
            words.add(re.sub(r"^(\$HOME|\$\{HOME\}|~|" + re.escape(home) + r")/", "~/", parts[0]))
print("\n".join(sorted(words)))
'

server_names='
import json, sys
print("\n".join(sorted(json.load(open(sys.argv[1])).get("mcpServers", {}))))
'

# What a login shell there finds, as Resolver starts with; ssh alone knows only /usr/bin.
login_path='if [ -z "$1" ]; then
    PATH="$(/bin/zsh -ilc "printf \"\\n%s\\n\" \"\$PATH\"" </dev/null 2>/dev/null | tail -n 1):$PATH"
  fi
  shift
  line() { printf "%-8s %s\n" "$1" "$2"; }
  # Without the command line tools these three only open a window that offers to install them.
  has() {
    local found
    found=$(command -v "$1") || return 1
    case "$found" in /usr/bin/git | /usr/bin/python3) xcode-select -p >/dev/null 2>&1 ;; esac
  }
  '

check_there=$login_path'
  item() {
    local label=$1
    shift
    if "$@" >/dev/null 2>&1 </dev/null; then line ok "$label"; else line missing "$label"; fi
  }
  apps=$1
  user=$2
  tailnet() {
    tailscale status || "$apps/Tailscale.app/Contents/MacOS/Tailscale" status
  }
  # Claude Code writes its own file when it is asked for the first time, and this only reads.
  signed_in() { [ -f "$HOME/.claude.json" ] && claude auth status; }
  awake() { [ "$(pmset -g | awk "\$1 == \"sleep\" { print \$2; exit }")" = 0 ]; }
  keys() { ls "$HOME"/.harness/keys/*.p8; }

  item "user name $user" [ "$(id -un)" = "$user" ]
  item "Xcode command line tools" xcode-select -p
  item "Homebrew" has brew
  for tool in node git python3 jq; do item "$tool" has "$tool"; done
  item "GitHub sign-in (gh)" gh auth status
  item "Claude Code" has claude
  item "Claude Code sign-in (its Keychain can be closed to ssh)" signed_in
  item "Tailscale is up" tailnet
  item "sleep is off (sudo pmset -a sleep 0)" awake
  item "Google Chrome" [ -d "$apps/Google Chrome.app" ]
  item "Claude extension host file for Chrome" [ -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.anthropic.claude_code_browser_extension.json" ]
  free=$(df -g "$HOME" | awk "NR == 2 { print \$4 }")
  item "free disk: ${free:-unknown} GB (20 or more)" [ "${free:-0}" -ge 20 ]
  item "push key file" keys
'

programs_there=$login_path'
  for word; do
    case "$word" in "~/"*) found=$HOME/${word#"~/"} ;; *) found=$word ;; esac
    command -v "$found" >/dev/null 2>&1 || printf "%s\n" "$word"
  done
'

servers_there=$login_path'
  has python3 || { echo no-python; exit 0; }
  [ ! -f "$HOME/.claude.json" ] || python3 -B -c "$1" "$HOME/.claude.json"
'

check() {
  local version version_there names count links programs word words servers there_too

  if [ -n "$same_home" ]; then line ok "home folder $here"; else
    line missing "home folder: $here here, $there there"
  fi
  over_there "$check_there" "$trying" "$apps_there" "$(id -un)" </dev/null

  version=$(/bin/bash -c "$app_version" resolver "$apps_here/$app")
  version_there=$(over_there "$app_version" "$apps_there/$app" </dev/null)
  if [ -n "$version_there" ] && [ "$version_there" = "$version" ]; then
    line ok "Resolver $version"
  else
    line missing "Resolver: ${version:-none} here, ${version_there:-none} there"
  fi

  if over_there '[ -d "$HOME/.claude" ]' </dev/null; then
    if ! names=$(different_rules 2>/dev/null); then
      line missing "rules: they can't be compared"
    elif [ -z "$names" ]; then line ok "rules are the same"; else
      count=$(printf '%s\n' "$names" | wc -l | tr -d ' ')
      line missing "rules: $count files are not there or differ: $(printf '%s\n' "$names" | head -n 5 | joined)$([ "$count" -le 5 ] || printf ', …')"
    fi
  else
    line missing "rules: there is no ~/.claude there"
  fi
  links=$(dead_links)
  if [ -n "$links" ]; then
    line missing "links in the rules that lead nowhere there: $(printf '%s\n' "$links" | joined)"
  fi

  if words=$(python3 -B -c "$hook_programs" "$here" "$here/.claude/settings.json" 2>/dev/null); then
    set --
    while IFS= read -r word; do [ -z "$word" ] || set -- "$@" "$word"; done <<<"$words"
    programs=$(over_there "$programs_there" "$trying" "$@" </dev/null)
    if [ -z "$programs" ]; then line ok "programs the hooks start"; else
      line missing "programs the hooks start: $(printf '%s\n' "$programs" | joined)"
    fi
  else
    line missing "programs the hooks start: ~/.claude/settings.json can't be read here"
  fi

  servers=
  [ ! -f "$here/.claude.json" ] || servers=$(python3 -B -c "$server_names" "$here/.claude.json" 2>/dev/null) ||
    servers=unreadable
  if ! there_too=$(over_there "$servers_there" "$trying" "$server_names" </dev/null 2>/dev/null); then
    line missing "tool servers: ~/.claude.json can't be read there"
  elif [ "$servers" = unreadable ]; then
    line missing "tool servers: ~/.claude.json can't be read here"
  elif [ "$there_too" = no-python ]; then
    line missing "tool servers: can't be compared without python3 there"
  else
    names=$(LC_ALL=C comm -23 <(printf '%s\n' "$servers") <(printf '%s\n' "$there_too"))
    if [ -z "$names" ]; then line ok "tool servers in ~/.claude.json"; else
      line missing "tool servers in ~/.claude.json: $(printf '%s\n' "$names" | joined)"
    fi
  fi
}

rules() {
  local names links stamp left
  owner_only
  hold_keys
  names=$(different_rules)
  left=$(left_out)
  [ -z "$left" ] || echo "Left out, as it can be a key: $left"
  if [ -z "$names" ]; then echo "The rules are the same on both."; else
    printf 'These files are not on %s or differ there:\n%s\n' "$name" "$(printf '%s\n' "$names" | sed 's/^/  /')"
    ask "Copy them to $name? Files they replace go to ~/Backups/claude-rules there."
    stamp=$(date +%Y%m%d-%H%M%S)
    sync_rules --backup "--backup-dir=../Backups/claude-rules/$stamp"
    copy_held "$stamp" --backup "--backup-dir=../Backups/claude-rules/$stamp"
    names=$(different_rules)
    [ -z "$names" ] || fail "Some files are still different:
$names"
    echo "Copied."
  fi
  links=$(dead_links)
  [ -z "$links" ] ||
    printf 'These links lead nowhere there:\n%s\n' "$(printf '%s\n' "$links" | sed 's/^/  /')"
}

not_running_there() {
  local state
  state=$(over_there 'if ps -axo comm= | grep -Fq "$1/Contents/"; then echo running; else echo free; fi' \
    "$apps_there/$app" </dev/null)
  [ "$state" = free ] || fail "Resolver is running there. Quit it first."
}

app() {
  local asar=Contents/Resources/app.asar sum sum_there stamp
  owner_only
  [ -f "$apps_here/$app/$asar" ] || fail "There is no $app here."
  not_running_there
  ask "Copy $app $(/bin/bash -c "$app_version" resolver "$apps_here/$app") to $name?"

  # Beside the old one first: a cut line must not leave half an app in its place.
  tar -C "$apps_here" -cf - "$app" |
    over_there 'set -e; new="$1/.resolver-new"; rm -rf "$new"; mkdir -p "$new"; tar -C "$new" -xf -' "$apps_there"
  sum=$(shasum -a 256 <"$apps_here/$app/$asar")
  sum_there=$(over_there 'shasum -a 256 <"$1/.resolver-new/$2"' "$apps_there" "$app/$asar" </dev/null)
  if [ "$sum" != "$sum_there" ]; then
    over_there 'rm -rf "$1/.resolver-new"' "$apps_there" </dev/null
    fail "The copy differs from the app here. Nothing was changed; run it again."
  fi
  not_running_there
  stamp=$(date +%Y%m%d-%H%M%S)
  over_there 'set -e
    if [ -e "$1/$2" ]; then
      mkdir -p "$HOME/Backups/resolver-app/$3"
      mv "$1/$2" "$HOME/Backups/resolver-app/$3/"
    fi
    mv "$1/.resolver-new/$2" "$1/$2"
    rmdir "$1/.resolver-new"' "$apps_there" "$app" "$stamp" </dev/null
  echo "Copied. The app is the same on both."
}

# Why an origin can't be cloned there; nothing when it can. The address of one that can't is never shown.
origin_trouble() {
  local user LC_ALL=C
  case "$1" in
    '') echo "it has no origin" ;;
    *[!!-~]*) echo "its origin has a character that no address has" ;;
    *://*)
      user=${1#*://}
      user=${user%%/*}
      case "$1" in
        ssh://*) case "$user" in *:*@*) echo "its origin holds a sign-in; clone it by hand" ;; esac ;;
        *) case "$user" in *@*) echo "its origin holds a sign-in; clone it by hand" ;; esac ;;
      esac
      ;;
    /* | .* | '~'*) echo "its origin is a folder on this computer" ;;
    *:*) ;;
    *) echo "its origin is a folder on this computer" ;;
  esac
}

repos() {
  local folder project url trouble existing left="" with_env="" missing="" failed="" count=0
  owner_only
  [ -d "$here/Code" ] || fail "There is no ~/Code here."
  existing=$(over_there 'cd "$HOME/Code" 2>/dev/null || exit 0
    find . -mindepth 1 -maxdepth 2 | sed "s|^\./||"' </dev/null)

  # A worktree has a .git file, not a folder.
  while IFS= read -r folder; do
    [ -n "$folder" ] || continue
    folder=${folder%/.git}
    project=${folder#"$here/Code/"}
    [ ! -f "$folder/.env" ] || with_env="$with_env  $project"$'\n'
    if printf '%s\n' "$existing" | grep -Fxq -- "$project"; then continue; fi
    url=$(git config --file "$folder/.git/config" --get remote.origin.url || true)
    trouble=$(origin_trouble "$url")
    if [ -n "$trouble" ]; then left="$left  $project: $trouble"$'\n'; else
      missing="$missing$project"$'\t'"$url"$'\n'
      count=$((count + 1))
    fi
  done <<<"$(find "$here/Code" -mindepth 2 -maxdepth 3 -type d -name .git -prune | sort)"

  [ -z "$left" ] || printf 'Left out:\n%s' "$left"
  [ -z "$with_env" ] || printf 'These have an .env here; it is not copied, so make it there by hand:\n%s' "$with_env"
  if [ "$count" = 0 ]; then
    echo "Nothing to clone."
    return
  fi
  printf 'Missing on %s:\n%s\n' "$name" "$(printf '%s' "$missing" | sed $'s/^/  /; s/\t/: /')"
  ask "Clone these $count there?"

  while IFS=$'\t' read -r project url <&3; do
    [ -n "$project" ] || continue
    echo "  $project"
    over_there 'set -e
      to="$HOME/Code/$1"
      [ ! -e "$to" ]
      mkdir -p "$(dirname "$to")"
      GIT_TERMINAL_PROMPT=0 git clone --quiet -- "$2" "$to"' "$project" "$url" </dev/null ||
      failed="$failed  $project"$'\n'
  done 3<<<"$missing"
  if [ -n "$failed" ]; then fail "Not cloned:
$failed"; fi
  echo "Cloned."
}

"$what"
