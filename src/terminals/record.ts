// Copyright 2026 Marcel Joachim Kloubert <marcel@kloubert.dev>
// Licensed under the MIT License. See LICENSE in the project root for details.
// SPDX-License-Identifier: MIT

/**
 * The command that records a terminal inside the container.
 * Pure functions only, so they are easy to test.
 */

/** Folder in the container. Each recording has its own folder in it: `out`, `time`, `cut`, `pid`. */
export const RECORDINGS_FOLDER = '/tmp/aitoolbelt-terminals';

/** Name of the script in the list of processes. It also marks a wrapped command. */
export const RECORD_NAME = 'aitoolbelt-record';

/** Only this much of the end of the output stays on the disk. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Checked in the window and in the container, because the id is a part of a path. */
export function isRecordingId(id: string): boolean {
  return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id);
}

const SCRIPT_OPTIONS = '-qfe --logging-format advanced';

/**
 * POSIX `sh`. Arguments: id, quoted command, command, arguments of the command.
 * The command MUST always start, and nothing here may write into its terminal.
 *
 * It is one line with few double quotes, because it is one argument of `docker` on Windows too.
 * So paths are without quotes: the folder and the id never have spaces.
 * Tests change the folder and the pause with the two variables `AITOOLBELT_...`.
 *
 * Known limits:
 * - A folder from before a restart of the container stays while a new process has its old pid.
 * - `$SHELL` (zsh) starts the command, so `~/.zshenv` has an effect on it.
 * - If the file system cannot punch holes, the size of `out` has no limit.
 *
 * `PURE` keeps this text out of dist/follower.js, which needs only the folder.
 */
export const RECORD_SCRIPT = /* @__PURE__ */ [
  `q=$2; d=\${AITOOLBELT_RECORDINGS:-${RECORDINGS_FOLDER}}/$1; shift 2;`,
  // Delete the folders of processes that are gone. A folder without `pid` is just starting.
  'for p in ${d%/*}/*/pid; do',
  'read -r o <$p && ! kill -0 $o && rm -rf ${p%/pid};',
  'done 2>/dev/null;',
  // The short test run finds a missing or old `script` before it can write an error.
  `if { script ${SCRIPT_OPTIONS} --log-out /dev/null --log-timing /dev/null -c true &&`,
  'mkdir -p $d && chmod 700 $d && echo $$ >$d/pid; } </dev/null >/dev/null 2>&1; then',
  // Ctrl+C must not end this script. A trap (not "ignore") keeps Ctrl+C working in the command.
  'trap : INT QUIT;',
  // The loop. HUP comes when the terminal is gone. Not every version of `script` ends at HUP, so the
  // loop kills its process group. Then the command gets HUP, as without `script`.
  "(trap 'rm -rf $d; kill -9 0' HUP;",
  'while sleep ${AITOOLBELT_PAUSE:-60} && kill -0 $$; do',
  `n=$(($(stat -c %s $d/out) - ${String(MAX_OUTPUT_BYTES)}));`,
  // First `cut`, in one step, then the hole. So a reader that checks `cut` after its read is safe.
  '[ $n -gt 0 ] && echo $n >$d/cut.new && mv $d/cut.new $d/cut &&',
  'fallocate --punch-hole -o 0 -l $n $d/out;',
  'done; rm -rf $d) </dev/null >/dev/null 2>&1 &',
  'l=$!;',
  // `exec`: without it, some shells stay in front of the command and die at Ctrl+C.
  // Only errors of `script` itself are hidden: the command has its own terminal for its errors.
  `script ${SCRIPT_OPTIONS} --log-out $d/out --log-timing $d/time -c "exec $q" 2>/dev/null;`,
  'c=$?; kill $l 2>/dev/null; rm -rf $d 2>/dev/null; exit $c;',
  'fi;',
  'rm -rf $d 2>/dev/null; exec "$@"',
].join(' ');

/** Name of END_SCRIPT in the list of processes. */
const END_NAME = 'aitoolbelt-end';

/**
 * Ends the command of one recording, as when a normal terminal closes. Argument: id.
 * `docker compose exec` does not do it: https://github.com/moby/moby/issues/9098
 *
 * Same style as RECORD_SCRIPT. It writes nothing. `pid` can be wrong, because process IDs are used
 * again, so the arguments of the process are checked before each signal.
 *
 * Known limits:
 * - A command that ignores HUP goes on. No `kill -9`: an agent may be saving its session.
 * - Without a recording (no `script` in the container), the command goes on.
 */
export const END_SCRIPT = /* @__PURE__ */ [
  `exec 2>/dev/null; d=\${AITOOLBELT_RECORDINGS:-${RECORDINGS_FOLDER}}/$1; n=0;`,
  // A terminal that was closed directly after its start has no `pid` yet. Wait 2 seconds for it.
  'until read -r p <$d/pid; do n=$(($n + 1)); [ $n -gt 20 ] && exit 0; sleep 0.1; done;',
  // `kill` with 0, 1 or a negative number would reach many processes.
  '[ $p -gt 1 ] || exit 0;',
  // The arguments of the wrapper: sh, -c, RECORD_SCRIPT (one line), its name, the id, ...
  "a=$(tr '\\0' '\\n' </proc/$p/cmdline | sed -n 4,5p | tr '\\n' /);",
  `[ "$a" = ${RECORD_NAME}/$1/ ] || exit 0;`,
  // The fifth value is the process group.
  'read -r x x x x g x </proc/$p/stat;',
  // Docker makes the wrapper the leader of its own group: wrapper, loop and `script`. The command has
  // its own group, and it gets HUP because its terminal is gone. Not `kill -HUP`: `script` 2.41 and
  // newer would send TERM to the command, and the loop can miss a HUP directly after the start.
  'if [ $g = $p ]; then kill -9 -$p; rm -rf $d;',
  // Else the group has other programs. So only `script` ends, and it ends the command. Then the
  // wrapper deletes the folder.
  'else for c in $(cat /proc/$p/task/$p/children); do',
  'read -r x </proc/$c/comm; [ $x = script ] && kill $c;',
  'done; fi; exit 0',
].join(' ');

/** The command that ends the command of a recording. The id MUST be checked before. */
export function endCommand(id: string): string[] {
  return ['sh', '-c', END_SCRIPT, END_NAME, id];
}

/** Quotes each argument for `sh` and `zsh`, because `script` takes a command only as one text. */
export function quoteForSh(args: readonly string[]): string {
  return args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
}

/** The command that runs `command` in the container and records its terminal. */
export function recordCommand(id: string, command: readonly string[]): string[] {
  return ['sh', '-c', RECORD_SCRIPT, RECORD_NAME, id, quoteForSh(command), ...command];
}

/**
 * Finds the command in the arguments after the service name. Terminals of older versions have
 * no recording, so they have no id.
 */
export function unwrapCommand(args: readonly string[]): { id?: string; command: string[] } {
  const id = args[4];
  if (args[0] === 'sh' && args[1] === '-c' && args[3] === RECORD_NAME && id !== undefined) {
    return { id, command: args.slice(6) };
  }
  return { command: [...args] };
}
