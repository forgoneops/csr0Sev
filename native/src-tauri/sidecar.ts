import { createShellServer } from "../../core/shell-screen/src/index.ts";
import { EMBEDDED_FILES } from "../.generated/embedded-assets.ts";

const shell = await createShellServer({
  host: "127.0.0.1",
  port: 0,
  stateFile: process.env.CAESAR_WORKSPACE_STATE_FILE,
}, EMBEDDED_FILES);
console.log(`Shell screen: http://127.0.0.1:${shell.port}/`);

process.stdin.resume();
process.stdin.once("end", async () => {
  await shell.close();
  process.exit(0);
});
