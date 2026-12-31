// Values that a definition takes from the environment: "${DEMO_EMAIL}" is replaced by the variable of that name.

/** Names that usually hold a key to an account. A definition can come from someone else, so it has to be allowed to read them. */
const SECRET = /TOKEN|SECRET|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL/;
const REFERENCE = /\$(\$\{[A-Z_][A-Z0-9_]*\})|\$\{([A-Z_][A-Z0-9_]*)\}|\$(DEMO_[A-Z0-9_]+)/g;
const ALLOW_LIST = 'DEMO_VIDEO_VARIABLES';

function readVariable(name) {
  const allowed = (process.env[ALLOW_LIST] ?? '').split(/[\s,;]+/);
  if (SECRET.test(name) && !name.startsWith('DEMO_') && !allowed.includes(name)) {
    throw new Error(`The definition asks for the variable ${name}, which looks like a key to an account. `
      + `If the definition may use it, set ${ALLOW_LIST}=${name} and run this again.`);
  }
  if (process.env[name] !== undefined) return process.env[name];
  throw new Error(`The definition uses \${${name}}, but the variable ${name} is not set. `
    + (name === 'DEMO_BASE_URL' ? 'Pass the address of the running app with --base-url <url>.' : 'Set it, then run this again.'));
}

/**
 * Replace every ${NAME} of a string with that environment variable. Other dollar signs, as in "$5" or "$USD", stay as
 * they are, and "$${NAME}" stands for the text "${NAME}" itself.
 */
export function resolveVars(value) {
  if (typeof value !== 'string') return value;
  return value.replace(REFERENCE, (_, literal, braced, bare) => literal ?? readVariable(braced ?? bare));
}

/** A selector ready for Playwright: its variables filled in, and ` >>> ` turned into a step into a frame. */
export function locatorText(selector) {
  return resolveVars(selector).replace(/\s*>>>\s*/g, ' >> internal:control=enter-frame >> ');
}
