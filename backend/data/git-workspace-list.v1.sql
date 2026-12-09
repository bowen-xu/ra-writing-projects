select id, manuscript_id, repository_root, worktree_path, revision, state
from agent_git_workspaces
where manuscript_id = ?1
order by created_at desc, id desc
limit 200;
