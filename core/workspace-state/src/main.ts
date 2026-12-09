import { createWorkspaceServer } from "./index.ts";

const workspaceServer = await createWorkspaceServer({
  stateFile: process.env.CAESAR_WORKSPACE_STATE_FILE,
});
const baseUrl = `http://${workspaceServer.address}:${workspaceServer.port}`;

console.log(`Caesar workspace state server listening at ${baseUrl}`);
console.log(`State endpoint: ${baseUrl}/api/workspaces/state`);

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  workspaceServer.close();
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);
