// Command-line parsing shared by every tool.

/**
 * Split argv into positional words and --flags.
 *
 * A flag listed in `valued` takes the next word as its value (`--out dir`).
 * Any other flag is a switch and is set to true (`--no-video`).
 * Declaring which flags take values is what keeps `--wait pricing` from
 * swallowing "pricing" as the value of a switch.
 *
 * When `switches` is given the parse is strict: a flag in neither list, and a flag written
 * as `--name=value`, throw instead of being accepted silently. A mistyped flag then fails
 * loudly instead of being ignored.
 *
 * @param {string[]} argv   Arguments after the script name.
 * @param {string[]} valued Names (without dashes) of flags that take a value.
 * @param {string[] | null} switches Names of flags that take no value; null for a lenient parse.
 * @returns {{ words: string[], flags: Record<string, string | true> }}
 */
export function parseArgs(argv, valued = [], switches = null) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (switches) assertKnownFlag(name, valued, switches);
    if (valued.includes(name)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
      flags[name] = value;
      i++;
    } else {
      flags[name] = true;
    }
  }
  return { words, flags };
}

function assertKnownFlag(name, valued, switches) {
  if (name.includes('=')) {
    const [flag] = name.split('=');
    throw new Error(`Write --${flag} <value> with a space, not --${name}.`);
  }
  if (!valued.includes(name) && !switches.includes(name)) throw new Error(`Unknown option --${name}.`);
}

/**
 * Turn a comma- or semicolon-separated list into page paths that start with a slash.
 * Git Bash on Windows rewrites an argument that starts with "/" into a Windows path
 * under its install folder; `unmangle` strips that prefix back off.
 */
export function pageList(value) {
  return String(value)
    .split(/[,;]/)
    .map(part => unmangle(part.trim()))
    .filter(Boolean)
    .map(part => (part.startsWith('/') ? part : '/' + part));
}

export function unmangle(arg) {
  const forward = s => s.split('\\').join('/');
  const gitRoot = forward(process.env.EXEPATH || '').replace(/\/(bin|usr\/bin|cmd)$/i, '');
  const value = forward(arg);
  const mangled = gitRoot && value.toLowerCase().startsWith(gitRoot.toLowerCase() + '/');
  return mangled ? value.slice(gitRoot.length) : arg;
}
