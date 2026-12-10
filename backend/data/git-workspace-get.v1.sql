select id, resource_id, repository_root, worktree_path, revision, state
from agent_git_workspaces
where id = ?1 and resource_id = ?2;
