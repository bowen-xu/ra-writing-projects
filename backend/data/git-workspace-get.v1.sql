select id, manuscript_id, repository_root, worktree_path, revision, state
from agent_git_workspaces
where id = ?1 and manuscript_id = ?2;
