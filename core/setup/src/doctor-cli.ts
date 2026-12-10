// `bun core/setup/src/doctor-cli.ts [--json]`: the doctor command, usable any time, no app window needed.
import { join, resolve } from "node:path";
import { ConnectorRegistry } from "../../connectors/src/index.ts";
import { SecretsService } from "../../secrets/src/index.ts";
import { SubprocessModuleSandboxRunner } from "../../modules/src/index.ts";
import { exitCodeFor, formatReport, runDoctor } from "./doctor.ts";
import { caesarDataDir } from "../../platform/src/index.ts";

const dataDir = resolve(process.env.CAESAR_DATA_DIR ?? caesarDataDir());
const secrets = new SecretsService({ filePath: join(dataDir, "secrets.json") });
const secretsOk = await secrets.init().then(() => true, () => false);
const report = await runDoctor({
  dataDir,
  registry: new ConnectorRegistry({ routing: { filePath: join(dataDir, "routing.json") } }),
  ...(secretsOk ? { secrets } : {}),
  sandbox: new SubprocessModuleSandboxRunner(),
});
console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
process.exit(exitCodeFor(report));
