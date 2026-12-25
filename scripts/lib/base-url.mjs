/**
 * Take `--base-url <url>` out of the command line and set DEMO_BASE_URL from it, which recording definitions read as
 * ${DEMO_BASE_URL}. The option works the same in PowerShell, cmd, and Bash; setting a variable before a command does not.
 * Call it before the script reads its own arguments.
 */
export function takeBaseUrl(argv = process.argv) {
  const index = argv.indexOf('--base-url');
  if (index < 0) return;
  const value = argv[index + 1];
  if (!/^https?:\/\//i.test(value ?? '') || !URL.canParse(value)) {
    console.error(`--base-url needs the address of the running app, such as http://localhost:3000${value ? ` (got ${value})` : ''}.`);
    process.exit(1);
  }
  process.env.DEMO_BASE_URL = value;
  argv.splice(index, 2);
}
