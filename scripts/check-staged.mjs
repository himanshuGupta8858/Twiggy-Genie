import { spawnSync } from "node:child_process";

// Inspect the index, including force-added paths. Print only filenames, never matching lines.
function git(args, allowNoMatch = false) {
  const { status, stdout } = spawnSync("git", args, { encoding: "utf8", windowsHide: true });
  if (status !== 0 && !(allowNoMatch && status === 1)) throw new Error("Git scan failed");
  return stdout.split("\0").filter(Boolean);
}

const candidates = process.argv.includes("--candidates");
const files = git(["ls-files", "-z", "--cached", ...(candidates ? ["--others", "--exclude-standard"] : [])]);
const ignored = git(["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"]);
const patterns = [
  "-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----",
  "(AIza[[:alnum:]_-]{35}|AKIA[A-Z0-9]{16}|gh[pousr]_[[:alnum:]]{30,}|github_pat_[[:alnum:]_]{40,}|sk-[[:alnum:]_-]{32,})",
  "Bearer [[:alnum:]_.-]{24,}",
  "(private_key|api[_-]?key|client_secret|access_token|auth_secret|password)['\"]?[[:space:]]*[:=][[:space:]]*['\"][[:alnum:]_+/=.-]{16,}['\"]",
  "^[[:space:]]*([A-Z_]+_)?(private_key|api[_-]?key|client_secret|access_token|auth_secret|password)[[:space:]]*[:=][[:space:]]*[[:alnum:]_+/=.-]{16,}[[:space:]]*$",
  "postgres(ql)?://[^[:space:]/:]+:[^[:space:]@]{10,}@",
];
// The documented AUTH_SECRET sentinel is intentionally rejected by the server at boot.
const hits = git(["grep", candidates ? "--untracked" : "--cached", "-I", "-i", "-l", "-z", "-E",
  "(", ...patterns.flatMap(p => ["-e",p]), ")", "--and", "--not", "-e", "^AUTH_SECRET=change-me-to-a-long-random-secret[[:space:]]*$", "--"], true);

for (const file of ignored) console.error("Ignored file in index:", file);
for (const file of hits) console.error("Possible credential in:", file);
console.log(files.length, candidates ? "candidate files," : "indexed files,",
  ignored.length, "ignored files in index,", hits.length, "possible credential files.");
if (hits.length || ignored.length) process.exitCode = 1;
