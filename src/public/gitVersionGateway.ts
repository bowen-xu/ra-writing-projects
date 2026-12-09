/** Writing-plugin-owned Git version gateway over plugin backend operations. */
export { getManuscriptVersionGateway } from "../features/writing/gateway/writingGitGateways";
export type { ManuscriptVersionCommit, ManuscriptVersionHistory, ManuscriptVersionGateway, GitRestoreScope, ManuscriptGitRestoreProposal, GitRepositoryView, ManuscriptGitBranches, ManuscriptVersionDiff, HistoricalVersionFile } from "./contracts/gitVersionGateway";
