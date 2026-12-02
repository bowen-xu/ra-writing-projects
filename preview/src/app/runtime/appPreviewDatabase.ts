import {installPreviewDatabaseFactory} from "@research-assistant/workbench-preview/preview-indexed-database";
import {openWritingPreviewDatabase} from "./previewDatabase";
export {openWritingPreviewDatabase} from "./previewDatabase";
installPreviewDatabaseFactory(openWritingPreviewDatabase);
