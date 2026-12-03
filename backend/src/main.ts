import {serveBackend} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {createWritingBackendHandlers} from "./operations.ts";

await serveBackend(createWritingBackendHandlers(), {
  input: process.stdin,
  write: bytes => {
    process.stdout.write(bytes);
  },
});
