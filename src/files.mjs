// What a file is, judged by its path alone.
const TEST = [/(^|\/)(tests?|specs?|__tests__|e2e)\//i, /[._-](test|spec)s?\.[a-z]+$/i, /(^|\/)test_[^/]+\.py$/, /_test\.(go|py|rb|exs?)$/, /(^|\/)conftest\.py$/, /Tests?\.(java|kt|cs|swift|php|scala)$/];
const MANIFEST = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pyproject\.toml|requirements[^/]*\.txt|setup\.cfg|tox\.ini|pytest\.ini|poetry\.lock|uv\.lock|go\.(mod|sum)|Gemfile(\.lock)?|Cargo\.(toml|lock)|pom\.xml|build\.gradle(\.kts)?|composer\.(json|lock)|Makefile|(jest|vitest|vite|babel|mocha|playwright)\.config\.[a-z]+|tsconfig[^/]*\.json|\.mocharc[^/]*)$/;
const CODE = /\.(m?[jt]sx?|c[jt]s|py|rb|go|java|kt|kts|cs|php|rs|swift|scala|c|cc|cpp|h|hpp|ex|exs|sh|sql|vue|svelte)$/i;

export const isTest = f => TEST.some(r => r.test(f));
export const isManifest = f => MANIFEST.test(f);
export const isDoc = f => /\.(md|mdx|rst|adoc)$/i.test(f);
export const isCode = f => CODE.test(f) && !isTest(f) && !isManifest(f);

// Places where a mistake costs more than usual. Whole words only, so "author.js" is not "auth".
const SENSITIVE = [
  ['billing', /(^|[^a-z])(pay|payments?|billing|checkout|refunds?|invoices?|payouts?|ledgers?)([^a-z]|$)/],
  ['sign-in and permissions', /(^|[^a-z])(auth|authn|authz|login|sessions?|passwords?|permissions?|roles?|acl|oauth|sso|tokens?)([^a-z]|$)/],
  ['secrets and encryption', /(^|[^a-z])(secrets?|crypto|encrypt(ion)?|credentials?|env)([^a-z]|$)/],
  ['database changes', /(^|[^a-z])(migrations?|migrate|schema)([^a-z]|$)/],
  ['delivery and infrastructure', /^\.github\/|(^|\/)(dockerfile|terraform|helm|deploy[^/]*)|\.tf$/],
];
export function sensitive(file, extra = []) {
  const f = file.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  return extra.some(p => file.startsWith(p)) ? 'paths your team listed' : SENSITIVE.find(([, r]) => r.test(f))?.[0] || null;
}
